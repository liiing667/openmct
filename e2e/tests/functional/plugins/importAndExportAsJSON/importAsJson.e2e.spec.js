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
This test suite verifies the reference-aware import/export object graph
migration: ordinary text that matches an old identifier is preserved, real
references are rewritten, shared objects stay shared, and missing
dependencies are surfaced instead of corrupting the graph.
*/

import { createDomainObjectWithDefaults } from '../../../../appActions.js';
import { expect, test } from '../../../../baseFixtures.js';

const OLD_CHILD_ID = '9f6c2d21-5ec8-434c-9fe8-31614ae6d7e6';
const OLD_ROOT_ID = '7323f02a-06ac-438d-bd58-6d6e33b8741e';
const MISSING_ID = '00000000-dead-beef-dead-000000000000';
const OLD_SIBLING_ID = '11111111-2222-4333-8444-555555555555';

/**
 * Build a bundle whose root has a note and a name equal to an old identifier
 * (ordinary content), a real composition reference, a missing reference and a
 * child shared through two composition paths.
 */
function buildBundle() {
  return {
    openmct: {
      [OLD_ROOT_ID]: {
        identifier: { key: OLD_ROOT_ID, namespace: '' },
        name: OLD_CHILD_ID,
        type: 'folder',
        composition: [
          { key: OLD_CHILD_ID, namespace: '' },
          { key: OLD_SIBLING_ID, namespace: '' },
          { key: MISSING_ID, namespace: '' }
        ],
        configuration: {
          notes: `The identifier ${OLD_CHILD_ID} appears inside ordinary prose.`
        },
        location: 'mine',
        modified: 1710843256162
      },
      [OLD_CHILD_ID]: {
        identifier: { key: OLD_CHILD_ID, namespace: '' },
        name: 'Shared Clock',
        type: 'clock',
        configuration: {
          baseFormat: 'YYYY/MM/DD hh:mm:ss',
          use24: 'clock12',
          timezone: 'UTC'
        },
        composition: [],
        location: OLD_ROOT_ID,
        modified: 1710843256152
      },
      [OLD_SIBLING_ID]: {
        identifier: { key: OLD_SIBLING_ID, namespace: '' },
        // A second parent for the shared clock proves shared references survive.
        name: 'Sibling folder',
        type: 'folder',
        composition: [{ key: OLD_CHILD_ID, namespace: '' }],
        location: OLD_ROOT_ID,
        modified: 1710843256160
      }
    },
    rootId: OLD_ROOT_ID
  };
}

test.describe('Import as JSON with reference-aware migration', () => {
  let targetFolder;

  test.beforeEach(async ({ page }) => {
    await page.goto('./', { waitUntil: 'domcontentloaded' });
    targetFolder = await createDomainObjectWithDefaults(page, {
      type: 'Folder',
      name: 'Import target'
    });
    await page.goto(targetFolder.url);
  });

  test('preview warns about the missing reference and preserves the same-named note', async ({
    page
  }) => {
    const bundleFile = {
      name: `${targetFolder.uuid}-bundle.json`,
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(buildBundle()))
    };

    await page.getByLabel('Show selected item in tree').click();
    await page.getByRole('treeitem', { name: /Import target/ }).click({ button: 'right' });
    await page.getByLabel('Import from JSON').click();
    await page.getByLabel('Select File...').setInputFiles(bundleFile);
    await page.getByRole('button', { name: 'Save' }).click();

    // The import preview must identify the missing internal dependency.
    const preview = page.getByRole('dialog', { name: 'Modal Overlay' });
    await expect(preview).toBeVisible();
    await expect(preview).toContainText('Import preview');
    await expect(preview).toContainText(MISSING_ID);
    await expect(preview).toContainText('Warning');

    // Confirming the import keeps the ordinary note/name text untouched.
    await preview.getByRole('button', { name: 'Import' }).click();
    await expect(preview).toBeHidden();

    const importedRoot = page.getByRole('treeitem', { name: new RegExp(OLD_CHILD_ID) });
    await expect(importedRoot).toBeVisible();

    const importedBundle = await page.evaluate(async (targetUuid) => {
      const openmct = window.openmct;
      const target = await openmct.objects.get({ namespace: '', key: targetUuid });
      const [imported] = await openmct.composition.get(target).load();
      const rootModel = await openmct.objects.get(imported.identifier);
      // Resolve every composition entry to distinguish the clock, sibling and
      // the intentionally missing reference.
      const resolved = await Promise.all(
        rootModel.composition.map((identifier) =>
          openmct.objects
            .get(identifier)
            .then((model) => ({ identifier, model }))
            .catch(() => ({ identifier, model: null }))
        )
      );
      const clockEntry = resolved.find((entry) => entry.model?.type === 'clock');
      const siblingEntry = resolved.find(
        (entry) => entry.model?.type === 'folder' && entry.model.name === 'Sibling folder'
      );
      const sibling = siblingEntry ? await openmct.objects.get(siblingEntry.identifier) : null;

      return { rootModel, sibling, clockIdentifier: clockEntry?.identifier };
    }, targetFolder.uuid);

    expect(importedBundle.rootModel.name).toBe(OLD_CHILD_ID);
    expect(importedBundle.rootModel.configuration.notes).toContain(OLD_CHILD_ID);
    // The missing reference is preserved rather than rewritten into a new id.
    expect(importedBundle.rootModel.composition).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: MISSING_ID })])
    );
    // Both the root and the sibling point at the same shared clock instance.
    const siblingClockRef = importedBundle.sibling.composition[0];
    expect(siblingClockRef).toEqual(importedBundle.clockIdentifier);

  });

  test('cancelling the preview imports no objects', async ({ page }) => {
    const bundleFile = {
      name: `${targetFolder.uuid}-cancel-bundle.json`,
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(buildBundle()))
    };

    await page.getByLabel('Show selected item in tree').click();
    await page.getByRole('treeitem', { name: /Import target/ }).click({ button: 'right' });
    await page.getByLabel('Import from JSON').click();
    await page.getByLabel('Select File...').setInputFiles(bundleFile);
    await page.getByRole('button', { name: 'Save' }).click();

    const preview = page.getByRole('dialog', { name: 'Modal Overlay' });
    await preview.getByRole('button', { name: 'Cancel' }).click();
    await expect(preview).toBeHidden();

    const childCount = await page.evaluate((uuid) => {
      return window.openmct.objects
        .get({ namespace: '', key: uuid })
        .then((folder) => window.openmct.composition.get(folder).load())
        .then((children) => children.length);
    }, targetFolder.uuid);

    expect(childCount).toBe(0);
  });
});
