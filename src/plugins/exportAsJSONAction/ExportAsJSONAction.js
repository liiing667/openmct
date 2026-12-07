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
import { v4 as uuid } from 'uuid';

import JSONExporter from '/src/exporters/JSONExporter.js';
import ObjectGraphMigration from '../importFromJSONAction/objectGraphMigration.js';

const EXPORT_AS_JSON_ACTION_KEY = 'export.JSON';
const MAX_MISSING_IN_NOTIFICATION = 10;

class ExportAsJSONAction {
  #openmct;

  /**
   * @param {import('../../../openmct').OpenMCT} openmct The Open MCT API
   */
  constructor(openmct) {
    this.#openmct = openmct;

    // Bind public methods
    this.invoke = this.invoke.bind(this);
    this.appliesTo = this.appliesTo.bind(this);
    // FIXME: This should be private but is used in tests
    this.saveAs = this.saveAs.bind(this);

    this.name = 'Export as JSON';
    this.key = EXPORT_AS_JSON_ACTION_KEY;
    this.description = '';
    this.cssClass = 'icon-export';
    this.group = 'export';
    this.priority = 1;

    this.tree = null;
    this.idMap = null;
    this.dialog = null;
    this.progressPerc = 0;
    this.exportedCount = 0;
    this.totalToExport = 0;
    /** Dependencies that could not be read during the deep traversal. */
    this.missingReferences = [];
    /** Abort controller backing the progress dialog's Cancel button. */
    this.abortController = null;

    this.JSONExportService = new JSONExporter();
  }

  // Public
  /**
   *
   * @param {Object} objectPath
   * @returns {boolean}
   */
  appliesTo(objectPath) {
    const domainObject = objectPath[0];

    return this.#isCreatableAndPersistable(domainObject);
  }

