import { describe, it, expect, vi } from 'vitest';
// @ts-expect-error - CommonJS helper shared with server.cjs, no type declarations
import overdue from '../../technical-overdue-alert.cjs';
// @ts-expect-error - CommonJS helper shared with server.cjs, no type declarations
import stepGuard from '../../approval-step-guard.cjs';

const IST = 'Asia/Kolkata';
const HOUR = 60 * 60 * 1000;
const at = (iso: string) => Date.parse(iso);

type Step = { step?: number; role: string; status: string; timestamp?: string };
type Workflow = Record<string, unknown> & {
  id: string;
  workflowSteps: Step[];
  documentId?: string;
  technicalOverdueAlertSentAt?: string;
};
type Doc = Record<string, unknown>;
type Update = { $set?: Doc; $unset?: Doc; $setOnInsert?: Doc };
type SendEmail = (to: string, subject: string, html: string) => Promise<{ success: boolean }>;

function quoteWorkflow(teamApprovedAt: string | undefined, extra: Partial<Workflow> = {}): Workflow {
  return {
    id: 'wf-1',
    documentId: 'Acme_Agreement',
    clientName: 'Acme',
    creatorName: 'Requester One',
    status: 'in_progress',
    createdAt: '2026-11-29T09:00:00+05:30',
    workflowSteps: [
      { step: 1, role: 'Team Approval', status: 'approved', timestamp: teamApprovedAt },
      { step: 2, role: 'Technical Team', status: 'pending' },
      { step: 3, role: 'Legal Team', status: 'pending' },
    ],
    ...extra,
  };
}

function manualWorkflow(createdAt: string): Workflow {
  return {
    id: 'wf-manual',
    documentId: 'Manual_Doc',
    clientName: 'Beta',
    status: 'pending',
    createdAt,
    totalSteps: 2,
    workflowSteps: [
      { step: 1, role: 'Technical Team', status: 'pending' },
      { step: 2, role: 'Legal Team', status: 'pending' },
    ],
  };
}

describe('addWeekdayTime (24 weekday hours)', () => {
  const plus24 = (iso: string, tz = IST) => overdue.addWeekdayTime(at(iso), 24 * HOUR, tz);

  it('Monday 10:00 becomes Tuesday 10:00', () => {
    expect(plus24('2026-11-30T10:00:00+05:30')).toBe(at('2026-12-01T10:00:00+05:30'));
  });

  it('skips the weekend: Friday 10:00 becomes Monday 10:00', () => {
    expect(plus24('2026-12-04T10:00:00+05:30')).toBe(at('2026-12-07T10:00:00+05:30'));
  });

  it('a start on Saturday counts from Monday 00:00', () => {
    expect(plus24('2026-12-05T15:00:00+05:30')).toBe(at('2026-12-08T00:00:00+05:30'));
  });

  it('keeps the minutes left on Friday night', () => {
    expect(plus24('2026-12-04T23:30:00+05:30')).toBe(at('2026-12-07T23:30:00+05:30'));
  });

  it('counts real hours across a daylight-saving change', () => {
    // New York moves to EDT on Sunday 14 March 2027; Friday 22:00 EST leaves 2h, then 22h on Monday.
    expect(plus24('2027-03-12T22:00:00-05:00', 'America/New_York')).toBe(at('2027-03-15T22:00:00-04:00'));
  });

  it('decides the weekend in the configured time zone', () => {
    // Friday 20:00 UTC is already Saturday in India but still Friday in New York.
    expect(plus24('2026-12-04T20:00:00Z', IST)).toBe(at('2026-12-07T18:30:00Z'));
    expect(plus24('2026-12-04T20:00:00Z', 'America/New_York')).toBe(at('2026-12-07T20:00:00Z'));
  });
});

