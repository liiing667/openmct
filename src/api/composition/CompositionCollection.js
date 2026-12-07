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

import { isIdentifier, parseKeyString } from '../objects/object-utils';

/**
 * @typedef {import('openmct').DomainObject} DomainObject
 */

/**
 * @typedef {import('./CompositionAPI').default} CompositionAPI
 */

/**
 * @typedef {import('../../../openmct').OpenMCT} OpenMCT
 */

/**
 * @typedef {Object} ListenerMap
 * @property {Array.<any>} add
 * @property {Array.<any>} remove
 * @property {Array.<any>} load
 * @property {Array.<any>} reorder
 */

/**
 * A CompositionCollection represents the list of domain objects contained
 * by another domain object. It provides methods for loading this
 * list asynchronously, modifying this list, and listening for changes to
 * this list.
 *
 * Usage:
 * ```javascript
 *  var myViewComposition = MCT.composition.get(myViewObject);
 *  myViewComposition.on('add', addObjectToView);
 *  myViewComposition.on('remove', removeObjectFromView);
 *  myViewComposition.load(); // will trigger `add` for all loaded objects.
 *  ```
 */
export default class CompositionCollection {
  domainObject;
  #provider;
  #publicAPI;
  #listeners;
  #mutables;
  #trackedChildren;
  /**
   * @constructor
   * @param {DomainObject} domainObject the domain object
   *        whose composition will be contained
   * @param {import('./CompositionProvider').default} provider the provider
   *        to use to retrieve other domain objects
   * @param {OpenMCT} publicAPI the composition API, for
   *        policy checks
   */
  constructor(domainObject, provider, publicAPI) {
    this.domainObject = domainObject;
    /** @type {import('./CompositionProvider').default} */
    this.#provider = provider;
    /** @type {OpenMCT} */
    this.#publicAPI = publicAPI;
    /** @type {ListenerMap} */
    this.#listeners = {
      add: [],
      remove: [],
      load: [],
      reorder: []
    };
    this.onProviderAdd = this.#onProviderAdd.bind(this);
    this.onProviderRemove = this.#onProviderRemove.bind(this);
    this.#mutables = {};
    // Tracks children which have already been emitted for this collection.
    // Keeping this state makes add/remove idempotent, which matters when a
    // composition is observed from more than one place and when a mutation is
    // replayed as part of a cancel or retry.
    this.#trackedChildren = new Map();

