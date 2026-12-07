/**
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
 */

import MissingDependencyError from './MissingDependencyError.js';

const WELL_KNOWN_ROOT_KEY_STRINGS = new Set(['mine', 'ROOT']);

/**
 * A reference-aware migration of an Open MCT object graph.
 *
 * The migration only rewrites places that are *known* to hold object
 * references (identifiers, composition arrays, `location` key strings and the
 * condition-set identifiers used by conditional object styles). Ordinary
 * user content — names, notes, descriptions, configuration text — is never
 * rewritten, even when a string happens to equal an old identifier.
 */
export default class ObjectGraphMigration {
  /**
   * @param {Object} openmct the Open MCT API, used for key-string handling
   * @param {Object<string, string>} idMap map of old key strings to new key strings
   * @param {string[]} [graphNamespaces] namespaces that belong to the graph;
   *        references into other namespaces are intentional external links
   */
  constructor(openmct, idMap, graphNamespaces = []) {
    this.openmct = openmct;
    this.idMap = idMap;
    this.graphNamespaces = new Set(graphNamespaces);
    /**
     * Key strings that are known to live outside any bundle (the My Items
     * root and the global root). They are preserved but never reported as
     * missing dependencies.
     * @type {Set<string>}
     */
    this.externalKeyStrings = new Set(WELL_KNOWN_ROOT_KEY_STRINGS);
    /** @type {Array<{owner: string, identifier: string, location: string}>} */
    this.missingReferences = [];
    this._visitedObjects = new Set();
  }

  /**
   * Rewrite every genuine object reference in a domain-object model. The
   * model is mutated in place and also returned for convenience.
   *
   * @param {Object} model a domain object model from the object graph
   * @param {string} ownerKeyString key string of the owning object, for diagnostics
   * @returns {Object} the migrated model
   */
  migrateModel(model, ownerKeyString) {
    if (!model || typeof model !== 'object' || this._visitedObjects.has(model)) {
      return model;
    }

    this._visitedObjects.add(model);

    if (Array.isArray(model.composition)) {
      model.composition = model.composition.map((identifier, index) =>
        this.#migrateIdentifier(identifier, ownerKeyString, `composition[${index}]`)
      );
    }

    if (Object.hasOwn(model, 'location') && typeof model.location === 'string') {
      model.location = this.#migrateKeyString(model.location, ownerKeyString, 'location');
    }

    if (model.identifier && typeof model.identifier === 'object') {
      model.identifier = this.#migrateIdentifier(
        model.identifier,
        ownerKeyString,
        'identifier'
      );
    }

    if (model.configuration?.objectStyles) {
      this.#migrateObjectStyles(model.configuration.objectStyles, ownerKeyString);
    }

    return model;
  }

  /**
   * Migrate an entire exported/imported graph keyed by key string.
   *
   * @param {Object<string, Object>} graph map of key string to domain object model
   * @returns {Object<string, Object>} the migrated graph
   */
  migrateGraph(graph) {
    const migratedGraph = {};

    for (const [oldKeyString, model] of Object.entries(graph)) {
      this.migrateModel(model, oldKeyString);
      const newKeyString = this.#lookupKeyString(oldKeyString, oldKeyString, 'graph entry');
      migratedGraph[newKeyString] = model;
    }

    return migratedGraph;
  }

  /**
   * Throw a {@link MissingDependencyError} if any reference could not be
   * rewritten. References left untouched point at objects that are not part
   * of the graph (missing dependencies or intentional external links).
   */
  assertNoMissingReferences() {
    if (this.missingReferences.length === 0) {
      return;
    }

    const internalMissing = this.missingReferences.filter(({ identifier }) => {
      // External links (identifiers outside the exported namespace) are
      // preserved intentionally; only identifiers that belong to the graph's
      // namespace but are absent from it count as broken dependencies.
      return this.#belongsToGraphNamespace(identifier);
    });

    if (internalMissing.length > 0) {
      throw new MissingDependencyError(internalMissing);
    }
  }

  #belongsToGraphNamespace(identifier) {
    const parsed = this.openmct.objects.parseKeyString(identifier);
    // When no namespaces were declared, every unresolved reference is treated
    // as an internal missing dependency (backwards-compatible behavior).
    if (this.graphNamespaces.size === 0) {
      return true;
    }

    return this.graphNamespaces.has(parsed.namespace);
  }

  /**
   * Rewrite an `{ namespace, key }` identifier. Unknown identifiers are
   * preserved untouched and recorded as missing references.
   */
  #migrateIdentifier(identifier, ownerKeyString, location) {
    if (!identifier || typeof identifier !== 'object') {
      return identifier;
    }

    const oldKeyString = this.openmct.objects.makeKeyString(identifier);
    const newKeyString = this.idMap[oldKeyString];

    if (!newKeyString) {
      this.#recordMissing(ownerKeyString, oldKeyString, location);

      return identifier;
    }

    return this.openmct.objects.parseKeyString(newKeyString);
  }

  /**
   * Rewrite a key-string reference (used by `location`). Unknown key strings
   * are preserved untouched and recorded as missing references.
   */
  #migrateKeyString(keyString, ownerKeyString, location) {
    const newKeyString = this.#lookupKeyString(keyString, ownerKeyString, location);

    return newKeyString;
  }

  #lookupKeyString(keyString, ownerKeyString, location) {
    const newKeyString = this.idMap[keyString];

    if (!newKeyString) {
      if (!this.externalKeyStrings.has(keyString)) {
        this.#recordMissing(ownerKeyString, keyString, location);
      }

      return keyString;
    }

    return newKeyString;
  }

  #migrateObjectStyles(objectStyles, ownerKeyString) {
    if (objectStyles.conditionSetIdentifier) {
      objectStyles.conditionSetIdentifier = this.#migrateIdentifier(
        objectStyles.conditionSetIdentifier,
        ownerKeyString,
        'configuration.objectStyles.conditionSetIdentifier'
      );
    }

    for (const [itemId, style] of Object.entries(objectStyles)) {
      if (style && typeof style === 'object' && style.conditionSetIdentifier) {
        style.conditionSetIdentifier = this.#migrateIdentifier(
          style.conditionSetIdentifier,
          ownerKeyString,
          `configuration.objectStyles.${itemId}.conditionSetIdentifier`
        );
      }
    }
  }

  #recordMissing(ownerKeyString, identifier, location) {
    const alreadyRecorded = this.missingReferences.some(
      (reference) =>
        reference.owner === ownerKeyString &&
        reference.identifier === identifier &&
        reference.location === location
    );

    if (!alreadyRecorded) {
      this.missingReferences.push({
        owner: ownerKeyString,
        identifier,
        location
      });
    }
  }
}
