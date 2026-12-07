// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../src/hooks/useAuth', () => ({
  useAuth: () => ({ user: { email: 'rep@cpq12.test' } }),
}));

// pdfjs-dist needs DOMMatrix, which jsdom lacks; the viewer only renders inside the preview modal
vi.mock('../../src/components/PdfCanvasViewer', () => ({ default: () => null }));

vi.mock('file-saver', () => ({ saveAs: vi.fn() }));

import { saveAs } from 'file-saver';
import ApprovalDashboard from '../../src/components/ApprovalDashboard';
import { approvalWorkflowServiceMongoDB } from '../../src/services/approvalWorkflowServiceMongoDB';
import type { ApprovalStep, ApprovalWorkflow } from '../../src/types/approval';

const MIN = 60_000;
const NOV_MS = new Date(2026, 10, 20, 9, 0).getTime();
const OCT_MS = new Date(2026, 9, 5, 9, 0).getTime();
const NOW_MS = new Date(2026, 11, 3, 12, 0).getTime();
const iso = (ms: number) => new Date(ms).toISOString();
const BOM_PREFIX = new RegExp(`^${String.fromCharCode(0xfeff)}`);
const ROLES = ['Team Approval', 'Technical Team', 'Legal Team'];

function makeWorkflow(
  id: string,
  client: string,
  createdMs: number,
  status: ApprovalWorkflow['status'],
  steps: Partial<ApprovalStep>[] = [],
): ApprovalWorkflow {
  return {
    id,
    documentId: `${client.replace(/\s/g, '')}_${id}`,
    documentType: 'SOW',
    clientName: client,
    amount: 1000,
    creatorEmail: 'rep@cpq12.test',
    creatorName: 'Sales Rep',
    status,
    currentStep: 1,
    totalSteps: ROLES.length,
    workflowSteps: ROLES.map((role, i) => ({
      step: i + 1,
      role,
      email: `step${i + 1}@cpq12.test`,
      status: 'pending',
      ...steps[i],
    })),
    createdAt: iso(createdMs),
    updatedAt: iso(createdMs),
  };
}

const NOV_APPROVED = makeWorkflow('n1', 'Nova Client', NOV_MS, 'approved', [
  { status: 'approved', timestamp: iso(NOV_MS + 5 * MIN) },
  { status: 'approved', timestamp: iso(NOV_MS + 65 * MIN) },
  { status: 'approved', timestamp: iso(NOV_MS + 125 * MIN) },
]);
const OCT_PENDING = {
  ...makeWorkflow('o1', 'Octo Client', OCT_MS, 'pending'),
  creatorEmail: 'other@cpq12.test',
  creatorName: 'Other Rep',
};
const OCT_APPROVED = makeWorkflow('o2', 'Octa Client', OCT_MS + MIN, 'approved', [
  { status: 'approved', timestamp: iso(OCT_MS + 2 * MIN) },
  { status: 'approved', timestamp: iso(OCT_MS + 3 * MIN) },
  { status: 'approved', timestamp: iso(OCT_MS + 4 * MIN) },
]);

async function renderDashboard(workflows: ApprovalWorkflow[] = [NOV_APPROVED, OCT_PENDING, OCT_APPROVED]) {
  vi.spyOn(approvalWorkflowServiceMongoDB, 'getAllWorkflows').mockResolvedValue(workflows);
  render(
    <MemoryRouter initialEntries={['/approval']}>
      <ApprovalDashboard />
    </MemoryRouter>,
  );
  await act(async () => {});
}

const monthSelect = () => screen.getByLabelText('Filter by month created') as HTMLSelectElement;
const pickMonth = (value: string) => fireEvent.change(monthSelect(), { target: { value } });
const cardButton = (name: RegExp) => screen.getByRole('button', { name });

async function savedCsv(): Promise<{ text: string; fileName: string }> {
  const [blob, fileName] = vi.mocked(saveAs).mock.calls.at(-1) as unknown as [Blob, string];
  const text = await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });
  return { text, fileName };
}

let fetchGuard: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW_MS);
  // GET /api/approval-workflows writes to the live DB, so any real request must fail loudly
  fetchGuard = vi.fn(() => Promise.reject(new Error('Network calls are not allowed in this test')));
  vi.stubGlobal('fetch', fetchGuard);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  const realFetchCalls = fetchGuard.mock.calls.length;
  // vitest.config.ts does not enable globals, so RTL's auto-cleanup never registers
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.mocked(saveAs).mockClear();
  vi.unstubAllGlobals();
  expect(realFetchCalls).toBe(0);
});

describe('Approval month filter', () => {
  it('lists each month that has deals, newest first', async () => {
    await renderDashboard();
    const labels = Array.from(monthSelect().options).map((o) => o.textContent);
    expect(labels).toEqual(['All months', 'November 2026 (1)', 'October 2026 (2)']);
  });

  it('shows only the picked month and updates the count cards', async () => {
    await renderDashboard();
    expect(cardButton(/All approvals: 3 items/)).toBeInTheDocument();

    pickMonth('2026-10');

    expect(screen.queryByText('Nova Client')).not.toBeInTheDocument();
    expect(screen.getByText('Octo Client')).toBeInTheDocument();
    expect(screen.getByText('Octa Client')).toBeInTheDocument();
    expect(cardButton(/All approvals: 2 items/)).toBeInTheDocument();
    expect(cardButton(/Approved: 1 deals/)).toBeInTheDocument();
    expect(cardButton(/Pending approvals: 1 in queue/)).toBeInTheDocument();
  });

  it('offers a way back to all months when a month has no match', async () => {
    await renderDashboard();
    pickMonth('2026-11');
    fireEvent.change(screen.getByPlaceholderText(/Search by deal/), { target: { value: 'zzz' } });

    fireEvent.click(screen.getByRole('button', { name: 'show all months' }));

    expect(monthSelect().value).toBe('');
  });
  it('keeps a picked requester visible when the month has none of their deals', async () => {
    await renderDashboard();
    const requester = screen.getByTitle('Filter by who generated the agreement') as HTMLSelectElement;
    fireEvent.change(requester, { target: { value: 'other@cpq12.test' } });

    pickMonth('2026-11');

    expect(requester.value).toBe('other@cpq12.test');
    expect(requester.selectedOptions[0].textContent).toBe('Other Rep');
    expect(screen.getByRole('button', { name: 'show all months' })).toBeInTheDocument();
  });
});

