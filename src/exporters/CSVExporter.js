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

import CSV from 'comma-separated-values';
import { saveAs } from 'file-saver';

/**
 * Neutralize spreadsheet formula injection (CSV injection) for a cell value by
 * prefixing a string value with a single quote when it could be interpreted
 * by a spreadsheet as a formula (leading =, +, -, @, tab or CR, optionally
 * after leading whitespace).
 *
 * Only text is neutralized: actual numbers (including legitimate negative
 * numbers such as `-42.5`) and boolean values are returned untouched so their
 * type and precision are preserved. Null/undefined normalize to an empty cell.
 * @see https://owasp.org/www-community/attacks/CSV_Injection
 * @param {*} value
 * @returns {*}
 */
export function sanitizeCsvFormulaInjection(value) {
  if (value === null || value === undefined) {
    return '';
  }

  if (typeof value !== 'string') {
    // Numbers (negative or otherwise), booleans and other non-text values
    // cannot be interpreted as a formula and must keep their exact value.
    return value;
  }

  const str = String(value);
  if (/^\s*[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }

  return str;
}

/**
 * Column types whose values are numeric and therefore must not be
 * formula-neutralized (e.g. a legitimate negative number `-12.3`).
 */
const NUMERIC_COLUMN_TYPES = new Set(['number', 'float', 'integer', 'int', 'numeric']);

/**
 * A finite number in its canonical string form. Used to tell a legitimate
 * numeric value (e.g. `-12.3` from a number-formatted telemetry column whose
 * metadata omits an explicit format) apart from text that merely starts with a
 * sign, such as `-inject-minus`.
 */
const NUMERIC_STRING_REGEX = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function isNumericString(value) {
  return NUMERIC_STRING_REGEX.test(value) && Number.isFinite(Number(value));
}

/**
 * Apply spreadsheet formula-injection protection to one CSV cell based on the
 * semantic type of its column. Text columns are neutralized; numeric columns
 * keep their values verbatim; null/undefined become empty cells.
 *
 * @param {*} value the already-formatted cell value
 * @param {string} [columnType] metadata `format`/type of the column
 * @returns {*}
 */
export function sanitizeCsvCell(value, columnType) {
  if (value === null || value === undefined) {
    return '';
  }

  if (typeof value === 'number') {
    // Actual numbers can never be formulas; keep exact value and precision.
    return value;
  }

  if (typeof value !== 'string') {
    return value;
  }

  if (
    (columnType && NUMERIC_COLUMN_TYPES.has(String(columnType).toLowerCase())) ||
    isNumericString(value)
  ) {
    // Numeric metadata (or a value that is unambiguously numeric) keeps its
    // exact text so negative signs and trailing precision survive the export.
    return value;
  }

  return sanitizeCsvFormulaInjection(value);
}

/**
 * Encodes tabular data as CSV and triggers a browser download via FileSaver.
 *
 * Formula-injection protection is applied at this file boundary for every cell:
 * text columns are neutralized via {@link sanitizeCsvCell}, numeric columns keep
 * their exact values, and null/undefined render as empty cells.
 */
class CSVExporter {
  /**
   * @param {Object[]} rows Each object's keys should align with the header list.
   * @param {Object} [options]
   * @param {string[]} [options.headers] Column keys and order; defaults to sorted
   *   keys of the first row.
   * @param {string} [options.filename] Download filename; defaults to `export.csv`.
   * @param {Object<string, string>} [options.columnTypes] Map of column key to its
   *   semantic type/format. Text columns (the default, including the Name column)
   *   are neutralized against spreadsheet formula injection; numeric columns keep
   *   exact values such as negative numbers and full precision.
   */
  export(rows, options) {
    let headers = (options && options.headers) || Object.keys(rows[0] || {}).sort();
    let filename = (options && options.filename) || 'export.csv';
    let columnTypes = (options && options.columnTypes) || {};
    let sanitizedRows = rows.map((row) => sanitizeRow(row, headers, columnTypes));

    let csvText = new CSV(sanitizedRows, { header: headers }).encode();
    let blob = new Blob([csvText], { type: 'text/csv' });
    this.save(blob, filename);
  }

  /**
   * Trigger the browser download. Kept as an overridable method so callers
   * (and tests) can capture the generated blob instead of downloading it.
   * @param {Blob} blob
   * @param {string} filename
   */
  save(blob, filename) {
    saveAs(blob, filename);
  }
}

/**
 * Sanitize one row at the file boundary so any text telemetry value (not just
 * object names) cannot execute as a formula, while preserving numeric
 * semantics, precision and empty cells.
 * @private
 */
function sanitizeRow(row, headers, columnTypes) {
  let sanitizedRow = {};

  headers.forEach((header) => {
    let value = row[header];

    if (value === null || value === undefined) {
      sanitizedRow[header] = '';
    } else {
      sanitizedRow[header] = sanitizeCsvCell(value, columnTypes[header]);
    }
  });

  return sanitizedRow;
}

export default CSVExporter;