describe('technicalWaitStart', () => {
  it('starts at the Team Lead approval on a quote deal', () => {
    expect(overdue.technicalWaitStart(quoteWorkflow('2026-11-30T10:00:00+05:30'))).toBe(at('2026-11-30T10:00:00+05:30'));
  });

  it('starts at creation on a manual deal (Technical is step 1)', () => {
    expect(overdue.technicalWaitStart(manualWorkflow('2026-11-30T08:00:00+05:30'))).toBe(at('2026-11-30T08:00:00+05:30'));
  });

  it('uses the latest earlier decision when there are several earlier steps', () => {
    const wf = quoteWorkflow('2026-11-30T10:00:00+05:30');
    wf.workflowSteps = [
      { step: 1, role: 'Team Approval', status: 'approved', timestamp: '2026-11-30T10:00:00+05:30' },
      { step: 2, role: 'MM Approval', status: 'approved', timestamp: '2026-11-30T12:00:00+05:30' },
      { step: 3, role: 'Technical Team', status: 'pending' },
    ];
    expect(overdue.technicalWaitStart(wf)).toBe(at('2026-11-30T12:00:00+05:30'));
  });

  it('is null while the Team Lead has not approved', () => {
    const wf = quoteWorkflow(undefined);
    wf.workflowSteps[0].status = 'pending';
    expect(overdue.technicalWaitStart(wf)).toBeNull();
  });

  it('is null once Technical has decided', () => {
    const wf = quoteWorkflow('2026-11-30T10:00:00+05:30');
    wf.workflowSteps[1].status = 'approved';
    expect(overdue.technicalWaitStart(wf)).toBeNull();
  });

  it('is null for overage deals, closed deals and unknown times', () => {
    expect(overdue.technicalWaitStart(quoteWorkflow('2026-11-30T10:00:00+05:30', { isOverage: true }))).toBeNull();
    expect(overdue.technicalWaitStart(quoteWorkflow('2026-11-30T10:00:00+05:30', { status: 'denied' }))).toBeNull();
    expect(overdue.technicalWaitStart(quoteWorkflow(undefined))).toBeNull();
    expect(overdue.technicalWaitStart(quoteWorkflow('not a date'))).toBeNull();
  });

  it('is null when step numbers are missing or Technical appears twice', () => {
    const noNumber = quoteWorkflow('2026-11-30T10:00:00+05:30');
    noNumber.workflowSteps[0].step = undefined;
    expect(overdue.technicalWaitStart(noNumber)).toBeNull();
    const twice = quoteWorkflow('2026-11-30T10:00:00+05:30');
    twice.workflowSteps.push({ step: 4, role: 'Technical Team', status: 'pending' });
    expect(overdue.technicalWaitStart(twice)).toBeNull();
  });
});

describe('findDueAlerts', () => {
  const opts = (nowIso: string, liveSinceIso = '2026-11-01T00:00:00Z') => ({
    now: at(nowIso), liveSinceMs: at(liveSinceIso), timeZone: IST,
  });
  const approvedMonday = quoteWorkflow('2026-11-30T10:00:00+05:30');

  it('is not due at 23h59 and is due at 24h', () => {
    expect(overdue.findDueAlerts([approvedMonday], opts('2026-12-01T09:59:00+05:30'))).toHaveLength(0);
    const due = overdue.findDueAlerts([approvedMonday], opts('2026-12-01T10:00:00+05:30'));
    expect(due).toHaveLength(1);
    expect(due[0].waitingSinceMs).toBe(at('2026-11-30T10:00:00+05:30'));
  });

  it('waits over the weekend', () => {
    const friday = quoteWorkflow('2026-12-04T10:00:00+05:30');
    expect(overdue.findDueAlerts([friday], opts('2026-12-06T23:00:00+05:30'))).toHaveLength(0);
    expect(overdue.findDueAlerts([friday], opts('2026-12-07T10:00:00+05:30'))).toHaveLength(1);
  });

  it('skips records without a string id', () => {
    const noId = { ...approvedMonday, id: undefined } as unknown as Workflow;
    expect(overdue.findDueAlerts([noId], opts('2026-12-03T10:00:00+05:30'))).toHaveLength(0);
  });

  it('skips deals already alerted', () => {
    const sent = { ...approvedMonday, technicalOverdueAlertSentAt: '2026-12-01T10:05:00Z' };
    expect(overdue.findDueAlerts([sent], opts('2026-12-03T10:00:00+05:30'))).toHaveLength(0);
  });

  it('skips deals that crossed 24 hours before go-live', () => {
    const now = '2026-12-03T10:00:00+05:30';
    expect(overdue.findDueAlerts([approvedMonday], opts(now, '2026-12-01T10:00:01+05:30'))).toHaveLength(0);
    expect(overdue.findDueAlerts([approvedMonday], opts(now, '2026-12-01T10:00:00+05:30'))).toHaveLength(1);
  });
});

