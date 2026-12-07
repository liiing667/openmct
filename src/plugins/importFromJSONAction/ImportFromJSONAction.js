/*****************************************************************************
 * Open MCT, Copyright (c) 2014-2024, United States Government
 * as represented by the Administrator of the National Aeronautics and Space
 * Administration. All rights reserved.
 *
 * Open MCT is licensed under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 * http://www.apache.org/licenses/LICENSE-2.0.
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS, WITHOUT
 * WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the
 * License for the specific language governing permissions and limitations
 * under the License.
 *
 * Open MCT includes source code licensed under additional open source
 * licenses. See the Open Source Licenses file (LICENSES.md) included with
 * this source code distribution or the Licensing information page available
 * at runtime from the About dialog for additional information.
 *****************************************************************************/

import { parseKeyString } from 'objectUtils';
import { filter__proto__ } from 'utils/sanitization';
import { v4 as uuid } from 'uuid';

import ObjectGraphMigration from './objectGraphMigration.js';

const IMPORT_FROM_JSON_ACTION_KEY = 'import.JSON';
// How many objects to persist before yielding to the event loop so the
// progress dialog can repaint.
const UI_UPDATE_INTERVAL = 25;
const MAX_MISSING_REFERENCES_IN_PREVIEW = 10;

class ImportFromJSONAction {
  constructor(openmct) {
    this.name = 'Import from JSON';
    this.key = IMPORT_FROM_JSON_ACTION_KEY;
    this.description = '';
    this.cssClass = 'icon-import';
    this.group = 'import';
    this.priority = 2;

    this.openmct = openmct;
  }

  // Public
  /**
   *
   * @param {Object} objectPath
   * @returns {boolean}
   */
  appliesTo(objectPath) {
    const domainObject = objectPath[0];
    const locked = domainObject && domainObject.locked;
    const persistable = this.openmct.objects.isPersistable(domainObject.identifier);
    const TypeDefinition = this.openmct.types.get(domainObject.type);
    const definition = TypeDefinition.definition;
    const creatable = definition && definition.creatable;

    if (locked || !persistable || !creatable) {
      return false;
    }

    return domainObject !== undefined && this.openmct.composition.get(domainObject);
  }

  /**
   *
   * @param {Object} objectPath
   */
  invoke(objectPath) {
    this._showForm(objectPath[0]);
  }

  /**
   * Parse the selected file and open the import preview. Kept as the form's
   * save handler so existing callers and tests can drive an import directly.
   *
   * @param {Object} object the import target (parent)
   * @param {Object} changes form changes containing the selected file
   * @returns {Promise<void>}
   */
  onSave(object, changes) {
    const selectFile = changes.selectFile;
    const jsonTree = selectFile.body;
    let objectTree;

    try {
      objectTree = JSON.parse(jsonTree, filter__proto__);
    } catch (error) {
      this.openmct.notifications.error(
        'Invalid File: The selected file was either invalid JSON or was not formatted ' +
          'properly for import into Open MCT.'
      );

      return Promise.reject(error);
    }

    return this._previewAndImport(object, objectTree);
  }

  /**
   * Build the ID map and a preview summary without mutating or persisting
   * anything, then present the preview dialog. The import only starts after
   * the user confirms; cancelling the preview leaves the workspace untouched.
   *
   * @private
   * @param {Object} domainObject import target
   * @param {Object} objectTree parsed bundle ({ rootId, openmct })
   * @returns {Promise<void>}
   */
  async _previewAndImport(domainObject, objectTree) {
    let analysis;

    try {
      analysis = this._analyzeTree(objectTree, domainObject.identifier.namespace);
    } catch (error) {
      this._reportFailure('Import failed', error);

      throw error;
    }

    return new Promise((resolve) => {
      const previewDialog = this._showPreviewDialog(domainObject, analysis, {
        onCancel: () => {
          previewDialog.dismiss();
          resolve();
        },
        onConfirm: () => {
          previewDialog.dismiss();
          this._importObjectTree(domainObject, analysis)
            .then(resolve)
            .catch(() => {
              // Errors are surfaced to the user inside _importObjectTree.
              resolve();
            });
        }
      });
    });
  }

