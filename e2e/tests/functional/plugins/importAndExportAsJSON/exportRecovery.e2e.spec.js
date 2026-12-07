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

/*
This suite verifies that an export interrupted by a deep read failure does
not leave a hanging progress dialog or publish a half bundle, and that after
recovery the bundle can be re-imported into a fresh folder with shared
references and original text intact.
*/

import fs from 'fs/promises';

import { createDomainObjectWithDefaults } from '../../../../appActions.js';
import { expect, test } from '../../../../baseFixtures.js';

test.describe('Export as JSON deep-read recovery', () => {
  test('interrupting a deep read fails loudly, then re-import into a new folder succeeds', async ({
    page
  }) => {
    await page.goto('./', { waitUntil: 'domcontentloaded' });
    const sourceFolder = await createDomainObjectWithDefaults(page, {
      type: 'Folder',
      name: 'Source folder'
    });
    const timer = await createDomainObjectWithDefaults(page, {
      type: 'Timer',
      name: 'Shared timer',
      parent: sourceFolder.uuid
    });

    // The local storage provider reads objects in-page, so make the first deep
    // object read fail once to simulate an interrupted deep traversal.
    await page.evaluate(() => {
      const openmct = window.openmct;
      const originalGet = openmct.objects.get.bind(openmct.objects);
      let failed = false;
      openmct.objects.get = (identifier, ...rest) => {
        const keyString = openmct.objects.makeKeyString(identifier);
        if (!failed) {
          failed = true;

          return Promise.reject(new Error(`simulated deep read failure for ${keyString}`));
        }

        return originalGet(identifier, ...rest);
      };
    });

    await page.goto(sourceFolder.url);
    await page.getByLabel('Show selected item in tree').click();
    await page.getByRole('treeitem', { name: /Source folder/ }).click({ button: 'right' });

    // A failed export must never produce a download.
    const downloadPromise = page.waitForEvent('download', { timeout: 4000 });
    await page.getByLabel('Export as JSON').click();
    await expect(downloadPromise).rejects.toThrow();

    // The progress dialog must be dismissed and an error notification shown
    // instead of spinning forever.
    await expect(page.getByRole('progressbar')).toHaveCount(0);
    await expect(page.getByRole('alert')).toContainText(/object dependenc/);

    // Recover: the one-shot failure is spent, so export again succeeds.
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('treeitem', { name: /Source folder/ }).click({ button: 'right' }),
      page.getByLabel('Export as JSON').click()
    ]);

    const downloadPath = await download.path();
    const fileContents = await fs.readFile(downloadPath, 'utf8');
    const bundle = JSON.parse(fileContents);

    expect(bundle.openmct).toHaveProperty(Object.keys(bundle.openmct)[0]);
    const sourceRoot = bundle.openmct[bundle.rootId];
    expect(sourceRoot.composition).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: timer.uuid })])
    );

    // Re-import the recovered bundle into a brand new folder.
    const recoveryFolder = await createDomainObjectWithDefaults(page, {
      type: 'Folder',
      name: 'Recovery folder'
    });
    const reimportFile = {
      name: `${recoveryFolder.uuid}-reimport.json`,
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(bundle))
    };
    await page.goto(recoveryFolder.url);

    await page.getByLabel('Show selected item in tree').click();
    await page.getByRole('treeitem', { name: /Recovery folder/ }).click({ button: 'right' });
    await page.getByLabel('Import from JSON').click();
    await page.getByLabel('Select File...').setInputFiles(reimportFile);
    await page.getByRole('button', { name: 'Save' }).click();

    const preview = page.getByRole('dialog', { name: 'Modal Overlay' });
    await expect(preview).toContainText('All internal references resolve');
    await preview.getByRole('button', { name: 'Import' }).click();
    await expect(preview).toBeHidden();

    // The imported folder keeps its original text and the shared timer
    // reference resolves inside the re-imported graph.
    await expect(page.getByRole('treeitem', { name: /Source folder/ })).toBeVisible();
    const importedGraph = await page.evaluate(async (recoveryUuid) => {
      const openmct = window.openmct;
      const recovery = await openmct.objects.get({ namespace: '', key: recoveryUuid });
      const [importedRoot] = await openmct.composition.get(recovery).load();
      const rootModel = await openmct.objects.get(importedRoot.identifier);
      const [timerRef] = rootModel.composition;
      const timerModel = await openmct.objects.get(timerRef);

      return {
        rootName: rootModel.name,
        timerName: timerModel.name,
        timerIdentifier: timerRef
      };
    }, recoveryFolder.uuid);

    expect(importedGraph.rootName).toBe('Source folder');
    expect(importedGraph.timerName).toBe('Shared timer');
    expect(importedGraph.timerIdentifier.namespace).toBe('');
  });
});
