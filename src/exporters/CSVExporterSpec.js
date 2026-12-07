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

import CSVExporter, {
  sanitizeCsvCell,
  sanitizeCsvFormulaInjection
} from './CSVExporter.js';

describe('sanitizeCsvFormulaInjection', () => {
  it('prefixes text values that spreadsheet tools treat as formulas', () => {
    expect(sanitizeCsvFormulaInjection('=1+1')).toBe("'=1+1");
    expect(sanitizeCsvFormulaInjection('+cmd|x')).toBe("'+cmd|x");
    expect(sanitizeCsvFormulaInjection('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(sanitizeCsvFormulaInjection('\t13')).toBe("'\t13");
    expect(sanitizeCsvFormulaInjection('  =evil')).toBe("'  =evil");
    expect(sanitizeCsvFormulaInjection('-inject-minus')).toBe("'-inject-minus");
  });

  it('leaves plain text untouched', () => {
    expect(sanitizeCsvFormulaInjection('Plain Channel')).toBe('Plain Channel');
    expect(sanitizeCsvFormulaInjection('a=b ratio')).toBe('a=b ratio');
    expect(sanitizeCsvFormulaInjection('user@example.com')).toBe('user@example.com');
  });

  it('preserves legitimate negative numbers, precision and other non-text values', () => {
    expect(sanitizeCsvFormulaInjection(-42.5)).toBe(-42.5);
    expect(sanitizeCsvFormulaInjection(-0.0001)).toBe(-0.0001);
    expect(sanitizeCsvFormulaInjection(123456789.1234567)).toBe(123456789.1234567);
    expect(sanitizeCsvFormulaInjection(true)).toBe(true);
  });

  it('normalizes null and undefined to an empty string', () => {
    expect(sanitizeCsvFormulaInjection(null)).toBe('');
    expect(sanitizeCsvFormulaInjection(undefined)).toBe('');
  });
});

describe('sanitizeCsvCell', () => {
  it('neutralizes formula-like text in text columns', () => {
    expect(sanitizeCsvCell('=hyperlink()', 'string')).toBe("'=hyperlink()");
    expect(sanitizeCsvCell('-inject-text', undefined)).toBe("'-inject-text");
  });

  it('keeps negative values verbatim for numeric column types', () => {
    expect(sanitizeCsvCell('-12.30', 'number')).toBe('-12.30');
    expect(sanitizeCsvCell('-12.30', 'float')).toBe('-12.30');
    expect(sanitizeCsvCell('-1', 'integer')).toBe('-1');
    expect(sanitizeCsvCell(-99, 'numeric')).toBe(-99);
  });

  it('keeps numeric-looking values verbatim even without explicit column type', () => {
    expect(sanitizeCsvCell('-12.30', undefined)).toBe('-12.30');
    expect(sanitizeCsvCell('1e-7', undefined)).toBe('1e-7');
    expect(sanitizeCsvCell('-0.0001', 'string')).toBe('-0.0001');
    // text that merely starts with a sign is still neutralized
    expect(sanitizeCsvCell('-inject-minus', undefined)).toBe("'-inject-minus");
  });

  it('turns null/undefined into empty cells', () => {
    expect(sanitizeCsvCell(null, 'string')).toBe('');
    expect(sanitizeCsvCell(undefined, 'number')).toBe('');
  });
});

describe('CSVExporter.export', () => {
  let exporter;
  let savedBlobs;

  beforeEach(() => {
    exporter = new CSVExporter();
    savedBlobs = [];
    spyOn(exporter, 'save').and.callFake((blob) => {
      savedBlobs.push(blob);
    });
  });

  async function getCsvText() {
    expect(savedBlobs.length).toBe(1);

    return savedBlobs[0].text();
  }

  it('protects text cells while keeping numeric negatives, precision and empty cells', async () => {
    const rows = [
      {
        name: '=inject-eq',
        utc: '2024-01-01 00:00:00',
        text: '@cmd',
        value: '-12.30',
        note: null
      },
      {
        name: 'Plain Channel',
        utc: '2024-01-01 00:00:01',
        text: 'ordinary text',
        value: '0.0000001',
        note: ''
      }
    ];

    exporter.export(rows, {
      filename: 'table.csv',
      headers: ['name', 'utc', 'text', 'value', 'note'],
      columnTypes: {
        name: 'string',
        utc: 'utc',
        text: 'string',
        value: 'number'
      }
    });

    const csvText = await getCsvText();

    // every formula-like text value (not just the name column) is neutralized
    expect(csvText).toContain("'=inject-eq");
    expect(csvText).toContain("'@cmd");
    // numeric column keeps the negative sign and full precision
    expect(csvText).toContain('-12.30');
    expect(csvText).not.toContain("'-12.30");
    expect(csvText).toContain('0.0000001');
    // plain text is unchanged
    expect(csvText).toContain('Plain Channel');
    // null and empty string both serialize as empty trailing cells
    const dataLines = csvText.split('\n').slice(1);
    expect(dataLines[0].endsWith('-12.30,')).toBeTrue();
    expect(dataLines[1].endsWith('0.0000001,')).toBeTrue();
  });

  it('exports only the selected headers in the given order', async () => {
    const rows = [
      {
        name: 'a',
        utc: 't',
        value: '1',
        hidden: '=secret'
      }
    ];

    exporter.export(rows, {
      headers: ['value', 'name'],
      columnTypes: {
        name: 'string',
        value: 'number'
      }
    });

    const csvText = await getCsvText();
    const [headerLine] = csvText.split('\n');

    expect(headerLine).toBe('value,name');
    expect(csvText).not.toContain('hidden');
    expect(csvText).not.toContain('secret');
  });
});
