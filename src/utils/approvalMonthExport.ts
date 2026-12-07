import type { ApprovalWorkflow } from '../types/approval';
import {
  computeApprovalTiming,
  elapsedMs,
  formatDuration,
  liveElapsedLabel,
  stepNumberOf,
  timingForStep,
  type StepTiming,
  type TimingStep,
  type TimingWorkflow,
  type TotalTiming,
} from './approvalTiming';

export interface ExportWorkflow extends TimingWorkflow {
  documentId?: string;
  clientName?: string;
  creatorName?: string;
  creatorEmail?: string;
}

type Expect<T extends true> = T;
// Fails to compile if a real workflow stops fitting the export input
export type ApprovalWorkflowFitsExport = Expect<ApprovalWorkflow extends ExportWorkflow ? true : false>;

export interface MonthOption {
  value: string;
  label: string;
  count: number;
}

const TEAM_ROLE = 'Team Approval';
const TECHNICAL_ROLE = 'Technical Team';
const LEGAL_ROLE = 'Legal Team';
const STANDARD_CARD_ROLES = [TEAM_ROLE, TECHNICAL_ROLE, LEGAL_ROLE, 'Migration Manager', 'Account Manager'];

export const APPROVAL_CSV_HEADERS = [
  'Deal name',
  'Client',
  'Requested by',
  'Created',
  'Status',
  'Team Lead approval',
  'Technical approval',
  'Legal approval',
  'Total time',
];

const STATUS_LABELS: Record<string, string> = {
  pending: 'Pending',
  in_progress: 'In progress',
  approved: 'Approved',
  denied: 'Rejected',
};

// Spreadsheet apps run a cell that starts with one of these as a formula, some even after spaces
const FORMULA_START = /^\s*[=+\-@]|^[\t\r]/;
// Excel reads a CSV without this mark as ANSI and garbles the dash and non-English names
const UTF8_BOM = String.fromCharCode(0xfeff);

const stepsOf = (workflow: ExportWorkflow): TimingStep[] =>
  (Array.isArray(workflow.workflowSteps) ? workflow.workflowSteps : []).filter(Boolean);

const findStep = (workflow: ExportWorkflow, role: string): TimingStep | undefined =>
  stepsOf(workflow).find((step) => step.role === role);

const pad2 = (num: number): string => String(num).padStart(2, '0');

const createdDate = (workflow: ExportWorkflow): Date | null => {
  if (typeof workflow.createdAt !== 'string') return null;
  const date = new Date(workflow.createdAt);
  return Number.isNaN(date.getTime()) ? null : date;
};

export function monthKeyOf(workflow: ExportWorkflow): string | null {
  const date = createdDate(workflow);
  return date ? `${date.getFullYear()}-${pad2(date.getMonth() + 1)}` : null;
}

export function monthLabel(monthKey: string): string {
  const [year, month] = monthKey.split('-').map(Number);
  if (!Number.isFinite(year) || !Number.isFinite(month)) return monthKey;
  return new Date(year, month - 1, 1).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
}

export function monthOptions(workflows: ExportWorkflow[]): MonthOption[] {
  const counts = new Map<string, number>();
  for (const workflow of workflows) {
    const key = workflow ? monthKeyOf(workflow) : null;
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([value, count]) => ({ value, label: monthLabel(value), count }));
}

export function inMonth(workflow: ExportWorkflow, monthKey: string): boolean {
  return !monthKey || monthKeyOf(workflow) === monthKey;
}

export function visibleStepNumbers(workflow: ExportWorkflow): number[] {
  const steps = stepsOf(workflow);
  // Standard deals show only these roles on the card; other flows show every stored step
  const shown = steps.some((step) => step.role === TEAM_ROLE)
    ? STANDARD_CARD_ROLES.map((role) => findStep(workflow, role))
    : steps;
  return shown.map(stepNumberOf).filter((num): num is number => num !== null);
}

export type PendingStage = 'team' | 'technical' | 'legal';

export const PENDING_STAGE_LABELS: Record<PendingStage, string> = {
  team: 'Team Lead',
  technical: 'Technical',
  legal: 'Legal',
};

