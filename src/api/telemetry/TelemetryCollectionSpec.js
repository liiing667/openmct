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

import { createOpenMct, resetApplicationState } from 'utils/testing';

import { TIMESYSTEM_KEY_WARNING } from './constants.js';

describe('Telemetry Collection', () => {
  let openmct;
  let mockMetadataProvider;
  let mockMetadata = {};
  let domainObject;

  beforeEach((done) => {
    openmct = createOpenMct();
    openmct.on('start', done);

    domainObject = {
      identifier: {
        key: 'a',
        namespace: 'b'
      },
      type: 'sample-type'
    };

    mockMetadataProvider = {
      key: 'mockMetadataProvider',
      supportsMetadata() {
        return true;
      },
      getMetadata() {
        return mockMetadata;
      }
    };

    openmct.telemetry.addProvider(mockMetadataProvider);
    openmct.startHeadless();
  });

  afterEach(() => {
    return resetApplicationState();
  });

  it('Warns if telemetry metadata does not match the active timesystem', () => {
    mockMetadata.values = [
      {
        key: 'foo',
        name: 'Bar',
        hints: {
          domain: 1
        }
      }
    ];

    const telemetryCollection = openmct.telemetry.requestCollection(domainObject);
    spyOn(telemetryCollection, '_warn');
    telemetryCollection.load();

    expect(telemetryCollection._warn).toHaveBeenCalledOnceWith(TIMESYSTEM_KEY_WARNING);
  });

  it('Does not warn if telemetry metadata matches the active timesystem', () => {
    mockMetadata.values = [
      {
        key: 'utc',
        name: 'Timestamp',
        format: 'utc',
        hints: {
          domain: 1
        }
      }
    ];

    const telemetryCollection = openmct.telemetry.requestCollection(domainObject);
    spyOn(telemetryCollection, '_warn');
    telemetryCollection.load();

    expect(telemetryCollection._warn).not.toHaveBeenCalled();
  });

  describe('historical query lifecycle', () => {
    let requestProvider;
    let subscriptionProvider;
    let requestCalls;

    beforeEach(() => {
      mockMetadata.values = [
        {
          key: 'utc',
          name: 'Timestamp',
          format: 'utc',
          hints: {
            domain: 1
          }
        },
        {
          key: 'value',
          name: 'Value',
          format: 'number'
        }
      ];

      requestProvider = {
        supportsRequest: () => true,
        request: () => {
          const call = {
            promise: new Promise((resolve, reject) => {
              call.resolve = resolve;
              call.reject = reject;
            })
          };
          requestCalls.push(call);

          return call.promise;
        }
      };

      subscriptionProvider = {
        supportsSubscribe: () => true,
        subscribe: () => () => {}
      };

      openmct.telemetry.addProvider(requestProvider);
      openmct.telemetry.addProvider(subscriptionProvider);
      requestCalls = [];
    });

    function loadCollection() {
      const collection = openmct.telemetry.requestCollection(domainObject);
      collection.load();

      return collection;
    }

    function flushPromises(count = 4) {
      let chain = Promise.resolve();
      for (let i = 0; i < count; i++) {
        chain = chain.then(() => Promise.resolve());
      }

      return chain;
    }

    it('discards a late historical response after the query was superseded', async () => {
      const collection = loadCollection();
      const staleResponse = [{ utc: 2, value: 'stale' }];

      await flushPromises();

      // User changes bounds, which resets and re-requests while the first
      // (ignored-cancellation) provider promise is still pending.
      collection._reset();
      await flushPromises();
      expect(requestCalls.length).toBe(2);

      const newerResponse = [{ utc: 3, value: 'current' }];
      requestCalls[1].resolve(newerResponse);
      await flushPromises();

      // Now the obsolete provider promise resolves anyway.
      requestCalls[0].resolve(staleResponse);
      await flushPromises();

      const values = collection.getAll().map((datum) => datum.value);
      expect(values).not.toContain('stale');
      expect(values).toContain('current');

      collection.destroy();
    });

    it('ignores historical data that arrives after the collection was destroyed', async () => {
      const collection = loadCollection();
      await flushPromises();

      collection.destroy();

      // Provider ignores the AbortSignal and resolves after destroy.
      requestCalls[0].resolve([{ utc: 5, value: 'late' }]);
      await flushPromises();

      expect(collection.getAll()).toEqual([]);
    });

    it('does not write subscription data arriving after destroy', async () => {
      let subscriptionCallback;
      subscriptionProvider.subscribe = (obj, callback) => {
        subscriptionCallback = callback;

        return () => {};
      };

      const collection = loadCollection();
      await flushPromises();
      collection.destroy();

      subscriptionCallback([{ utc: 6, value: 'late-realtime' }]);

      expect(collection.getAll()).toEqual([]);
    });

    it('emits an error event for a failed query and allows a successful retry', async () => {
      const collection = loadCollection();
      const errorHandler = jasmine.createSpy('errorHandler');
      collection.on('error', errorHandler);

      await flushPromises();
      requestCalls[0].reject(new Error('boom'));
      await flushPromises();

      expect(errorHandler).toHaveBeenCalledTimes(1);
      expect(collection.getAll()).toEqual([]);

      const retryStarted = collection.retryHistoricalTelemetry();
      expect(retryStarted).toBeTrue();
      await flushPromises();
      expect(requestCalls.length).toBe(2);

      requestCalls[1].resolve([{ utc: 7, value: 'recovered' }]);
      await flushPromises();

      const values = collection.getAll().map((datum) => datum.value);
      expect(values).toContain('recovered');

      collection.destroy();
    });

    it('does not retry a request that is already in flight', async () => {
      const collection = loadCollection();
      await flushPromises();

      expect(collection.retryHistoricalTelemetry()).toBeFalse();

      requestCalls[0].resolve([]);
      await flushPromises();
      collection.destroy();
    });

    it('keeps requestStarted/requestEnded balanced when a query is superseded', async () => {
      const collection = openmct.telemetry.requestCollection(domainObject);
      let started = 0;
      let ended = 0;
      collection.on('requestStarted', () => {
        started++;
      });
      collection.on('requestEnded', () => {
        ended++;
      });
      collection.load();

      await flushPromises();
      collection._reset();
      await flushPromises();

      requestCalls[0].reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      requestCalls[1].resolve([{ utc: 1, value: 'a' }]);
      await flushPromises();

      expect(started).toBe(2);
      // The superseded request must not emit a second requestEnded.
      expect(ended).toBe(1);

      collection.destroy();
    });
  });
});
