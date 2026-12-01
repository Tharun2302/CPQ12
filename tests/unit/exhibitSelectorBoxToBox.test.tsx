// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

import ExhibitSelector from '../../src/components/ExhibitSelector';

// "Box to Box" sat on the selector's hide list from before any Box to Box exhibit existed, so the
// exhibits uploaded for it never appeared when generating an agreement.

const exhibit = (over: Record<string, unknown>) => ({
  _id: 'e1', name: 'Box to Box Standard Plan - Standard Include', description: '',
  fileName: 'b.docx', fileSize: 1024, category: 'content', combinations: ['box-to-box'],
  planType: 'standard', includeType: 'included', displayOrder: 1, keywords: [], isRequired: false,
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...over,
});

const CATALOGUE = [
  exhibit({}),
  exhibit({ _id: 'e2', name: 'Box to Box Standard Plan - Standard Not Include', includeType: 'notincluded' }),
  exhibit({ _id: 'e3', name: 'Google MyDrive to Box Standard Plan - Standard Include', combinations: ['google-mydrive-to-box'] }),
  exhibit({ _id: 'e4', name: 'Google MyDrive to Box Standard Plan - Standard Not Include', includeType: 'notincluded', combinations: ['google-mydrive-to-box'] }),
];

const json = (body: unknown) =>
  Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ExhibitSelector Box to Box', () => {
  it('shows the Box to Box folder and keeps the other hidden combinations hidden', async () => {
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/combinations')) return json({ success: true, combinations: [] });
      if (url.includes('/api/exhibits')) return json({ success: true, exhibits: CATALOGUE });
      return json({ success: true });
    }));
    render(<ExhibitSelector combination="multi-combination" selectedExhibits={[]} onExhibitsChange={() => {}} />);

    await waitFor(() => expect(screen.getAllByText(/^Box to Box$/i).length).toBeGreaterThan(0));
    expect(screen.queryByText(/^Google MyDrive to Box$/i)).toBeNull();
  });
});
