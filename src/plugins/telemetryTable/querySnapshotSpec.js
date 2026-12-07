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

import {
  SNAPSHOT_PARAM_COLUMNS,
  SNAPSHOT_PARAM_END,
  SNAPSHOT_PARAM_START,
  SNAPSHOT_PARAM_TIME_SYSTEM,
  applyQuerySnapshot,
  buildQuerySnapshotUrl,
  parseQuerySnapshot
} from './querySnapshot.js';

describe('telemetry table query snapshots', () => {
  let openmct;
  let router;

  beforeEach(() => {
    router = {
      params: new URLSearchParams(),
      getCurrentLocation: () => ({
        path: '/browse/mine/table'
      }),
      getAllSearchParams: () => router.params
    };

    openmct = {
      router,
      time: {
        getBounds: () => ({ start: 1000, end: 2000 }),
        getTimeSystem: () => ({ key: 'utc' }),
        setTimeSystem: jasmine.createSpy('setTimeSystem'),
        setMode: jasmine.createSpy('setMode')
      }
    };
  });

  it('builds a shareable URL containing bounds, time system and visible columns', () => {
    const url = buildQuerySnapshotUrl(openmct, ['name', 'utc', 'value']);
    const parsed = new URL(url);
    const hashQuery = parsed.hash.slice(parsed.hash.indexOf('?') + 1);
    const params = new URLSearchParams(hashQuery);

    expect(params.get(SNAPSHOT_PARAM_START)).toBe('1000');
    expect(params.get(SNAPSHOT_PARAM_END)).toBe('2000');
    expect(params.get(SNAPSHOT_PARAM_TIME_SYSTEM)).toBe('utc');
    expect(params.get(SNAPSHOT_PARAM_COLUMNS)).toBe('name,utc,value');
    expect(parsed.hash).toContain('/browse/mine/table');
  });

  it('round-trips a snapshot through URL parameters', () => {
    const url = buildQuerySnapshotUrl(openmct, ['name', 'utc']);
    const parsed = new URL(url);
    router.params = new URLSearchParams(parsed.hash.slice(parsed.hash.indexOf('?') + 1));

    const snapshot = parseQuerySnapshot(openmct);
    expect(snapshot.bounds).toEqual({ start: 1000, end: 2000 });
    expect(snapshot.timeSystemKey).toBe('utc');
    expect(snapshot.columnKeys).toEqual(['name', 'utc']);
  });

  it('returns undefined when the URL has no complete snapshot', () => {
    router.params.set(SNAPSHOT_PARAM_START, '1000');

    expect(parseQuerySnapshot(openmct)).toBeUndefined();
  });

  it('applies the snapshot by switching to fixed mode with the shared bounds', () => {
    const table = {
      configuration: {
        applyVisibleColumnKeys: jasmine.createSpy('applyVisibleColumnKeys')
      }
    };
    const snapshot = {
      bounds: { start: 1000, end: 2000 },
      timeSystemKey: 'utc',
      columnKeys: ['name', 'utc']
    };

    applyQuerySnapshot(openmct, table, snapshot);

    expect(openmct.time.setMode).toHaveBeenCalledOnceWith('fixed', {
      start: 1000,
      end: 2000
    });
    expect(openmct.time.setTimeSystem).not.toHaveBeenCalled();
    expect(table.configuration.applyVisibleColumnKeys).toHaveBeenCalledOnceWith([
      'name',
      'utc'
    ]);
  });

  it('switches time system when the snapshot uses a different one', () => {
    openmct.time.getTimeSystem = () => ({ key: 'local' });
    const table = { configuration: {} };
    const snapshot = {
      bounds: { start: 5, end: 6 },
      timeSystemKey: 'utc',
      columnKeys: []
    };

    applyQuerySnapshot(openmct, table, snapshot);

    expect(openmct.time.setTimeSystem).toHaveBeenCalledOnceWith('utc', { start: 5, end: 6 });
  });
});
