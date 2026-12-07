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

import { FIXED_MODE_KEY } from '../../api/time/constants.js';

/**
 * Prefix for all query-snapshot related URL search parameters. Keeping the
 * parameters namespaced keeps them distinct from the global time conductor
 * parameters managed by the URL time settings synchronizer.
 */
export const SNAPSHOT_PARAM_PREFIX = 'table.';
export const SNAPSHOT_PARAM_START = `${SNAPSHOT_PARAM_PREFIX}startBound`;
export const SNAPSHOT_PARAM_END = `${SNAPSHOT_PARAM_PREFIX}endBound`;
export const SNAPSHOT_PARAM_TIME_SYSTEM = `${SNAPSHOT_PARAM_PREFIX}timeSystem`;
export const SNAPSHOT_PARAM_COLUMNS = `${SNAPSHOT_PARAM_PREFIX}columns`;

/**
 * Build a shareable URL that reopens the telemetry table with the exact query
 * currently displayed: fixed time bounds, active time system and the visible
 * column keys (in their configured order). The global time conductor params are
 * normalized to fixed mode so reopening the link restores the same historical
 * range instead of a real-time window.
 *
 * @param {Object} openmct the Open MCT instance
 * @param {string[]} visibleColumnKeys ordered keys of currently visible columns
 * @returns {string} an absolute URL containing the snapshot parameters
 */
export function buildQuerySnapshotUrl(openmct, visibleColumnKeys = []) {
  const bounds = openmct.time.getBounds();
  const timeSystem = openmct.time.getTimeSystem();
  const router = openmct.router;
  const searchParams = new URLSearchParams(router.getAllSearchParams());

  searchParams.set(SNAPSHOT_PARAM_START, String(bounds.start));
  searchParams.set(SNAPSHOT_PARAM_END, String(bounds.end));
  searchParams.set(SNAPSHOT_PARAM_TIME_SYSTEM, timeSystem.key);
  searchParams.set(SNAPSHOT_PARAM_COLUMNS, visibleColumnKeys.join(','));

  const path = router.getCurrentLocation()?.path || '';
  const queryString = searchParams.toString();
  const hash = `#${path}?${queryString}`;

  return new URL(hash, window.location.href).href;
}

/**
 * Read a query snapshot from the current URL, if present.
 *
 * @param {Object} openmct the Open MCT instance
 * @returns {{bounds: {start: number, end: number}, timeSystemKey: string,
 *   columnKeys: string[]}|undefined} the parsed snapshot or `undefined` when
 *   the URL does not contain a complete snapshot
 */
export function parseQuerySnapshot(openmct) {
  const searchParams = openmct.router.getAllSearchParams();

  if (!searchParams) {
    return undefined;
  }

  const start = Number(searchParams.get(SNAPSHOT_PARAM_START));
  const end = Number(searchParams.get(SNAPSHOT_PARAM_END));
  const timeSystemKey = searchParams.get(SNAPSHOT_PARAM_TIME_SYSTEM);
  const columnsParam = searchParams.get(SNAPSHOT_PARAM_COLUMNS);

  if (!Number.isFinite(start) || !Number.isFinite(end) || !timeSystemKey) {
    return undefined;
  }

  const columnKeys = columnsParam
    ? columnsParam
        .split(',')
        .map((key) => key.trim())
        .filter(Boolean)
    : [];

  return {
    bounds: {
      start,
      end
    },
    timeSystemKey,
    columnKeys
  };
}

/**
 * Apply a parsed snapshot to the table: restore the time system/fixed bounds
 * (which re-drives historical queries) and the visible column set.
 *
 * @param {Object} openmct the Open MCT instance
 * @param {Object} table the TelemetryTable instance
 * @param {Object} snapshot result of {@link parseQuerySnapshot}
 */
export function applyQuerySnapshot(openmct, table, snapshot) {
  if (!snapshot) {
    return;
  }

  if (openmct.time.getTimeSystem()?.key !== snapshot.timeSystemKey) {
    openmct.time.setTimeSystem(snapshot.timeSystemKey, snapshot.bounds);
  }

  openmct.time.setMode(FIXED_MODE_KEY, snapshot.bounds);

  if (snapshot.columnKeys.length && table.configuration.applyVisibleColumnKeys) {
    table.configuration.applyVisibleColumnKeys(snapshot.columnKeys);
  }
}
