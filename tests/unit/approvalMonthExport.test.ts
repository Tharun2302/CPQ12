import { describe, it, expect } from 'vitest';
import {
  APPROVAL_CSV_HEADERS,
  approvalCsvFileName,
  approvalExportRow,
  buildApprovalCsv,
  csvCell,
  inMonth,
  inPendingStage,
  monthKeyOf,
  monthLabel,
  monthOptions,
  pendingStageOf,
  visibleStepNumbers,
  type ExportWorkflow,
} from '../../src/utils/approvalMonthExport';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// Local-time dates so the month bucket does not depend on the machine's time zone
const CREATED_MS = new Date(2026, 10, 15, 10, 0).getTime();
const iso = (ms: number) => new Date(ms).toISOString();
const BOM_PREFIX = new RegExp(`^${String.fromCharCode(0xfeff)}`);
const EM_DASH = String.fromCharCode(0x2014);

const ROLES = ['Team Approval', 'Technical Team', 'Legal Team', 'Deal Desk'];

function workflow(
  status: string,
  steps: Partial<{ status: string; timestamp: string }>[],
  extra: Partial<ExportWorkflow> = {},
): ExportWorkflow {
  return {
    documentId: 'Acme_JaneDoe_001',
    clientName: 'Jane Doe',
    creatorName: 'Sales Rep',
    creatorEmail: 'rep@cpq12.test',
    status,
    createdAt: iso(CREATED_MS),
    workflowSteps: ROLES.map((role, i) => ({ step: i + 1, role, status: 'pending', ...steps[i] })),
    ...extra,
  };
}

const parseCsv = (csv: string) =>
  csv
    .replace(BOM_PREFIX, '')
    .split('\r\n')
    .map((line) => line.slice(1, -1).split('","'));

describe('month helpers', () => {
  it('buckets a deal by the local month it was created in', () => {
    expect(monthKeyOf(workflow('pending', []))).toBe('2026-11');
    expect(monthKeyOf({ createdAt: iso(new Date(2026, 0, 1, 0, 5).getTime()) })).toBe('2026-01');
  });

  it('returns no month for a missing or broken created date', () => {
    expect(monthKeyOf({})).toBeNull();
    expect(monthKeyOf({ createdAt: 'not a date' })).toBeNull();
  });

  it('lists months newest first with a deal count each', () => {
    const options = monthOptions([
      workflow('pending', [], { createdAt: iso(new Date(2026, 9, 3).getTime()) }),
      workflow('pending', []),
      workflow('approved', []),
      workflow('pending', [], { createdAt: undefined }),
    ]);
    expect(options).toEqual([
      { value: '2026-11', label: 'November 2026', count: 2 },
      { value: '2026-10', label: 'October 2026', count: 1 },
    ]);
  });

  it('matches every deal when no month is picked', () => {
    expect(inMonth(workflow('pending', []), '')).toBe(true);
    expect(inMonth(workflow('pending', []), '2026-11')).toBe(true);
    expect(inMonth(workflow('pending', []), '2026-10')).toBe(false);
  });

  it('labels a month key in words', () => {
    expect(monthLabel('2026-12')).toBe('December 2026');
  });
});

describe('visibleStepNumbers', () => {
  it('leaves Deal Desk out of a standard deal, like the card does', () => {
    expect(visibleStepNumbers(workflow('pending', []))).toEqual([1, 2, 3]);
  });

  it('keeps every step of a non-standard flow', () => {
    const custom: ExportWorkflow = {
      workflowSteps: [
        { step: 1, role: 'Technical Team', status: 'pending' },
        { step: 2, role: 'Deal Desk', status: 'pending' },
      ],
    };
    expect(visibleStepNumbers(custom)).toEqual([1, 2]);
  });
});