  /**
   * Analyze the bundle: generate fresh identifiers, rewrite only genuine
   * references on a deep working copy, and collect missing dependencies.
   * The parsed bundle itself is never mutated, so a cancelled import leaves
   * no half-rewritten state.
   *
   * @private
   * @param {Object} tree parsed bundle
   * @param {string} newNamespace namespace of the import target
   * @returns {{ idMap: Object, rootId: string, graph: Object,
   *   migration: ObjectGraphMigration, objectCount: number,
   *   missingReferences: Array, externalReferences: Array }}
   */
  _analyzeTree(tree, newNamespace) {
    const idMap = this._generateIdMap(tree, newNamespace);
    const graphNamespaces = new Set(
      Object.keys(tree.openmct).map((keyString) => parseKeyString(keyString).namespace)
    );
    const migration = new ObjectGraphMigration(
      this.openmct,
      idMap,
      Array.from(graphNamespaces)
    );

    const workingGraph = JSON.parse(JSON.stringify(tree.openmct), filter__proto__);
    const graph = migration.migrateGraph(workingGraph);
    const rootId = idMap[tree.rootId] ?? tree.rootId;

    const missingReferences = migration.missingReferences.filter(({ identifier }) =>
      graphNamespaces.has(parseKeyString(identifier).namespace)
    );
    const externalReferences = migration.missingReferences.filter(
      ({ identifier }) => !graphNamespaces.has(parseKeyString(identifier).namespace)
    );

    return {
      idMap,
      rootId,
      graph,
      migration,
      objectCount: Object.keys(graph).length,
      missingReferences,
      externalReferences
    };
  }

  /**
   * @private
   */
  _showPreviewDialog(domainObject, analysis, { onCancel, onConfirm }) {
    const rootModel = analysis.graph[analysis.rootId];
    const missingCount = analysis.missingReferences.length;
    const externalCount = analysis.externalReferences.length;
    const referenceLines = analysis.missingReferences
      .slice(0, MAX_MISSING_REFERENCES_IN_PREVIEW)
      .map(
        (reference) =>
          `\u2022 ${reference.identifier} (referenced by ${reference.owner} in ` +
          `${reference.location})`
      )
      .join('\n');
    const overflowNote =
      analysis.missingReferences.length > MAX_MISSING_REFERENCES_IN_PREVIEW
        ? `\n\u2026and ${
            analysis.missingReferences.length - MAX_MISSING_REFERENCES_IN_PREVIEW
          } more.`
        : '';

    const summaryLines = [
      `Root object: ${rootModel?.name ?? analysis.rootId}`,
      `Objects in bundle: ${analysis.objectCount}`,
      `Import location: ${this.openmct.objects.makeKeyString(domainObject.identifier)}`
    ];

    if (externalCount > 0) {
      summaryLines.push(
        `${externalCount} external link${externalCount === 1 ? '' : 's'} will be preserved.`
      );
    }

    if (missingCount > 0) {
      summaryLines.push(
        '',
        `Warning: ${missingCount} reference${
          missingCount === 1 ? '' : 's'
        } could not be resolved inside this bundle. The affected objects will be imported ` +
          `with the missing references preserved so they can be repaired later.`,
        '',
        referenceLines + overflowNote
      );
    } else {
      summaryLines.push('', 'All internal references resolve within the bundle.');
    }

    return this.openmct.overlays.dialog({
      iconClass: missingCount > 0 ? 'alert' : 'info',
      title: 'Import preview',
      message: summaryLines.join('\n'),
      buttons: [
        {
          label: 'Cancel',
          callback: onCancel
        },
        {
          label: 'Import',
          emphasis: true,
          callback: onConfirm
        }
      ]
    });
  }

  /**
   * Walk the reachable portion of the migrated graph to determine the exact
   * set of objects that must be persisted. A shared object reachable through
   * several paths is collected exactly once, preserving shared references.
   *
   * @private
   * @param {Object} rootModel migrated root model
   * @param {Object<string, Object>} graph migrated graph keyed by new key string
   * @returns {Object[]} models to persist, root first
   */
  _collectObjectsToCreate(rootModel, graph) {
    const objectsToCreate = [];
    const seen = new Set();

    const visit = (model) => {
      if (!model) {
        return;
      }

      const keyString = this.openmct.objects.makeKeyString(model.identifier);
      if (seen.has(keyString)) {
        return;
      }

      seen.add(keyString);
      delete model.persisted;
      objectsToCreate.push(model);

      for (const childId of this._getObjectReferenceIds(model)) {
        const childKeyString = this.openmct.objects.makeKeyString(childId);
        if (graph[childKeyString]) {
          visit(graph[childKeyString]);
        }
      }
    };

    visit(rootModel);

    return objectsToCreate;
  }