    if (this.domainObject.isMutable) {
      this.returnMutables = true;
      let unobserve = this.domainObject.$on('$_destroy', () => {
        Object.values(this.#mutables).forEach((mutable) => {
          this.#publicAPI.objects.destroyMutable(mutable);
        });
        unobserve();
      });
    }
  }
  /**
   * Listen for changes to this composition.  Supports 'add', 'remove', and
   * 'load' events.
   *
   * @param {string} event event to listen for, either 'add', 'remove' or 'load'.
   * @param {(...args: any[]) => void} callback to trigger when event occurs.
   * @param {any} [context] to use when invoking callback, optional.
   */
  on(event, callback, context) {
    if (!this.#listeners[event]) {
      throw new Error('Event not supported by composition: ' + event);
    }

    // A single provider subscription is enough no matter how many consumers
    // are listening on this collection. Registering one provider listener per
    // `on()` call would make a single provider event fan out once per consumer
    // via every duplicate provider callback.
    if (
      this.#listeners[event].length === 0 &&
      this.#provider.on &&
      this.#provider.off
    ) {
      if (event === 'add') {
        this.#provider.on(this.domainObject, 'add', this.onProviderAdd, this);
      }

      if (event === 'remove') {
        this.#provider.on(this.domainObject, 'remove', this.onProviderRemove, this);
      }

      if (event === 'reorder') {
        this.#provider.on(this.domainObject, 'reorder', this.#onProviderReorder, this);
      }
    }

    this.#listeners[event].push({
      callback: callback,
      context: context
    });
  }
  /**
   * Remove a listener.  Must be called with same exact parameters as
   * `off`.
   *
   * @param {string} event
   * @param {(...args: any[]) => void} callback
   * @param {any} [context]
   */
  off(event, callback, context) {
    if (!this.#listeners[event]) {
      throw new Error('Event not supported by composition: ' + event);
    }

    const index = this.#listeners[event].findIndex((l) => {
      return l.callback === callback && l.context === context;
    });

    if (index === -1) {
      throw new Error('Tried to remove a listener that does not exist');
    }

    this.#listeners[event].splice(index, 1);
    if (this.#listeners[event].length === 0) {
      this._destroy();

      // Remove provider listener if this is the last callback to
      // be removed.
      if (this.#provider.off && this.#provider.on) {
        if (event === 'add') {
          this.#provider.off(this.domainObject, 'add', this.onProviderAdd, this);
        } else if (event === 'remove') {
          this.#provider.off(this.domainObject, 'remove', this.onProviderRemove, this);
        } else if (event === 'reorder') {
          this.#provider.off(this.domainObject, 'reorder', this.#onProviderReorder, this);
        }
      }
    }
  }
  /**
   * Add a domain object to this composition.
   *
   * A call to [load]{@link module:openmct.CompositionCollection#load}
   * must have resolved before using this method.
   *
   * **TODO:** Remove `skipMutate` parameter.
   *
   * @param {DomainObject} child the domain object to add
   * @param {boolean} skipMutate
   * **Intended for internal use ONLY.**
   * true if the underlying provider should not be updated.
   */
  add(child, skipMutate) {
    if (!skipMutate) {
      if (!this.#publicAPI.composition.checkPolicy(this.domainObject, child)) {
        throw `Object of type ${child.type} cannot be added to object of type ${this.domainObject.type}`;
      }

      this.#provider.add(this.domainObject, child.identifier);
    } else {
      const keyString = this.#keyStringFor(child);

      if (this.#trackedChildren.has(keyString)) {
        return;
      }

      if (this.returnMutables && this.#publicAPI.objects.supportsMutation(child.identifier)) {
        child = this.#publicAPI.objects.toMutable(child);
        this.#mutables[keyString] = child;
      }

      this.#trackedChildren.set(keyString, child);
      this.#emit('add', child);
    }
  }
  /**
   * Load the domain objects in this composition.
   *
   * @param {AbortSignal} [abortSignal]
   * @returns {Promise.<Array.<DomainObject>>} a promise for
   *          the domain objects in this composition
   * @name load
   */
  async load(abortSignal) {
    const children = await this.#provider.load(this.domainObject);
    const childObjects = await Promise.all(
      children.map((child) => {
        if (isIdentifier(child)) {
          return this.#publicAPI.objects.get(child, abortSignal);
        } else {
          return Promise.resolve(child);
        }
      })
    );
    const loadedObjects = childObjects.filter((child) => child !== undefined && child !== null);
    const previousKeys = [...this.#trackedChildren.keys()];
    const loadedKeys = loadedObjects.map((child) => this.#keyStringFor(child));

    // Reconcile removals first. This makes a reload authoritative and avoids
    // leaving stale children behind when a composition was modified elsewhere.
    previousKeys
      .filter((keyString) => !loadedKeys.includes(keyString))
      .forEach((keyString) => this.remove(parseKeyString(keyString), true));

    loadedObjects.forEach((child) => this.add(child, true));

    // A reload may only change the order of children. In that case the
    // add/remove reconciliation above is a no-op, so emit an explicit reorder
    // to give observers the same single, complete result they would get from
    // an interactive reorder.
    if (previousKeys.length === loadedKeys.length) {
      const previousKeySet = new Set(previousKeys);
      const sameChildren = loadedKeys.every((keyString) => previousKeySet.has(keyString));
      const orderChanged = previousKeys.some(
        (keyString, index) => keyString !== loadedKeys[index]
      );

      if (sameChildren && orderChanged) {
        this.#emit('reorder', this.#reorderPlan(previousKeys, loadedKeys));
      }
    }

    this.#trackedChildren = this.#reorderTrackedChildren(loadedKeys);
    this.#emit('load');

    return childObjects;
  }
  /**
   * Remove a domain object from this composition.
   *
   * A call to [load]{@link module:openmct.CompositionCollection#load}
   * must have resolved before using this method.
   *
   * **TODO:** Remove `skipMutate` parameter.
   *
   * @param {DomainObject} child the domain object to remove
   * @param {boolean} skipMutate
   * **Intended for internal use ONLY.**
   * true if the underlying provider should not be updated.
   * @name remove
   */
  remove(child, skipMutate) {
    if (!skipMutate) {
      this.#provider.remove(this.domainObject, child.identifier);
    } else {
      const keyString = this.#keyStringFor(child);

      if (!this.#trackedChildren.has(keyString)) {
        return;
      }

      if (this.returnMutables) {
        if (this.#mutables[keyString] !== undefined && this.#mutables[keyString].isMutable) {
          this.#publicAPI.objects.destroyMutable(this.#mutables[keyString]);
          delete this.#mutables[keyString];
        }
      }

      this.#trackedChildren.delete(keyString);
      this.#emit('remove', child);
    }
  }
  /**
   * Reorder the domain objects in this composition.
   *
   * A call to [load]{@link module:openmct.CompositionCollection#load}
   * must have resolved before using this method.
   *
   * @param {number} oldIndex
   * @param {number} newIndex
   * @name remove
   */
  reorder(oldIndex, newIndex, _skipMutate) {
    this.#provider.reorder(this.domainObject, oldIndex, newIndex);
  }
  /**
   * Destroy mutationListener
   */
  _destroy() {
    if (this.mutationListener) {
      this.mutationListener();
      delete this.mutationListener;
    }
  }
  /**
   * Handle reorder from provider.
   * @private
   * @param {Object} reorderMap
   */
  #onProviderReorder(reorderMap) {
    const previousKeys = [...this.#trackedChildren.keys()];
    const reorderedKeys = previousKeys.slice();

    reorderMap.forEach(({ oldIndex, newIndex }) => {
      reorderedKeys[newIndex] = previousKeys[oldIndex];
    });

    if (reorderedKeys.length > 0) {
      this.#trackedChildren = this.#reorderTrackedChildren(reorderedKeys);
    }

    this.#emit('reorder', reorderMap);
  }

  /**
   * Build a complete old-index to new-index plan for the given child order.
   * View implementations apply this plan to their current list, so it must
   * describe the final position of every child rather than just the moved one.
   *
   * @private
   * @param {string[]} previousKeys
   * @param {string[]} nextKeys
   * @returns {Array<{oldIndex: number, newIndex: number}>}
   */
  #reorderPlan(previousKeys, nextKeys) {
    return nextKeys.map((keyString, newIndex) => ({
      oldIndex: previousKeys.indexOf(keyString),
      newIndex
    }));
  }

  /**
   * Return a copy of the tracked child map in the given order.
   *
   * @private
   * @param {string[]} orderedKeys
   * @returns {Map<string, DomainObject>}
   */
  #reorderTrackedChildren(orderedKeys) {
    const reordered = new Map();

    orderedKeys.forEach((keyString) => {
      if (this.#trackedChildren.has(keyString)) {
        reordered.set(keyString, this.#trackedChildren.get(keyString));
      }
    });

    return reordered;
  }

  /**
   * Resolve the key string for either a domain object or an identifier.
   *
   * @private
   * @param {DomainObject | import('openmct').Identifier} childOrIdentifier
   * @returns {string}
   */
  #keyStringFor(childOrIdentifier) {
    const identifier = childOrIdentifier?.identifier ?? childOrIdentifier;

    return this.#publicAPI.objects.makeKeyString(identifier);
  }

  /**
   * Handle adds from provider.
   * @private
   * @param {import('openmct').Identifier} childId
   * @returns {DomainObject}
   */
  #onProviderAdd(childId) {
    return this.#publicAPI.objects.get(childId).then(
      function (child) {
        this.add(child, true);

        return child;
      }.bind(this)
    );
  }

  /**
   * Handle removal from provider.
   * @param {DomainObject} child
   */
  #onProviderRemove(child) {
    this.remove(child, true);
  }

  /**
   * Emit events.
   *
   * @private
   * @param {string} event
   * @param {...args.<any>} payload
   */
  #emit(event, ...payload) {
    this.#listeners[event].forEach(function (l) {
      if (l.context) {
        l.callback.apply(l.context, payload);
      } else {
        l.callback(...payload);
      }
    });
  }
}
