import { describe, it, expect } from 'vitest';
import { dayAfterIso } from '../../src/utils/isoDate';

describe('dayAfterIso', () => {
  it('returns the next day', () => {
    expect(dayAfterIso('2026-12-25')).toBe('2026-12-26');
  });

  it('rolls over month, year and leap day', () => {
    expect(dayAfterIso('2026-11-30')).toBe('2026-12-01');
    expect(dayAfterIso('2026-12-31')).toBe('2027-01-01');
    expect(dayAfterIso('2028-02-28')).toBe('2028-02-29');
    expect(dayAfterIso('2027-02-28')).toBe('2027-03-01');
  });

  it('returns undefined for an empty or malformed date', () => {
    expect(dayAfterIso('')).toBeUndefined();
    expect(dayAfterIso(null)).toBeUndefined();
    expect(dayAfterIso(undefined)).toBeUndefined();
    expect(dayAfterIso('12/25/2026')).toBeUndefined();
  });
});