  /**
   * @private
   * @param {Object} parent
   * @returns [identifiers]
   */
  _getObjectReferenceIds(parent) {
    let objectIdentifiers = [];
    let itemObjectReferences = [];
    const objectStyles = parent?.configuration?.objectStyles;
    const parentComposition = this.openmct.composition.get(parent);

    if (parentComposition) {
      objectIdentifiers = Array.from(parent.composition);
    }

    //conditional object styles are not saved on the composition, so we need to check for them
    if (objectStyles) {
      const parentObjectReference = objectStyles.conditionSetIdentifier;

      if (parentObjectReference) {
        objectIdentifiers.push(parentObjectReference);
      }

      function hasConditionSetIdentifier(item) {
        return Boolean(item.conditionSetIdentifier);
      }

      itemObjectReferences = Object.values(objectStyles)
        .filter(hasConditionSetIdentifier)
        .map((item) => item.conditionSetIdentifier);
    }

    return Array.from(new Set([...objectIdentifiers, ...itemObjectReferences]));
  }

  /**
   * Generates a map of old IDs to new IDs. When an old ID uses a blank
   * namespace, the non-namespaced key string is mapped as well so references
   * written without a namespace still resolve.
   *
   * @private
   * @param {Object} tree - The object tree containing the old IDs.
   * @param {string} newNamespace - The namespace for the new IDs.
   * @returns {Object} A map of old ID key strings to new ID key strings.
   */
  _generateIdMap(tree, newNamespace) {
    const idMap = {};
    const keys = Object.keys(tree.openmct);

    for (const oldIdKey of keys) {
      const oldId = parseKeyString(oldIdKey);
      const newId = {
        namespace: newNamespace,
        key: uuid()
      };
      const newIdKeyString = this.openmct.objects.makeKeyString(newId);

      idMap[oldIdKey] = newIdKeyString;

      if (!oldId.namespace) {
        idMap[oldId.key] = newIdKeyString;
      }
    }

    return idMap;
  }

  /**
   * Open a progress dialog with a working Cancel button. The returned handle
   * exposes an AbortSignal so the persistence loop can stop at the next
   * safe boundary and a `cancelled` flag for post-dialog cleanup.
   *
   * @private
   * @param {string} message
   * @param {string} title
   * @returns {{ dialog: Object, signal: AbortSignal, cancelled: boolean, dismiss: Function }}
   */
  _openProgressDialog(message, title) {
    const abortController = new AbortController();
    const handle = {
      cancelled: false,
      signal: abortController.signal,
      dismiss: () => {}
    };

    const dialog = this.openmct.overlays.progressDialog({
      progressPerc: 0,
      message,
      iconClass: 'info',
      title,
      buttons: [
        {
          label: 'Cancel',
          callback: () => {
            handle.cancelled = true;
            abortController.abort();
          }
        }
      ]
    });

    handle.dialog = dialog;
    handle.dismiss = () => dialog.dismiss();
    handle.updateProgress = (percent, text) => dialog.updateProgress(percent, text);

    return handle;
  }

  /**
   * Persist the analyzed graph atomically: either every reachable object is
   * saved and the root is attached to the target's composition, or the
   * partial work is rolled back and the target is never mutated. The whole
   * operation is cancellable through the progress dialog.
   *
   * @private
   * @param {Object} domainObject import target
   * @param {Object} analysis result of {@link _analyzeTree}
   */
  async _importObjectTree(domainObject, analysis) {
    const { graph, rootId } = analysis;
    const rootObj = graph[rootId];
    const progressHandle = this._openProgressDialog(
      `Importing ${analysis.objectCount} objects`,
      'Importing'
    );
    const persistedModels = [];

    try {
      if (!this.openmct.composition.checkPolicy(domainObject, rootObj)) {
        this._showCannotImportDialog();

        return;
      }

      const objectsToCreate = this._collectObjectsToCreate(rootObj, graph);

      for (let index = 0; index < objectsToCreate.length; index++) {
        if (progressHandle.signal.aborted) {
          const abortError = new Error('Import cancelled by user.');
          abortError.name = 'AbortError';
          abortError.persistedModels = persistedModels;
          throw abortError;
        }

        const model = objectsToCreate[index];
        // eslint-disable-next-line no-await-in-loop
        await this._instantiate(model);
        persistedModels.push(model);

        if (index % UI_UPDATE_INTERVAL === 0 || index === objectsToCreate.length - 1) {
          // Yield so the progress dialog can repaint and Cancel clicks are
          // processed between saves rather than at the end of the loop.
          // eslint-disable-next-line no-await-in-loop
          await new Promise((resolve) => setTimeout(resolve, 0));
          const percent = Math.ceil((100 * (index + 1)) / objectsToCreate.length);
          progressHandle.updateProgress(
            percent,
            `Saving ${index + 1} of ${objectsToCreate.length} imported objects.`
          );
        }
      }

      // The parent composition is mutated only after every object persisted,
      // so a failure can never leave the tree pointing at half of a bundle.
      const compositionCollection = this.openmct.composition.get(domainObject);
      const domainObjectKeyString = this.openmct.objects.makeKeyString(domainObject.identifier);
      this.openmct.objects.mutate(rootObj, 'location', domainObjectKeyString);
      compositionCollection.add(rootObj);
    } catch (error) {
      await this._rollback(persistedModels);

      if (error.name === 'AbortError') {
        this.openmct.notifications.alert('Import cancelled. No objects were imported.');
      } else {
        this._reportFailure('Error saving imported objects', error);
      }

      throw error;
    } finally {
      progressHandle.dismiss();
    }
  }

