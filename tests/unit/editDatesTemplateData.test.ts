import { describe, it, expect } from 'vitest';
import editDates from '../../edit-dates-template-data.cjs';

const { mergeEditedTemplateData, normalizeEditedDates, checkEditedFile } = editDates;

describe('normalizeEditedDates', () => {
  it('accepts real dates and turns blanks into null', () => {
    expect(normalizeEditedDates({ projectStartDate: '2026-12-01', effectiveDate: '', quoteExpiryDate: undefined }))
      .toEqual({ ok: true, dates: { projectStartDate: '2026-12-01', effectiveDate: null, quoteExpiryDate: null } });
  });

  it('refuses anything that is not a real YYYY-MM-DD day', () => {
    for (const bad of ['12/01/2026', '2026-13-01', '2026-02-30', '2026-12-01T00:00:00Z', { $gt: '' }, 20261201]) {
      expect(normalizeEditedDates({ effectiveDate: bad }).ok).toBe(false);
    }
  });

  it('refuses a missing or non-object dates value', () => {
    for (const bad of [undefined, null, 'x', ['2026-12-01']]) expect(normalizeEditedDates(bad).ok).toBe(false);
  });
});

describe('checkEditedFile', () => {
  const pdf = Buffer.from('%PDF-1.7 body');
  const docx = Buffer.from('PK\u0003\u0004 body', 'latin1');

  it('accepts bytes that start like the claimed file', () => {
    expect(checkEditedFile(pdf, 'pdf')).toBeNull();
    expect(checkEditedFile(docx, 'docx')).toBeNull();
  });

  it('refuses the wrong kind of file', () => {
    expect(checkEditedFile(docx, 'pdf')).toMatch(/not a valid PDF/);
    expect(checkEditedFile(pdf, 'docx')).toMatch(/not a valid DOCX/);
  });

  it('refuses a file over the size limit', () => {
    const big = Buffer.alloc(50 * 1024 * 1024 + 1);
    big.write('%PDF-');
    expect(checkEditedFile(big, 'pdf')).toMatch(/too large/);
  });
});

describe('mergeEditedTemplateData', () => {
  const stored = { '{{start_date}}': '07/01/2026', '{{client}}': 'Acme' };

  it('updates keys the agreement already has', () => {
    expect(mergeEditedTemplateData(stored, { '{{start_date}}': '08/01/2026' }))
      .toEqual({ '{{start_date}}': '08/01/2026', '{{client}}': 'Acme' });
  });

  it('ignores new keys, non-date keys, non-strings and very long values', () => {
    const merged = mergeEditedTemplateData(stored, {
      '{{today}}': '08/01/2026',
      '{{client}}': 'Someone Else',
      '{{start_date}}': 'x'.repeat(201),
    });
    expect(merged).toEqual(stored);
    expect(mergeEditedTemplateData(stored, { '{{start_date}}': { $set: 'x' } })).toEqual(stored);
  });

  it('cannot change the object prototype', () => {
    const merged = mergeEditedTemplateData(stored, JSON.parse('{"__proto__": {"polluted": "yes"}}'));
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(merged).toEqual(stored);
  });

  it('returns null when there is nothing valid to merge', () => {
    expect(mergeEditedTemplateData(null, { a: 'b' })).toBeNull();
    expect(mergeEditedTemplateData(stored, undefined)).toBeNull();
    expect(mergeEditedTemplateData(stored, ['x'])).toBeNull();
  });
});