describe('Approval month download', () => {  it('downloads the picked month with each step time', async () => {
    await renderDashboard();
    pickMonth('2026-11');

    fireEvent.click(screen.getByRole('button', { name: 'Download' }));

    const { text, fileName } = await savedCsv();
    expect(fileName).toBe('approvals-2026-11.csv');
    const lines = text.replace(BOM_PREFIX, '').split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('"Team Lead approval","Technical approval","Legal approval","Total time"');
    expect(lines[1]).toContain('"Nova Client"');
    expect(lines[1]).toContain('"Approved","5m","1h","1h","2h 5m"');
  });

  it('downloads only the deals still shown after the other filters', async () => {
    await renderDashboard();
    pickMonth('2026-10');
    fireEvent.click(cardButton(/Pending approvals/));

    fireEvent.click(screen.getByRole('button', { name: 'Download' }));

    const { text } = await savedCsv();
    const lines = text.replace(BOM_PREFIX, '').split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('"Octo Client"');
  });

  it('cannot download when nothing is shown', async () => {
    await renderDashboard();
    fireEvent.change(screen.getByPlaceholderText(/Search by deal/), { target: { value: 'zzz' } });

    expect(screen.getByRole('button', { name: 'Download' })).toBeDisabled();
  });
});

const NOV_AT_LEGAL = makeWorkflow('n2', 'Lima Client', NOV_MS + MIN, 'in_progress', [
  { status: 'approved', timestamp: iso(NOV_MS + 2 * MIN) },
  { status: 'approved', timestamp: iso(NOV_MS + 3 * MIN) },
]);
const NOV_AT_TEAM = makeWorkflow('n3', 'Tango Client', NOV_MS + 2 * MIN, 'pending');
const STAGE_SET = [NOV_APPROVED, NOV_AT_LEGAL, NOV_AT_TEAM, OCT_PENDING];
const stageSelect = () => screen.getByLabelText('Filter pending deals by approval stage') as HTMLSelectElement;

describe('Approval pending-stage filter', () => {
  it('lists each stage with how many pending deals wait there', async () => {
    await renderDashboard(STAGE_SET);
    const labels = Array.from(stageSelect().options).map((o) => o.textContent);
    expect(labels).toEqual([
      'All stages',
      'Pending at Team Lead (2)',
      'Pending at Technical (0)',
      'Pending at Legal (1)',
    ]);
  });

  it('shows only deals waiting at the picked stage and switches to the Pending card', async () => {
    await renderDashboard(STAGE_SET);
    fireEvent.change(stageSelect(), { target: { value: 'legal' } });

    expect(screen.getByText('Lima Client')).toBeInTheDocument();
    expect(screen.queryByText('Tango Client')).not.toBeInTheDocument();
    expect(screen.queryByText('Nova Client')).not.toBeInTheDocument();
    // The card title text is always there; the section heading appears only on the Pending view
    expect(screen.getAllByText('Pending Approvals')).toHaveLength(2);
    expect(cardButton(/All approvals: 1 items/)).toBeInTheDocument();
    expect(cardButton(/^Approved: 0 deals/)).toBeInTheDocument();
    expect(cardButton(/Pending approvals: 1 in queue/)).toBeInTheDocument();
    // Every stage keeps its own count while one is picked
    expect(stageSelect().options[1].textContent).toBe('Pending at Team Lead (2)');
  });

  it('combines with the month filter and counts only that month', async () => {
    await renderDashboard(STAGE_SET);
    pickMonth('2026-11');
    expect(stageSelect().options[1].textContent).toBe('Pending at Team Lead (1)');

    fireEvent.change(stageSelect(), { target: { value: 'team' } });

    expect(screen.getByText('Tango Client')).toBeInTheDocument();
    expect(screen.queryByText('Octo Client')).not.toBeInTheDocument();
  });

  it('clears the stage when the Approved card is opened', async () => {
    await renderDashboard(STAGE_SET);
    fireEvent.change(stageSelect(), { target: { value: 'team' } });

    fireEvent.click(cardButton(/^Approved: 0 deals/));

    expect(stageSelect().value).toBe('');
    expect(cardButton(/^Approved: 1 deals/)).toBeInTheDocument();
    expect(screen.getByText('Nova Client')).toBeInTheDocument();
  });

  it('names the download after the month and stage', async () => {
    await renderDashboard(STAGE_SET);
    pickMonth('2026-11');
    fireEvent.change(stageSelect(), { target: { value: 'legal' } });

    fireEvent.click(screen.getByRole('button', { name: 'Download' }));

    const { text, fileName } = await savedCsv();
    expect(fileName).toBe('approvals-2026-11-pending-legal.csv');
    const lines = text.replace(BOM_PREFIX, '').split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('"Lima Client"');
    expect(lines[1]).toContain('"In progress","1m","1m","Waiting ');
  });
});