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

import ExportNotebookAsTextAction from './ExportNotebookAsTextAction.js';

describe('Export Notebook as Text action', () => {
  let openmct;
  let action;
  let notebookDomainObject;
  let exportedText;
  const notebookKeyString = 'test-namespace:test-notebook';

  beforeEach((done) => {
    openmct = createOpenMct();
    openmct.on('start', done);
    openmct.startHeadless();

    openmct.annotation.defineTag('science', { label: 'Science' });
    openmct.annotation.defineTag('driving', { label: 'Driving' });

    notebookDomainObject = {
      identifier: {
        namespace: 'test-namespace',
        key: 'test-notebook'
      },
      type: 'notebook',
      name: 'Test Notebook',
      configuration: {
        sections: [
          {
            id: 'section-1',
            name: 'Section 1',
            pages: [
              {
                id: 'page-1',
                name: 'Page 1'
              }
            ]
          }
        ],
        entries: {
          'section-1': {
            'page-1': [
              {
                id: 'entry-1',
                text: 'First entry text'
              },
              {
                id: 'entry-2',
                text: 'Second entry text'
              }
            ]
          }
        }
      }
    };

    action = new ExportNotebookAsTextAction(openmct);

    // capture the text that would otherwise be saved to disk
    exportedText = null;
    spyOn(action, 'showForm').and.callFake((objectPath) => {
      return action.onSave(
        {
          exportMetaData: false,
          exportTags: true
        },
        objectPath
      );
    });
  });

  afterEach(() => resetApplicationState(openmct));

  function stubSaveAndAnnotations(annotations) {
    openmct.objects.get = jasmine
      .createSpy('get')
      .and.returnValue(Promise.resolve(notebookDomainObject));
    openmct.objects.makeKeyString = () => notebookKeyString;
    openmct.annotation.getAnnotations = jasmine
      .createSpy('getAnnotations')
      .and.returnValue(Promise.resolve(annotations));

    // Intercept the rendered text and avoid a real headless download.
    const blobConstructor = window.Blob;
    spyOn(window, 'Blob').and.callFake((parts, options) => {
      exportedText = parts.join('');

      return new blobConstructor(parts, options);
    });
    spyOn(URL, 'createObjectURL').and.returnValue('blob:headless');
    spyOn(URL, 'revokeObjectURL');
    spyOn(HTMLAnchorElement.prototype, 'click').and.callFake(function () {
      // prevent file-saver from triggering a navigation/download
      return undefined;
    });
  }

  it('applies only to notebook types', () => {
    expect(action.appliesTo([notebookDomainObject])).toBe(true);
    expect(action.appliesTo([{ type: 'folder' }])).toBe(false);
  });

  it('exports tags for every entry targeted by a shared multi-target annotation', async () => {
    const sharedAnnotation = {
      identifier: { namespace: 'test-namespace', key: 'annotation-1' },
      tags: ['science'],
      _deleted: false,
      targets: [
        { keyString: notebookKeyString, entryId: 'entry-1' },
        { keyString: notebookKeyString, entryId: 'entry-2' }
      ]
    };

    stubSaveAndAnnotations([sharedAnnotation]);

    await action.invoke([notebookDomainObject]);

    expect(exportedText).toContain('First entry text');
    expect(exportedText).toContain('Second entry text');
    // both entries must carry the tag, not only the first target
    const tagsMatches = exportedText.match(/Tags: Science/g) || [];
    expect(tagsMatches.length).toBe(2);
  });

  it('merges distinct tags from several annotations on the same entry', async () => {
    const annotationOne = {
      identifier: { namespace: 'test-namespace', key: 'annotation-1' },
      tags: ['science'],
      _deleted: false,
      targets: [{ keyString: notebookKeyString, entryId: 'entry-1' }]
    };
    const annotationTwo = {
      identifier: { namespace: 'test-namespace', key: 'annotation-2' },
      tags: ['driving'],
      _deleted: false,
      targets: [{ keyString: notebookKeyString, entryId: 'entry-1' }]
    };

    stubSaveAndAnnotations([annotationOne, annotationTwo]);

    await action.invoke([notebookDomainObject]);

    expect(exportedText).toContain('Tags: Science, Driving');
  });

  it('does not emit an empty Tags line when an entry has no tags', async () => {
    const otherNotebookKeyString = 'test-namespace:other-notebook';
    const annotationElsewhere = {
      identifier: { namespace: 'test-namespace', key: 'annotation-1' },
      tags: ['science'],
      _deleted: false,
      targets: [{ keyString: otherNotebookKeyString, entryId: 'entry-1' }]
    };

    stubSaveAndAnnotations([annotationElsewhere]);

    await action.invoke([notebookDomainObject]);

    expect(exportedText).not.toContain('Tags:');
    expect(exportedText).toContain('First entry text');
  });
});
