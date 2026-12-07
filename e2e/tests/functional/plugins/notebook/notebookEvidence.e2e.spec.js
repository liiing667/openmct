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
 * These tests verify that notebook records remain reviewable evidence:
 *  - a snapshot taken from a real-time (clock) view reopens at the exact,
 *    fixed time range that was captured, instead of resuming the clock;
 *  - a tag applied to several entries is exported for every targeted entry;
 *  - an image that cannot be persisted never produces a half-complete entry.
 */

import { createDomainObjectWithDefaults } from '../../../../appActions.js';
import * as nbUtils from '../../../../helper/notebookUtils.js';
import { expect, streamToString, test } from '../../../../pluginFixtures.js';

const NOTEBOOK_NAME = 'Notebook';
// Key of the built-in "Science" example tag (see example/exampleTags/tags.json).
const SCIENCE_TAG_KEY = '46a62ad1-bb86-4f88-9a17-2a029e12669d';

test.describe('Notebook evidence integrity', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('./', { waitUntil: 'domcontentloaded' });
  });

  test('Reviewing a snapshot taken in real-time reopens the captured fixed time range', async ({
    page
  }) => {
    const notebook = await createDomainObjectWithDefaults(page, { type: NOTEBOOK_NAME });
    // Opening the notebook registers it as the default notebook so that the
    // snapshot menu's "Save to Notebook" action targets it.
    await page.goto(notebook.url);
    const telemetry = await createDomainObjectWithDefaults(page, {
      type: 'Sine Wave Generator'
    });

    // Open the live view with a running local clock.
    await page.goto(
      `${telemetry.url}?tc.mode=local&tc.startDelta=60000&tc.endDelta=0&tc.timeSystem=utc`
    );
    await page.waitForURL(/tc\.mode=local/);

    // Capture the bounds at the instant the snapshot is taken.
    const capturedBounds = await page.evaluate(() => {
      const bounds = window.openmct.time.getBounds();

      return { start: bounds.start, end: bounds.end };
    });

    // Save the snapshot directly into the default notebook.
    await page.getByLabel('Open the Notebook Snapshot Menu').click();
    await page.getByRole('menuitem', { name: /Save to Notebook/ }).click();

    await page.goto(notebook.url);
    const embedLink = page.locator('.c-ne__embed__link').first();
    await expect(embedLink).toBeVisible();

    // The stored historic link must already be pinned to fixed mode with the
    // exact bounds captured at snapshot time.
    const historicLink = await page.evaluate(async (identifier) => {
      const notebookObject = await window.openmct.objects.get(identifier);
      const sections = notebookObject.configuration.entries;
      const firstSection = Object.values(sections)[0];
      const firstPageEntries = Object.values(firstSection)[0];
      const firstEmbed = firstPageEntries[0].embeds[0];

      return firstEmbed.historicLink;
    }, notebook.identifier);

    const linkParams = new URLSearchParams(historicLink.slice(historicLink.indexOf('?') + 1));
    expect(linkParams.get('tc.mode')).toBe('fixed');
    expect(linkParams.get('tc.startBound')).toBe(String(capturedBounds.start));
    expect(linkParams.get('tc.endBound')).toBe(String(capturedBounds.end));
    expect(linkParams.has('tc.startDelta')).toBe(false);
    expect(linkParams.has('tc.endDelta')).toBe(false);

    // Reopen the original object in its recorded time range.
    await embedLink.click();
    await page.waitForURL(/tc\.mode=fixed/);

    await expect(page).toHaveURL(new RegExp(`tc[.]startBound=${capturedBounds.start}`));
    await expect(page).toHaveURL(new RegExp(`tc[.]endBound=${capturedBounds.end}`));
    expect(new URL(page.url()).searchParams.has('tc.startDelta')).toBe(false);
    expect(new URL(page.url()).searchParams.has('tc.endDelta')).toBe(false);
  });

  test('A tag shared by two entries is exported for both entries, not only the first', async ({
    page
  }) => {
    const notebook = await nbUtils.createNotebookAndEntry(page, 2);

    // Build a single annotation that targets both entries through the API,
    // mirroring the multi-target structure produced by the tagging UI.
    await page.evaluate(async (notebookIdentifier) => {
      const openmct = window.openmct;
      const notebookObject = await openmct.objects.get(notebookIdentifier);
      const keyString = openmct.objects.makeKeyString(notebookIdentifier);
      const entries = Object.values(notebookObject.configuration.entries)[0];
      const pageEntries = Object.values(entries)[0];
      const targets = pageEntries.map((entry) => ({ keyString, entryId: entry.id }));

      await openmct.annotation.create({
        name: 'NOTEBOOK tag',
        domainObject: notebookObject,
        annotationType: openmct.annotation.ANNOTATION_TYPES.NOTEBOOK,
        tags: [SCIENCE_TAG_KEY],
        contentText: 'NOTEBOOK tag',
        targets,
        targetDomainObjects: [notebookObject]
      });
    }, notebook.identifier);

    // Reload so the export reads the persisted multi-target annotation.
    await page.goto(notebook.url);

    await page.locator('button[title="More actions"]').click();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: /Export Notebook as Text/ }).click();
    // Include tags in the export form.
    await page.getByRole('switch', { name: /Include Tags/i }).click();
    await page.getByRole('button', { name: 'Save' }).click();

    const download = await downloadPromise;
    const exportedText = await streamToString(await download.createReadStream());

    const tagLines = exportedText.match(/Tags: Science/g) || [];
    expect(tagLines.length).toBe(2);
  });

  test.describe('when image persistence fails', () => {
    // The failure path logs to the console by design.
    test.use({ failOnConsoleError: false });

    test('An image that fails to persist does not create an entry missing its evidence', async ({
      page
    }) => {
      test.info().annotations.push({
        type: 'issue',
        description: 'Notebook entries must never reference an image that was not saved.'
      });

      await createDomainObjectWithDefaults(page, { type: NOTEBOOK_NAME });

      const entryCountBefore = await page.getByLabel('Notebook Entry').count();

      // Force persistence of snapshot images to fail.
      await page.evaluate(() => {
        window.openmct.objects.save = () => Promise.reject(new Error('simulated save failure'));
      });

      // A real image drop goes through createNewImageEmbed, which must reject.
      const pngBytes = Array.from(
        new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])
      );
      const dropTransfer = await page.evaluateHandle((data) => {
        const dataTransfer = new DataTransfer();
        const file = new File([new Uint8Array(data)], 'broken.png', { type: 'image/png' });
        dataTransfer.items.add(file);

        return dataTransfer;
      }, pngBytes);

      await page.dispatchEvent('.c-notebook__drag-area', 'drop', { dataTransfer: dropTransfer });

      // The failure is surfaced to the operator.
      await expect(page.getByText(/unable to embed image/i)).toBeVisible();

      // No new entry was created without its image evidence.
      expect(await page.getByLabel('Notebook Entry').count()).toBe(entryCountBefore);
    });
  });
});