describe('readConfig', () => {
  const prod = { NODE_ENV: 'production', BASE_URL: 'https://cpq.example.com' };

  it('is off unless the server runs in production (a laptop uses development)', () => {
    expect(overdue.readConfig({ ...prod, NODE_ENV: 'development' })).toEqual({ enabled: false, reason: 'NOT_PRODUCTION' });
    expect(overdue.readConfig({ BASE_URL: 'https://cpq.example.com' })).toEqual({ enabled: false, reason: 'NOT_PRODUCTION' });
  });

  it('defaults the time zone to India and builds the Approval page link', () => {
    expect(overdue.readConfig(prod)).toEqual({
      enabled: true, timeZone: IST, approvalPageUrl: 'https://cpq.example.com/approval',
    });
  });

  it('turns off on an unknown time zone', () => {
    expect(overdue.readConfig({ ...prod, TECH_OVERDUE_ALERT_TIMEZONE: 'Mars/Base' }).reason).toBe('INVALID_TIMEZONE');
  });

  it('stays off without a real site address', () => {
    for (const BASE_URL of [undefined, '', 'http://localhost:5173', 'http://127.0.0.1:3001', 'javascript:alert(1)', 'nonsense']) {
      expect(overdue.readConfig({ ...prod, BASE_URL }).reason).toBe('NO_SITE_BASE_URL');
    }
    expect(overdue.readConfig({ ...prod, BASE_URL: 'http://159.89.175.168:3001/' }).approvalPageUrl)
      .toBe('http://159.89.175.168:3001/approval');
  });
});

describe('buildAlertEmail', () => {
  it('escapes deal text, keeps the subject on one line and links to the Approval page', () => {
    const wf = quoteWorkflow('2026-11-30T10:00:00+05:30', { clientName: '<b>Evil</b>\r\nBcc: x@example.com' });
    const { subject, html } = overdue.buildAlertEmail(wf, {
      waitingSinceMs: at('2026-11-30T10:00:00+05:30'), timeZone: IST, approvalPageUrl: 'https://cpq.example.com/approval',
    });
    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject).toContain('Waiting at Technical Team for over 24 hours');
    expect(html).not.toContain('<b>Evil</b>');
    expect(html).toContain('&lt;b&gt;Evil&lt;/b&gt;');
    expect(html).toContain('href="https://cpq.example.com/approval"');
    expect(html).toContain('Mon, 30 Nov 2026');
    expect(html).toContain('(Asia/Kolkata)');
  });

  it('cuts very long deal text', () => {
    const wf = quoteWorkflow('2026-11-30T10:00:00+05:30', { clientName: 'x'.repeat(5000) });
    const { subject, html } = overdue.buildAlertEmail(wf, {
      waitingSinceMs: at('2026-11-30T10:00:00+05:30'), timeZone: IST, approvalPageUrl: 'https://cpq.example.com/approval',
    });
    expect(subject).not.toContain('x'.repeat(overdue.MAX_FIELD_LENGTH + 1));
    expect(html).not.toContain('x'.repeat(overdue.MAX_FIELD_LENGTH + 1));
    expect(html).toContain(`${'x'.repeat(overdue.MAX_FIELD_LENGTH)}…`);
  });
});