  /**
   * Remove objects already created during a failed/cancelled import when the
   * persistence provider supports deletion. This is best effort: providers
   * without a delete API keep the created objects, but the parent is never
   * mutated on failure, so no half-bundle is ever attached to the object tree.
   *
   * @private
   * @param {Object[]} persistedModels
   */
  async _rollback(persistedModels) {
    for (const model of persistedModels) {
      const provider = this.openmct.objects.getProvider(model.identifier);

      if (provider && typeof provider.delete === 'function') {
        try {
          // eslint-disable-next-line no-await-in-loop
          await provider.delete(model);
        } catch (rollbackError) {
          console.warn(
            `Unable to roll back imported object ${this.openmct.objects.makeKeyString(
              model.identifier
            )}:`,
            rollbackError
          );
        }
      }
    }
  }

  _showCannotImportDialog() {
    const cannotImportDialog = this.openmct.overlays.dialog({
      iconClass: 'alert',
      message: "We're sorry, but you cannot import that object type into this object.",
      buttons: [
        {
          label: 'Ok',
          emphasis: true,
          callback: function () {
            cannotImportDialog.dismiss();
          }
        }
      ]
    });
  }

  /**
   * Surface an import failure as a failure notification. Missing dependency
   * errors include the list of unresolved references.
   *
   * @private
   * @param {string} title
   * @param {Error} error
   */
  _reportFailure(title, error) {
    let message = error?.message ?? String(error);

    if (error?.missingReferences?.length) {
      const details = error.missingReferences
        .slice(0, MAX_MISSING_REFERENCES_IN_PREVIEW)
        .map(
          (reference) =>
            `${reference.identifier} (in ${reference.owner} at ${reference.location})`
        )
        .join('; ');
      message = `${message} Unresolved references: ${details}`;
    }

    this.openmct.notifications.error({
      title,
      message
    });
  }

  /**
   * @private
   * @param {Object} model
   * @returns {Object}
   */
  _instantiate(model) {
    return this.openmct.objects.save(model);
  }

  /**
   * @private
   * @param {Object} domainObject
   */
  _showForm(domainObject) {
    const formStructure = {
      title: this.name,
      sections: [
        {
          rows: [
            {
              name: 'Select File',
              key: 'selectFile',
              control: 'file-input',
              required: true,
              text: 'Select File...',
              validate: this._validateJSON,
              type: 'application/json'
            }
          ]
        }
      ]
    };

    this.openmct.forms.showForm(formStructure).then((changes) => {
      const onSave = this.onSave.bind(this);
      onSave(domainObject, changes);
    });
  }

  /**
   * @private
   * @param {Object} data
   * @returns {boolean}
   */
  _validateJSON(data) {
    const value = data.value;
    const objectTree = value && value.body;
    let json;
    let success = true;
    try {
      json = JSON.parse(objectTree);
    } catch (e) {
      success = false;
    }

    if (success && (!json.openmct || !json.rootId)) {
      success = false;
    }

    if (!success) {
      this.openmct.notifications.error(
        'Invalid File: The selected file was either invalid JSON or was not formatted ' +
          'properly for import into Open MCT.'
      );
    }

    return success;
  }
}

export { IMPORT_FROM_JSON_ACTION_KEY };

export default ImportFromJSONAction;
