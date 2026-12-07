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

import Snapshot from './snapshot.js';
import { NOTEBOOK_DEFAULT, NOTEBOOK_SNAPSHOT } from './notebook-constants.js';

describe('Snapshot', () => {
  let openmct;
  let snapshot;
  let notebookStorage;
  let notebookDomainObject;
  let calls;

  const snapshotMeta = {
    bounds: { start: 1700000000000, end: 1700000060000 },
    link: '#/browse/mine/telemetry?tc.mode=local&tc.startDelta=60000&tc.endDelta=0',
    objectPath: null,
    openmct: null
  };

  beforeEach((done) => {
    openmct = createOpenMct();
    openmct.on('start', done);
    openmct.startHeadless();

    snapshotMeta.openmct = openmct;

    notebookStorage = {
      identifier: { namespace: 'test-namespace', key: 'test-notebook' },
      defaultSectionId: 'section-1',
      defaultPageId: 'page-1',
      link: '#/browse/mine/notebook'
    };
    notebookDomainObject = {
      identifier: notebookStorage.identifier,
      name: 'Test Notebook',
      type: 'notebook',
      configuration: {
        sections: [
          {
            id: 'section-1',
            name: 'Section 1',
            pages: [{ id: 'page-1', name: 'Page 1' }]
          }
        ],
        entries: {}
      }
    };

    window.localStorage.setItem('notebook-storage', JSON.stringify(notebookStorage));

    calls = [];
    openmct.objects.get = jasmine
      .createSpy('objects.get')
      .and.returnValue(Promise.resolve(notebookDomainObject));
    spyOn(openmct.notifications, 'error');
    spyOn(openmct.notifications, 'info');

    snapshot = new Snapshot(openmct);
  });

  afterEach(() => {
    window.localStorage.setItem('notebook-storage', null);
    window.localStorage.setItem('notebook-snapshot-storage', null);

    return resetApplicationState(openmct);
  });

  it('saves the snapshot image before adding the notebook entry', async () => {
    openmct.objects.save = jasmine.createSpy('objects.save').and.callFake(async () => {
      calls.push('save-image');

      return true;
    });
    spyOn(snapshot, '_saveToDefaultNoteBook').and.callFake(async () => {
      calls.push('add-entry');
    });

    await snapshot._saveSnapShot(NOTEBOOK_DEFAULT, 'data:image/png;base64,AAA', 'thumb', snapshotMeta);

    expect(openmct.objects.save).toHaveBeenCalled();
    expect(snapshot._saveToDefaultNoteBook).toHaveBeenCalled();
    expect(calls).toEqual(['save-image', 'add-entry']);
  });

  it('does not create a notebook entry when the snapshot image fails to save', async () => {
    openmct.objects.save = jasmine
      .createSpy('objects.save')
      .and.returnValue(Promise.reject(new Error('persistence unavailable')));
    spyOn(snapshot, '_saveToDefaultNoteBook');

    await snapshot._saveSnapShot(NOTEBOOK_DEFAULT, 'data:image/png;base64,AAA', 'thumb', snapshotMeta);

    expect(snapshot._saveToDefaultNoteBook).not.toHaveBeenCalled();
    expect(openmct.notifications.error).toHaveBeenCalled();
  });

  it('still stores a non-default snapshot in the snapshot container when capture succeeds', async () => {
    spyOn(snapshot.snapshotContainer, 'addSnapshot');

    await snapshot._saveSnapShot(
      NOTEBOOK_SNAPSHOT,
      'data:image/png;base64,AAA',
      'thumb',
      snapshotMeta
    );

    expect(snapshot.snapshotContainer.addSnapshot).toHaveBeenCalledTimes(1);
  });

  it('notifies and stops when image capture itself fails', () => {
    spyOn(snapshot.imageExporter, 'exportPNGtoSRC').and.returnValue(Promise.reject(new Error('boom')));
    spyOn(snapshot, '_saveSnapShot');

    snapshot.capture(snapshotMeta, NOTEBOOK_DEFAULT, document.createElement('div'));

    return new Promise((resolve) => setTimeout(resolve, 10)).then(() => {
      expect(openmct.notifications.error).toHaveBeenCalled();
      expect(snapshot._saveSnapShot).not.toHaveBeenCalled();
    });
  });
});