describe('approvalExportRow', () => {
  it('gives each finished step its time and the total', () => {
    const done = workflow('approved', [
      { status: 'approved', timestamp: iso(CREATED_MS + MIN) },
      { status: 'approved', timestamp: iso(CREATED_MS + 10 * MIN) },
      { status: 'approved', timestamp: iso(CREATED_MS + DAY + 3 * HOUR + 10 * MIN) },
    ]);
    const row = approvalExportRow(done, CREATED_MS + 5 * DAY);
    expect(row.slice(4)).toEqual(['Approved', '1m', '9m', '1d 3h', '1d 3h']);
  });

  it('shows the live wait on the open step and leaves later steps blank', () => {
    const open = workflow('in_progress', [{ status: 'approved', timestamp: iso(CREATED_MS + MIN) }]);
    const row = approvalExportRow(open, CREATED_MS + 42 * MIN);
    expect(row.slice(4)).toEqual(['In progress', '1m', 'Waiting 41m', '', '42m (so far)']);
  });

  it('marks a rejected step and stops timing after it', () => {
    const rejected = workflow('denied', [
      { status: 'approved', timestamp: iso(CREATED_MS + HOUR) },
      { status: 'denied', timestamp: iso(CREATED_MS + 3 * HOUR) },
    ]);
    const row = approvalExportRow(rejected, CREATED_MS + DAY);
    expect(row.slice(4)).toEqual(['Rejected', '1h', 'Rejected after 2h', '', '3h']);
  });

  it('fills deal, client, requester and created date', () => {
    const row = approvalExportRow(workflow('pending', []), CREATED_MS);
    expect(row.slice(0, 3)).toEqual(['Acme_JaneDoe_001', 'Jane Doe', 'Sales Rep']);
    expect(row[3]).toBe('2026-11-15 10:00');
  });

  it('falls back to the requester email and leaves missing roles blank', () => {
    const noTeam: ExportWorkflow = {
      creatorEmail: 'rep@cpq12.test',
      status: 'pending',
      createdAt: iso(CREATED_MS),
      workflowSteps: [{ step: 1, role: 'Legal Team', status: 'pending' }],
    };
    const row = approvalExportRow(noTeam, CREATED_MS + HOUR);
    expect(row[2]).toBe('rep@cpq12.test');
    expect(row.slice(5, 8)).toEqual(['', '', 'Waiting 1h']);
  });
});

describe('pendingStageOf', () => {
  it('names the first stage not approved yet, like the yellow dot', () => {
    expect(pendingStageOf(workflow('pending', []))).toBe('team');
    expect(pendingStageOf(workflow('in_progress', [{ status: 'approved' }]))).toBe('technical');
    expect(pendingStageOf(workflow('in_progress', [{ status: 'approved' }, { status: 'approved' }]))).toBe(
      'legal',
    );
  });

  it('gives no stage to finished deals', () => {
    expect(pendingStageOf(workflow('approved', []))).toBeNull();
    expect(pendingStageOf(workflow('denied', []))).toBeNull();
  });

  it('ignores Deal Desk once Team, Tech and Legal are done', () => {
    const done = workflow('in_progress', [{ status: 'approved' }, { status: 'approved' }, { status: 'approved' }]);
    expect(pendingStageOf(done)).toBeNull();
  });

  it('treats a missing Technical step as the open one, as the card does', () => {
    const noTech: ExportWorkflow = {
      status: 'in_progress',
      workflowSteps: [
        { step: 1, role: 'Team Approval', status: 'approved' },
        { step: 2, role: 'Legal Team', status: 'pending' },
      ],
    };
    expect(pendingStageOf(noTech)).toBe('technical');
  });

  it('follows step order for flows without a Team step', () => {
    const custom: ExportWorkflow = {
      status: 'pending',
      workflowSteps: [
        { step: 2, role: 'Legal Team', status: 'pending' },
        { step: 1, role: 'Technical Team', status: 'approved' },
      ],
    };
    expect(pendingStageOf(custom)).toBe('legal');
  });

  it('matches every deal when no stage is picked', () => {
    expect(inPendingStage(workflow('approved', []), '')).toBe(true);
    expect(inPendingStage(workflow('pending', []), 'team')).toBe(true);
    expect(inPendingStage(workflow('pending', []), 'legal')).toBe(false);
  });
});

describe('CSV output', () => {
  it('starts with the Excel UTF-8 mark and a header row', () => {
    const csv = buildApprovalCsv([], CREATED_MS);
    expect(csv.charCodeAt(0) === 0xfeff).toBe(true);
    expect(parseCsv(csv)).toEqual([APPROVAL_CSV_HEADERS]);
  });

  it('writes one row per deal', () => {
    const csv = buildApprovalCsv([workflow('pending', []), workflow('approved', [])], CREATED_MS);
    expect(parseCsv(csv)).toHaveLength(3);
  });

  it('escapes quotes and blocks spreadsheet formulas', () => {
    expect(csvCell('Acme "West"')).toBe('"Acme ""West"""');
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell('+1')).toBe('"\'+1"');
    expect(csvCell('-1')).toBe('"\'-1"');
    expect(csvCell('@SUM(A1)')).toBe('"\'@SUM(A1)"');
    expect(csvCell('  =1+1')).toBe('"\'  =1+1"');
    expect(csvCell('Acme - West')).toBe('"Acme - West"');
    expect(csvCell(EM_DASH)).toBe(`"${EM_DASH}"`);
  });

  it('names the file after the month', () => {
    expect(approvalCsvFileName('2026-11')).toBe('approvals-2026-11.csv');
    expect(approvalCsvFileName('')).toBe('approvals-all-months.csv');
    expect(approvalCsvFileName('2026-11', 'legal')).toBe('approvals-2026-11-pending-legal.csv');
  });
});