  /**
   *
   * @param {import('openmct').DomainObject[]} objectPath
   * @returns {Promise<void>} resolves when the export finishes, fails or is cancelled
   */
  invoke(objectPath) {
    this.tree = {};
    this.idMap = {};
    this.missingReferences = [];
    this.progressPerc = 0;
    this.exportedCount = 0;
    this.totalToExport = 0;
    this.abortController = new AbortController();

    const root = objectPath[0];
    this.root = this.#copy(root);

    const rootId = this.#getKeystring(this.root);
    this.tree[rootId] = this.root;

    this.dialog = this.#openmct.overlays.progressDialog({
      message:
        'Do not navigate away from this page or close this browser tab while this message is displayed.',
      iconClass: 'info',
      title: 'Exporting',
      buttons: [
        {
          label: 'Cancel',
          callback: () => {
            this.abortController.abort();
          }
        }
      ]
    });
    this.dialog.show();

    return this.#write(this.root)
      .then(() => this.#finishExport())
      .catch((error) => this.#failExport(error));
  }

  /**
   * Traverse one object: load its composition and condition-set dependencies,
   * exporting every reachable child. Read failures on deep dependencies are
   * collected as missing references instead of leaving the dialog hanging.
   *
   * @private
   * @param {import('openmct').DomainObject} parent
   */
  async #write(parent) {
    this.#throwIfAborted();
    this.totalToExport++;

    const composition = this.#openmct.composition.get(parent);

    if (composition) {
      const children = await this.#safeLoadComposition(parent, composition);
      // Process children sequentially enough to observe Cancel between
      // branches, while still catching every branch's failure.
      for (const child of children) {
        this.#throwIfAborted();
        // eslint-disable-next-line no-await-in-loop
        await this.#exportObject(child, parent);
      }
    }

    const conditionSetIdentifiers = this.#getAllConditionSetIdentifiers(parent);

    for (const { identifier, location } of conditionSetIdentifiers) {
      this.#throwIfAborted();
      // eslint-disable-next-line no-await-in-loop
      const conditionSetObject = await this.#safeGetObject(identifier, parent, location);

      if (conditionSetObject) {
        // eslint-disable-next-line no-await-in-loop
        await this.#exportObject(conditionSetObject, parent);
      }
    }

    this.exportedCount++;
    this.#updateProgress();
  }

  /**
   * Load a composition without letting a single deep read failure tear down
   * the whole export. Every declared child that cannot be loaded is recorded
   * as a missing dependency.
   *
   * @private
   */
  async #safeLoadComposition(parent, composition) {
    const parentKeyString = this.#getKeystring(parent);

    try {
      return await composition.load(this.abortController.signal);
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw error;
      }

      const declaredChildren = Array.isArray(parent.composition) ? parent.composition : [];

      if (declaredChildren.length === 0) {
        this.#recordMissing(parentKeyString, parentKeyString, 'composition.load()', error);
      } else {
        declaredChildren.forEach((identifier, index) => {
          this.#recordMissing(
            parentKeyString,
            this.#openmct.objects.makeKeyString(identifier),
            `composition[${index}]`,
            error
          );
        });
      }

      return [];
    }
  }

  /**
   * Resolve a single object reference, recording a missing dependency (rather
   * than rejecting the whole export) when the deep read fails.
   *
   * @private
   */
  async #safeGetObject(identifier, parent, location) {
    const parentKeyString = this.#getKeystring(parent);

    try {
      const result = await this.#openmct.objects.get(
        identifier,
        this.abortController.signal
      );
      // ObjectAPI suppresses AbortErrors and resolves to undefined when the
      // request is aborted; surface it as a cancellation here instead of
      // treating the object as missing.
      if (result === undefined && this.abortController.signal.aborted) {
        throw this.#createAbortError();
      }

      return result;
    } catch (error) {
      if (error?.name === 'AbortError' || this.abortController.signal.aborted) {
        throw this.#createAbortError();
      }

      this.#recordMissing(
        parentKeyString,
        this.#openmct.objects.makeKeyString(identifier),
        location,
        error
      );

      return null;
    }
  }

  #recordMissing(owner, identifier, location, error) {
    const alreadyRecorded = this.missingReferences.some(
      (reference) =>
        reference.owner === owner &&
        reference.identifier === identifier &&
        reference.location === location
    );

    if (!alreadyRecorded) {
      this.missingReferences.push({ owner, identifier, location, error });
    }
  }

  #updateProgress() {
    if (!this.dialog) {
      return;
    }

    this.progressPerc =
      this.totalToExport === 0 ? 0 : Math.ceil((100 * this.exportedCount) / this.totalToExport);
    this.dialog.updateProgress(
      this.progressPerc,
      `Exporting ${this.exportedCount} / ${this.totalToExport} objects.`
    );
  }

  /**
   * Export a single child. Shared objects are exported once; external or
   * linked objects are copied under a fresh key and every parent pointing at
   * them is rewritten to the copy, preserving shared references.
   *
   * @private
   * @param {import('openmct').DomainObject} child
   * @param {import('openmct').DomainObject} parent
   */
  async #exportObject(child, parent) {
    const originalKeyString = this.#getKeystring(child);
    const createable = this.#isCreatableAndPersistable(child);
    const isNotInfinite = !Object.prototype.hasOwnProperty.call(this.tree, originalKeyString);

    if (!createable) {
      // Non-creatable/non-persistable objects (e.g. external telemetry
      // sources) cannot live inside a bundle; their references are preserved
      // as external links by leaving them untouched.
      return;
    }

    if (this.#isLinkedObject(child, parent)) {
      const { copy, isNewCopy } = this.#rewriteLink(child, parent);

      // A freshly created copy still needs its own subtree traversed;
      // repeated links reuse an already-exported copy.
      if (isNewCopy) {
        await this.#write(copy);
      }

      return;
    }

    if (isNotInfinite) {
      this.tree[originalKeyString] = child;
      await this.#write(child);
    }
  }

  /**
   * Copy an external/linked object under a fresh key (once) and rewrite every
   * reference held by the parent — composition entry or condition-set
   * identifier — to that copy.
   *
   * @private
   * @param {Object} child
   * @param {Object} parent
   * @returns {{ copy: Object, isNewCopy: boolean }}
   */
  #rewriteLink(child, parent) {
    const originalKeyString = this.#getKeystring(child);
    const parentKeyString = this.#getKeystring(parent);
    const conditionSetIdentifier = this.#getConditionSetIdentifier(parent);
    const hasItemConditionSetIdentifiers = this.#hasItemConditionSetIdentifiers(parent);
    const existingMappedKeyString = this.idMap[originalKeyString];
    let copy;
    let isNewCopy = false;

    if (!existingMappedKeyString) {
      copy = this.#copy(child);
      copy.identifier.key = uuid();
      isNewCopy = true;

      if (!conditionSetIdentifier && !hasItemConditionSetIdentifiers) {
        copy.location = parentKeyString;
      }

      const newKeyString = this.#getKeystring(copy);
      this.idMap[originalKeyString] = newKeyString;
      this.tree[newKeyString] = copy;
    } else {
      copy = this.tree[existingMappedKeyString];
    }

    if (conditionSetIdentifier || hasItemConditionSetIdentifiers) {
      // update the direct objectStyles condition-set identifier
      if (conditionSetIdentifier) {
        const directObjectStylesIdentifier = this.#openmct.objects.areIdsEqual(
          parent.configuration.objectStyles.conditionSetIdentifier,
          child.identifier
        );

        if (directObjectStylesIdentifier) {
          parent.configuration.objectStyles.conditionSetIdentifier = copy.identifier;
          this.tree[parentKeyString].configuration.objectStyles.conditionSetIdentifier =
            copy.identifier;
        }
      }

      // update per-item condition-set identifiers on objectStyles
      if (hasItemConditionSetIdentifiers) {
        for (const itemId in parent.configuration.objectStyles) {
          if (parent.configuration.objectStyles[itemId]) {
            const itemConditionSetIdentifier =
              parent.configuration.objectStyles[itemId].conditionSetIdentifier;

            if (
              itemConditionSetIdentifier &&
              this.#openmct.objects.areIdsEqual(itemConditionSetIdentifier, child.identifier)
            ) {
              parent.configuration.objectStyles[itemId].conditionSetIdentifier =
                copy.identifier;
              this.tree[parentKeyString].configuration.objectStyles[itemId]
                .conditionSetIdentifier = copy.identifier;
            }
          }
        }
      }
    } else {
      // rewrite the parent composition entry to the linked copy
      const index = parent.composition.findIndex((identifier) => {
        return this.#openmct.objects.areIdsEqual(child.identifier, identifier);
      });

      if (index !== -1) {
        parent.composition[index] = copy.identifier;
        this.tree[parentKeyString].composition[index] = copy.identifier;
      }
    }

    return { copy, isNewCopy };
  }

  /**
   * Finalize a successful traversal: rewrite linked-object references with
   * the reference-aware migration, then save the bundle. A bundle is only
   * published after the whole graph was read, so a failed deep read can never
   * produce a half-populated file.
   *
   * @private
   */
  async #finishExport() {
    if (!this.dialog) {
      return;
    }

    this.#throwIfAborted();

    if (this.missingReferences.length > 0) {
      this.#failExport(this.#createMissingDependencyError());

      return;
    }

    this.dialog.updateProgress(95, 'Rewriting object references.');
    // Yield so the final progress update paints before the synchronous work.
    await new Promise((resolve) => setTimeout(resolve, 0));

    this.#rewriteReferences();

    const completedTree = this.#wrapTree();
    this.dialog.dismiss();
    this.dialog = null;
    this.saveAs(completedTree);
  }

  /**
   * Handle a failed or cancelled export: dismiss the progress dialog and emit
   * a failure notification. No file is ever saved on this path, so a partial
   * bundle cannot be published.
   *
   * @private
   * @param {Error} error
   */
  #failExport(error) {
    if (!this.dialog) {
      return;
    }

    this.dialog.dismiss();
    this.dialog = null;

    if (error?.name === 'AbortError' || this.abortController?.signal.aborted) {
      this.#openmct.notifications.alert('Export cancelled. No file was downloaded.');

      return;
    }

    let title = 'Export as JSON failed';
    let message = error?.message ?? String(error);

    if (this.missingReferences.length > 0) {
      const detail = this.missingReferences
        .slice(0, MAX_MISSING_IN_NOTIFICATION)
        .map((reference) => `${reference.identifier} (in ${reference.owner})`)
        .join('; ');
      const suffix =
        this.missingReferences.length > MAX_MISSING_IN_NOTIFICATION
          ? ` and ${this.missingReferences.length - MAX_MISSING_IN_NOTIFICATION} more`
          : '';
      title = 'Export as JSON failed: missing dependencies';
      message = `Could not read ${this.missingReferences.length} object dependenc${
        this.missingReferences.length === 1 ? 'y' : 'ies'
      }: ${detail}${suffix}. No file was downloaded.`;
    }

    this.#openmct.notifications.error({ title, message });
  }

  #createMissingDependencyError() {
    const error = new Error(
      `Missing ${this.missingReferences.length} object dependenc${
        this.missingReferences.length === 1 ? 'y' : 'ies'
      }.`
    );
    error.name = 'MissingDependencyError';
    error.missingReferences = this.missingReferences;

    return error;
  }

  #createAbortError() {
    const error = new Error('Export cancelled by user.');
    error.name = 'AbortError';

    return error;
  }

  #throwIfAborted() {
    if (this.abortController?.signal.aborted) {
      throw this.#createAbortError();
    }
  }

  /**
   * Rewrite the identifiers of linked (copied) objects. Only genuine
   * reference slots are touched via {@link ObjectGraphMigration}, so ordinary
   * text that happens to match an old key string is preserved verbatim.
   *
   * @private
   */
  #rewriteReferences() {
    if (Object.keys(this.idMap).length === 0) {
      return;
    }

    const graphNamespaces = new Set(
      Object.keys(this.tree).map((keyString) =>
        this.#openmct.objects.parseKeyString(keyString).namespace
      )
    );
    const migration = new ObjectGraphMigration(
      this.#openmct,
      this.idMap,
      Array.from(graphNamespaces)
    );

    this.tree = migration.migrateGraph(this.tree);
  }

  /**
   * @private
   * @param {Object} domainObject
   * @returns {string} A string representation of the given identifier, including namespace and key
   */
  #getKeystring(domainObject) {
    return this.#openmct.objects.makeKeyString(domainObject.identifier);
  }

  /**
   * @private
   * @param {Object} domainObject
   * @returns {boolean}
   */
  #isCreatableAndPersistable(domainObject) {
    const type = this.#openmct.types.get(domainObject.type);
    const isPersistable = this.#openmct.objects.isPersistable(domainObject.identifier);

    return type && type.definition.creatable && isPersistable;
  }

  /**
   * A child is "linked" (must be copied instead of shared in place) when it
   * lives outside the exported subtree or has already been copied once.
   *
   * @private
   * @param {Object} child
   * @param {Object} parent
   * @returns {boolean}
   */
  #isLinkedObject(child, parent) {
    const rootKeyString = this.#getKeystring(this.root);
    const childKeyString = this.#getKeystring(child);
    const parentKeyString = this.#getKeystring(parent);

    return (
      (child.location !== parentKeyString &&
        !Object.keys(this.tree).includes(child.location) &&
        childKeyString !== rootKeyString) ||
      this.idMap[childKeyString] !== undefined
    );
  }

  #getConditionSetIdentifier(object) {
    return object.configuration?.objectStyles?.conditionSetIdentifier;
  }

  #hasItemConditionSetIdentifiers(parent) {
    const objectStyles = parent.configuration?.objectStyles;

    if (!objectStyles) {
      return false;
    }

    for (const itemId in objectStyles) {
      if (
        objectStyles[itemId] &&
        Object.prototype.hasOwnProperty.call(objectStyles[itemId], 'conditionSetIdentifier')
      ) {
        return true;
      }
    }

    return false;
  }

  #getAllConditionSetIdentifiers(parent) {
    const objectStyles = parent.configuration?.objectStyles;
    const identifiers = [];

    if (!objectStyles) {
      return identifiers;
    }

    if (objectStyles.conditionSetIdentifier) {
      identifiers.push({
        identifier: objectStyles.conditionSetIdentifier,
        location: 'configuration.objectStyles.conditionSetIdentifier'
      });
    }

    Object.keys(objectStyles).forEach((itemId) => {
      if (objectStyles[itemId]?.conditionSetIdentifier) {
        identifiers.push({
          identifier: objectStyles[itemId].conditionSetIdentifier,
          location: `configuration.objectStyles.${itemId}.conditionSetIdentifier`
        });
      }
    });

    return identifiers;
  }

  /**
   * @private
   * @param {Object} completedTree
   */
  saveAs(completedTree) {
    this.JSONExportService.export(completedTree, { filename: this.root.name + '.json' });
  }

  /**
   * @private
   * @returns {Object}
   */
  #wrapTree() {
    return {
      openmct: this.tree,
      rootId: this.#getKeystring(this.root)
    };
  }

  #copy(object) {
    return JSON.parse(JSON.stringify(object));
  }
}

export { EXPORT_AS_JSON_ACTION_KEY };

export default ExportAsJSONAction;