describe('approval-step-guard locks the alert field', () => {
  it('the generic update cannot clear or set technicalOverdueAlertSentAt', () => {
    const { updates, stripped } = stepGuard.stripLockedWorkflowFields({ technicalOverdueAlertSentAt: null, clientName: 'x' });
    expect(updates).toEqual({ clientName: 'x' });
    expect(stripped).toEqual(['technicalOverdueAlertSentAt']);
  });
});

function makeFakeDb(workflows: Workflow[]) {
  const settings = new Map<string, Doc>();
  const matches = (doc: Workflow, filter: Doc) => Object.entries(filter).every(([key, value]) => {
    if (key === 'workflowSteps.role') return (doc.workflowSteps || []).some((s: Step) => s.role === value);
    if (value && typeof value === 'object' && '$exists' in value) {
      return (doc[key] !== undefined) === (value as { $exists: boolean }).$exists;
    }
    if (value && typeof value === 'object' && '$in' in value) return (value as { $in: unknown[] }).$in.includes(doc[key]);
    return doc[key] === value;
  });
  const workflowCollection = {
    find: (filter: Doc) => ({
      project: () => ({ toArray: async () => workflows.filter((w) => matches(w, filter)).map((w) => structuredClone(w)) }),
    }),
    updateOne: async (filter: Doc, update: Update) => {
      const doc = workflows.find((w) => matches(w, filter));
      if (!doc) return { modifiedCount: 0 };
      if (update.$set) Object.assign(doc, update.$set);
      if (update.$unset) Object.keys(update.$unset).forEach((k) => delete doc[k]);
      return { modifiedCount: 1 };
    },
  };
  const settingsCollection = {
    updateOne: async (filter: { _id: string }, update: Update) => {
      if (!settings.has(filter._id)) settings.set(filter._id, { _id: filter._id, ...update.$setOnInsert });
      return {};
    },
    findOne: async (filter: { _id: string }) => settings.get(filter._id) || null,
    deleteOne: async (filter: { _id: string }) => ({ deletedCount: settings.delete(filter._id) ? 1 : 0 }),
  };
  const collection = (name: string) => (name === 'settings' ? settingsCollection : workflowCollection);
  return { collection, settings, workflowCollection };
}

type JobOptions = { env?: Record<string, string>; send?: SendEmail; recipient?: string | null };

function makeJob(workflows: Workflow[], { env = {}, send, recipient = 'lead@example.com' }: JobOptions = {}) {
  const db = makeFakeDb(workflows);
  const clock = { now: at('2026-11-30T09:00:00+05:30') };
  // Stands in for the Admin Settings list; tests change it between runs.
  const admin = { recipient };
  const getRecipient = vi.fn(async () => admin.recipient);
  const sendEmail = send || vi.fn(async () => ({ success: true }));
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const run = overdue.createTechnicalOverdueAlertJob({
    getDb: () => db,
    getRecipient,
    sendEmail,
    logger,
    env: { NODE_ENV: 'production', BASE_URL: 'https://cpq.example.com/', ...env },
    now: () => clock.now,
  });
  return { run, db, clock, admin, getRecipient, sendEmail, logger };
}

