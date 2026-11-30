// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import CustomDatePicker from '../../src/components/CustomDatePicker';
import { dayAfterIso } from '../../src/utils/isoDate';

describe('Project Start calendar after an Effective Date', () => {
  const effectiveDate = '2026-12-25';
  afterEach(cleanup);

  const openCalendar = (onChange = vi.fn()) => {
    render(<CustomDatePicker value="" minDate={dayAfterIso(effectiveDate)} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    return onChange;
  };

  it('greys out the Effective Date and every day before it', () => {
    openCalendar();
    expect(screen.getByRole('button', { name: '25 December 2026 (unavailable)' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '1 December 2026 (unavailable)' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '26 December 2026' })).toBeEnabled();
  });

  it('only lets a day after the Effective Date be picked', () => {
    const onChange = openCalendar();
    fireEvent.click(screen.getByRole('button', { name: '25 December 2026 (unavailable)' }));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '26 December 2026' }));
    expect(onChange).toHaveBeenCalledWith('2026-12-26');
  });

  it('blocks nothing while the Effective Date is empty', () => {
    render(<CustomDatePicker value="" minDate={dayAfterIso('')} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    expect(screen.queryAllByRole('button', { name: /\(unavailable\)/ })).toHaveLength(0);
  });
});
