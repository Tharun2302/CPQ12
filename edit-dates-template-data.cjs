'use strict';

// Kept out of server.cjs so the merge rule is unit tested without a database.

const MAX_VALUE_LENGTH = 200;

// Must include every key in src/utils/contractDateValues.ts (a unit test checks this)
const DATE_TEMPLATE_KEYS = new Set([
  '{{Effective Date}}', '{{effective_date}}', '{{effectiveDate}}', '{{Date}}', '{{date}}',
  '{{current_date}}', '{{currentDate}}', '{{generation_date}}', '{{today}}',
  '{{Start_date}}', '{{start_date}}', '{{startdate}}', '{{project_start_date}}', '{{project_start}}', '{{service_start_date}}',
  '{{service_end_date}}', '{{End_date}}', '{{end_date}}', '{{enddate}}', '{{project_end_date}}', '{{project_end}}',
  '{{End date}}', '{{end date}}',
  '{{quote_expiry_date}}', '{{quoteExpiryDate}}', '{{expiry_date}}', '{{expiryDate}}',
  '{{quote_expiry_date_long}}', '{{quoteExpiryDateLong}}', '{{expiry_date_long}}', '{{quote_validity_line}}',
]);

const isPlainObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

// Stored date text must follow what Edit Dates printed; only existing date keys with string values are taken
function mergeEditedTemplateData(stored, incoming) {
  if (!isPlainObject(stored) || !isPlainObject(incoming)) return null;
  const merged = { ...stored };
  for (const key of Object.keys(incoming)) {
    if (!DATE_TEMPLATE_KEYS.has(key) || !Object.prototype.hasOwnProperty.call(stored, key)) continue;
    const value = incoming[key];
    if (typeof value === 'string' && value.length <= MAX_VALUE_LENGTH) merged[key] = value;
  }
  return merged;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_FIELD_NAMES = ['projectStartDate', 'effectiveDate', 'quoteExpiryDate'];
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const FILE_SIGNATURES = { pdf: '%PDF-', docx: 'PK' };

// A blank date is allowed (it clears the field); anything else must be a real YYYY-MM-DD day
function normalizeEditedDates(input) {
  if (!isPlainObject(input)) return { ok: false, error: 'dates object is required' };
  const dates = {};
  for (const name of DATE_FIELD_NAMES) {
    const value = input[name];
    if (value === undefined || value === null || value === '') { dates[name] = null; continue; }
    const parsed = typeof value === 'string' && ISO_DATE.test(value) ? new Date(`${value}T00:00:00Z`) : null;
    if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
      return { ok: false, error: `${name} must be a real date in YYYY-MM-DD format` };
    }
    dates[name] = value;
  }
  return { ok: true, dates };
}

// Returns an error message, or null when the bytes look like the kind of file claimed
function checkEditedFile(buffer, kind) {
  if (buffer.length > MAX_FILE_BYTES) return `${kind} file is too large`;
  if (buffer.subarray(0, FILE_SIGNATURES[kind].length).toString('latin1') !== FILE_SIGNATURES[kind]) {
    return `${kind} file is not a valid ${kind.toUpperCase()}`;
  }
  return null;
}

module.exports = { DATE_TEMPLATE_KEYS, mergeEditedTemplateData, normalizeEditedDates, checkEditedFile };
