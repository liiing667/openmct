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

/**
 * Represents a transaction for managing changes to domain objects.
 */
export default class Transaction {
  /**
   * @param {import('./ObjectAPI').default} objectAPI - The object API instance.
   */
  constructor(objectAPI) {
    /** @type {Record<string, DomainObject>} */
    this.dirtyObjects = {};
    /** @type {import('./ObjectAPI').default} */
    this.objectAPI = objectAPI;
    /** @type {Promise<any> | null} */
    this.commitPromise = null;
    /** @type {{saved: Array, failed: Array} | undefined} */
    this.lastCommitResult = undefined;
    /** @type {{refreshed: Array, failed: Array} | undefined} */
    this.lastCancelResult = undefined;
  }

  /**
   * Adds an object to the transaction.
   * @param {DomainObject} object - The object to add.
   */
  add(object) {
    const key = this.objectAPI.makeKeyString(object.identifier);

    this.dirtyObjects[key] = object;
  }

  /**
   * Returns all objects whose changes have not been confirmed by persistence.
   * A partially failed commit intentionally leaves every object in this list,
   * including the ones that were saved successfully, so the work unit can be
   * inspected and retried as a whole.
   *
   * @returns {DomainObject[]}
   */
  getPendingObjects() {
    return Object.values(this.dirtyObjects);
  }

  /**
   * @returns {boolean} true if the work unit contains unconfirmed changes.
   */
  hasPendingChanges() {
    return this.getPendingObjects().length > 0;
  }

  /**
   * @returns {{saved: Array, failed: Array} | undefined} the result of the
   *          most recent commit attempt.
   */
  getLastCommitResult() {
    return this.lastCommitResult;
  }

  /**
   * Cancels the transaction and reverts changes.
   * @returns {Promise<void[]>}
   */
  async cancel() {
    const action = (obj) => this.objectAPI.refresh(obj, true);
    const objects = this.getPendingObjects();
    const results = await Promise.allSettled(
      objects.map((object) => this.createDirtyObjectPromise(object, action))
    );
    const refreshed = [];
    const failed = [];

    results.forEach((result, index) => {
      const object = objects[index];
      const key = this.objectAPI.makeKeyString(object.identifier);

      if (result.status === 'fulfilled') {
        refreshed.push({ object, value: result.value });
        delete this.dirtyObjects[key];
      } else {
        failed.push({ object, error: result.reason });
      }
    });

    this.lastCancelResult = { refreshed, failed };
    this.throwIfFailed(failed, 'refresh');

    return results.map((result) => result.value);
  }

  /**
   * Commits the transaction and saves changes.
   * @returns {Promise<void[]>}
   */
  async commit() {
    // Serialize commits for the same work unit. Calling commit() again while
    // a previous attempt is in flight must not save the same objects twice.
    if (this.commitPromise) {
      return this.commitPromise;
    }

    this.commitPromise = this.saveAllPendingObjects();

    try {
      return await this.commitPromise;
    } finally {
      this.commitPromise = null;
    }
  }

  /**
   * Creates a promise for handling a dirty object.
   * @template T
   * @param {DomainObject} object - The dirty object.
   * @param {(object: DomainObject, ...args: any[]) => Promise<T>} action - The action to perform.
   * @param {...any} args - Additional arguments for the action.
   * @returns {Promise<T>}
   */
  createDirtyObjectPromise(object, action, ...args) {
    // Defer and wrap the action so a synchronous throw is treated the same as
    // a rejected save. Dirty objects are only removed once the entire work
    // unit has been confirmed, never one object at a time.
    return Promise.resolve().then(() => action(object, ...args));
  }

  /**
   * Save every pending object and only clear the work unit when all of them
   * have been confirmed by persistence. If any object fails, the pending list
   * is left intact so a retry can re-save the failed object while already
   * persisted objects resolve as no-ops.
   *
   * @private
   * @returns {Promise<any[]>}
   */
  async saveAllPendingObjects() {
    const objects = this.getPendingObjects();
    const save = this.objectAPI.save.bind(this.objectAPI);
    const results = await Promise.allSettled(
      objects.map((object) => this.createDirtyObjectPromise(object, save))
    );
    const saved = [];
    const failed = [];

    results.forEach((result, index) => {
      const object = objects[index];

      if (result.status === 'fulfilled') {
        saved.push({ object, value: result.value });
      } else {
        failed.push({ object, error: result.reason });
      }
    });

    this.lastCommitResult = { saved, failed };

    if (failed.length > 0) {
      this.throwIfFailed(failed, 'save');
    }

    // Every object in the unit was persisted. Only now is it safe to drop
    // them from the pending list.
    objects.forEach((object) => {
      const key = this.objectAPI.makeKeyString(object.identifier);
      delete this.dirtyObjects[key];
    });

    return results.map((result) => result.value);
  }

  /**
   * Reject with the first failure while retaining information about every
   * failed object on the error.
   *
   * @private
   * @param {Array<{object: DomainObject, error: any}>} failures
   * @param {string} operation
   */
  throwIfFailed(failures, operation) {
    const firstFailure = failures[0];
    let error = firstFailure.error;

    if (error === undefined || error === null) {
      error = new Error(`Transaction ${operation} failed`);
    } else if (typeof error !== 'object') {
      error = new Error(String(error));
    }

    try {
      error.transactionFailures = failures;
      error.transactionOperation = operation;
    } catch {
      // Some errors are frozen or otherwise not extensible. The original
      // rejection is still more useful than replacing it.
    }

    throw error;
  }

  /**
   * Retrieves a dirty object by its identifier.
   * @param {Identifier} identifier - The object identifier.
   * @returns {DomainObject | undefined}
   */
  getDirtyObject(identifier) {
    let dirtyObject;

    Object.values(this.dirtyObjects).forEach((object) => {
      const areIdsEqual = this.objectAPI.areIdsEqual(object.identifier, identifier);
      if (areIdsEqual) {
        dirtyObject = object;
      }
    });

    return dirtyObject;
  }

}

/**
 * @typedef {import('openmct').DomainObject} DomainObject
 * @typedef {import('openmct').Identifier} Identifier
 */