const STAGE_BY_ROLE: Record<string, PendingStage> = {
  [TEAM_ROLE]: 'team',
  [TECHNICAL_ROLE]: 'technical',
  [LEGAL_ROLE]: 'legal',
};
const OPEN_STATUSES = new Set(['pending', 'in_progress']);
const PASSED_STEP_STATUSES = new Set(['approved', 'notified', 'signed']);

interface CardSlot {
  role: string;
  status: string;
}

const slotOf = (role: string, step: TimingStep | undefined): CardSlot => ({
  role,
  status: String(step?.status || 'pending'),
});

// Same slots and order the card draws, so the stage matches the card's yellow dot
const cardSlots = (workflow: ExportWorkflow): CardSlot[] => {
  const steps = stepsOf(workflow);
  if (!steps.some((step) => step.role === TEAM_ROLE)) {
    return steps
      .slice()
      .sort((a, b) => (stepNumberOf(a) ?? 0) - (stepNumberOf(b) ?? 0))
      .map((step) => slotOf(String(step.role ?? ''), step));
  }
  // Team, Tech and Legal always have a slot on the card, even when the step is missing
  return STANDARD_CARD_ROLES.filter((role, index) => index < 3 || findStep(workflow, role)).map((role) =>
    slotOf(role, findStep(workflow, role)),
  );
};

export function pendingStageOf(workflow: ExportWorkflow): PendingStage | null {
  if (!OPEN_STATUSES.has(String(workflow.status))) return null;
  const current = cardSlots(workflow).find((slot) => !PASSED_STEP_STATUSES.has(slot.status));
  return current ? STAGE_BY_ROLE[current.role] ?? null : null;
}

export function inPendingStage(workflow: ExportWorkflow, stage: PendingStage | ''): boolean {
  return !stage || pendingStageOf(workflow) === stage;
}

const stepCell = (timing: StepTiming | undefined, nowMs: number): string => {
  switch (timing?.kind) {
    case 'done':
      return formatDuration(timing.ms);
    case 'denied':
      return `Rejected after ${formatDuration(timing.ms)}`;
    case 'waiting':
      return `Waiting ${liveElapsedLabel(timing.sinceMs, nowMs)}`;
    case 'unknown':
      return formatDuration(null);
    default:
      return '';
  }
};

const totalCell = (total: TotalTiming, nowMs: number): string =>
  total.live
    ? `${liveElapsedLabel(total.startMs, nowMs)} (so far)`
    : formatDuration(elapsedMs(total.startMs, total.endMs));

// Year first so Excel reads the same date whatever the computer's region (dd/mm vs mm/dd)
const createdCell = (workflow: ExportWorkflow): string => {
  const date = createdDate(workflow);
  if (!date) return '';
  const day = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  return `${day} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
};

export function approvalExportRow(workflow: ExportWorkflow, nowMs: number): string[] {
  const timing = computeApprovalTiming(workflow, visibleStepNumbers(workflow));
  const roleCell = (role: string) => {
    const step = findStep(workflow, role);
    return step ? stepCell(timingForStep(timing, step), nowMs) : '';
  };
  const status = String(workflow.status ?? '');
  return [
    String(workflow.documentId ?? ''),
    String(workflow.clientName ?? ''),
    String(workflow.creatorName || workflow.creatorEmail || ''),
    createdCell(workflow),
    STATUS_LABELS[status] ?? status,
    roleCell(TEAM_ROLE),
    roleCell(TECHNICAL_ROLE),
    roleCell(LEGAL_ROLE),
    totalCell(timing.total, nowMs),
  ];
}

export function csvCell(value: string): string {
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function buildApprovalCsv(workflows: ExportWorkflow[], nowMs: number): string {
  const rows = [APPROVAL_CSV_HEADERS, ...workflows.filter(Boolean).map((w) => approvalExportRow(w, nowMs))];
  return UTF8_BOM + rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}

export function approvalCsvFileName(monthKey: string, stage: PendingStage | '' = ''): string {
  const month = monthKey || 'all-months';
  return stage ? `approvals-${month}-pending-${stage}.csv` : `approvals-${month}.csv`;
}