describe('createTechnicalOverdueAlertJob (fake database and mailer)', () => {
  it('on a laptop (not production) it never reads the database or the recipient', async () => {
    const workflows = [quoteWorkflow('2026-11-30T10:00:00+05:30')];
    const { run, db, clock, getRecipient, sendEmail } = makeJob(workflows, { env: { NODE_ENV: 'development' } });
    clock.now = at('2026-12-02T10:00:00+05:30');
    expect(await run()).toEqual({ sent: 0 });
    expect(getRecipient).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
    expect(db.settings.size).toBe(0);
  });

  it('sends nothing and records no go-live while Admin Settings has no recipient', async () => {
    const workflows = [quoteWorkflow('2026-11-20T10:00:00+05:30')];
    const { run, db, sendEmail } = makeJob(workflows, { recipient: null });
    expect(await run()).toEqual({ sent: 0 });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(db.settings.size).toBe(0);
  });

  it('removing the recipient resets go-live, so adding one back does not email the backlog', async () => {
    const workflows = [quoteWorkflow('2026-11-30T10:00:00+05:30')];
    const { run, db, clock, admin, sendEmail } = makeJob(workflows);
    await run();
    admin.recipient = null;
    clock.now = at('2026-11-30T12:00:00+05:30');
    await run();
    expect(db.settings.has(overdue.SETTINGS_ID)).toBe(false);

    // The deal went over 24 hours (Tue 10:00) while nobody was set.
    admin.recipient = 'new.lead@example.com';
    clock.now = at('2026-12-02T09:00:00+05:30');
    expect(await run()).toEqual({ sent: 0 });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('sends to whoever Admin Settings holds at the time of sending', async () => {
    const workflows = [quoteWorkflow('2026-11-30T10:00:00+05:30')];
    const { run, clock, admin, sendEmail } = makeJob(workflows);
    await run();
    admin.recipient = 'other.lead@example.com';
    clock.now = at('2026-12-01T10:30:00+05:30');
    expect(await run()).toEqual({ sent: 1 });
    expect(sendEmail.mock.calls[0][0]).toBe('other.lead@example.com');
  });

  it('ignores a stored recipient that is not a valid single email', async () => {
    const workflows = [quoteWorkflow('2026-11-30T10:00:00+05:30')];
    const { run, clock, sendEmail } = makeJob(workflows, { recipient: 'a@example.com, b@example.com' });
    await run();
    clock.now = at('2026-12-01T10:30:00+05:30');
    expect(await run()).toEqual({ sent: 0 });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('records go-live once and never alerts a deal that was already late before it', async () => {
    const workflows = [quoteWorkflow('2026-11-20T10:00:00+05:30')];
    const { run, db, clock, sendEmail } = makeJob(workflows);
    await run();
    const liveSince = db.settings.get(overdue.SETTINGS_ID).liveSince;
    clock.now = at('2026-12-10T09:00:00+05:30');
    await run();
    expect(db.settings.get(overdue.SETTINGS_ID).liveSince).toBe(liveSince);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('sends one email to the one recipient when a deal crosses 24 weekday hours, and never again', async () => {
    const workflows = [quoteWorkflow('2026-11-30T10:00:00+05:30')];
    const { run, clock, sendEmail } = makeJob(workflows);
    await run();
    clock.now = at('2026-12-01T09:30:00+05:30');
    expect(await run()).toEqual({ sent: 0 });
    clock.now = at('2026-12-01T10:30:00+05:30');
    expect(await run()).toEqual({ sent: 1 });
    clock.now = at('2026-12-01T11:30:00+05:30');
    expect(await run()).toEqual({ sent: 0 });

    expect(sendEmail).toHaveBeenCalledTimes(1);
    const [to, subject, html] = sendEmail.mock.calls[0];
    expect(to).toBe('lead@example.com');
    expect(subject).toContain('Acme_Agreement');
    expect(html).toContain('href="https://cpq.example.com/approval"');
    expect(workflows[0].technicalOverdueAlertSentAt).toBe(new Date(at('2026-12-01T10:30:00+05:30')).toISOString());
  });

  it('two servers running at the same moment send only one email', async () => {
    const workflows = [quoteWorkflow('2026-11-30T10:00:00+05:30')];
    const { run, clock, sendEmail } = makeJob(workflows);
    await run();
    clock.now = at('2026-12-01T10:30:00+05:30');
    await Promise.all([run(), run()]);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it('retries on the next run when sending fails or throws', async () => {
    const workflows = [quoteWorkflow('2026-11-30T10:00:00+05:30')];
    const send = vi.fn()
      .mockResolvedValueOnce({ success: false })
      .mockRejectedValueOnce(new Error('SendGrid down'))
      .mockResolvedValue({ success: true });
    const { run, clock, logger } = makeJob(workflows, { send });
    await run();
    clock.now = at('2026-12-01T10:30:00+05:30');
    expect(await run()).toEqual({ sent: 0 });
    expect(workflows[0].technicalOverdueAlertSentAt).toBeUndefined();
    expect(await run()).toEqual({ sent: 0 });
    expect(await run()).toEqual({ sent: 1 });
    expect(send).toHaveBeenCalledTimes(3);
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  it('sends at most the per-run limit and leaves the rest for the next run', async () => {
    const limit = overdue.MAX_ALERTS_PER_RUN;
    const workflows = Array.from({ length: limit + 5 }, (_, i) => quoteWorkflow('2026-11-30T10:00:00+05:30', { id: `wf-${i}` }));
    const { run, clock, sendEmail, logger } = makeJob(workflows);
    await run();
    clock.now = at('2026-12-01T10:30:00+05:30');
    expect(await run()).toEqual({ sent: limit });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    clock.now = at('2026-12-01T11:30:00+05:30');
    expect(await run()).toEqual({ sent: 5 });
    expect(sendEmail).toHaveBeenCalledTimes(limit + 5);
  });

  it('gives up on a deal after 3 failed sends instead of retrying every hour', async () => {
    const workflows = [quoteWorkflow('2026-11-30T10:00:00+05:30')];
    const send = vi.fn(async () => ({ success: false }));
    const { run, clock, logger } = makeJob(workflows, { send });
    await run();
    for (let hour = 0; hour < 6; hour += 1) {
      clock.now = at('2026-12-01T10:30:00+05:30') + hour * HOUR;
      await run();
    }
    expect(send).toHaveBeenCalledTimes(overdue.MAX_SEND_ATTEMPTS);
    expect(logger.warn).toHaveBeenLastCalledWith('Technical overdue alert not sent', expect.objectContaining({
      workflowId: 'wf-1', attempt: overdue.MAX_SEND_ATTEMPTS, givingUp: true,
    }));
    expect(workflows[0].technicalOverdueAlertSentAt).toBeUndefined();
  });

  it('a database error on one deal is logged with its id and the next deal still gets its email', async () => {
    const workflows = [
      quoteWorkflow('2026-11-30T10:00:00+05:30', { id: 'wf-broken' }),
      quoteWorkflow('2026-11-30T10:00:00+05:30', { id: 'wf-ok' }),
    ];
    // The send for wf-broken fails, and then releasing its claim fails too.
    const send = vi.fn(async (_to: string, subject: string) => ({ success: !subject.includes('wf-broken') }));
    workflows[0].documentId = 'wf-broken';
    const { run, db, clock, logger } = makeJob(workflows, { send });
    await run();
    const collection = db.workflowCollection;
    const realUpdate = collection.updateOne;
    collection.updateOne = async (filter: Doc, update: Update) => {
      if (update.$unset) throw new Error('Atlas timeout');
      return realUpdate(filter, update);
    };
    clock.now = at('2026-12-01T10:30:00+05:30');
    expect(await run()).toEqual({ sent: 1 });
    expect(logger.error).toHaveBeenCalledWith('Technical overdue alert failed for one deal', expect.objectContaining({
      workflowId: 'wf-broken', error: 'Atlas timeout',
    }));
    expect(workflows[1].technicalOverdueAlertSentAt).toBeDefined();
  });

  it('logs a bad time zone once, not every hour, and sends nothing', async () => {
    const { run, sendEmail, logger } = makeJob([quoteWorkflow('2026-11-30T10:00:00+05:30')], {
      env: { TECH_OVERDUE_ALERT_TIMEZONE: 'Mars/Base' },
    });
    await run();
    await run();
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
