'use strict';

// Kept out of server.cjs so the 24-hour rule is testable without Mongo, SendGrid or a real clock.

const TECHNICAL_ROLE = 'Technical Team';
const SENT_FIELD = 'technicalOverdueAlertSentAt';
const SETTINGS_ID = 'technical_overdue_alert';
const DEFAULT_TIMEZONE = 'Asia/Kolkata';
const OVERDUE_MS = 24 * 60 * 60 * 1000;
// Every modern time zone offset is a whole quarter hour, so a local day never changes inside one.
const QUARTER_HOUR_MS = 15 * 60 * 1000;
const OPEN_STATUSES = ['pending', 'in_progress'];
const EMAIL_PATTERN = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
// A burst of mass-created approvals must not flood the inbox; the rest wait for the next run.
const MAX_ALERTS_PER_RUN = 20;
// Deal fields are typed by requesters, so a long one cannot fill the email with arbitrary text.
const MAX_FIELD_LENGTH = 200;

const weekdayFormatters = new Map();

function weekdayFormatter(timeZone) {
  if (!weekdayFormatters.has(timeZone)) {
    weekdayFormatters.set(timeZone, new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }));
  }
  return weekdayFormatters.get(timeZone);
}

function isValidTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || timeZone.trim() === '') return false;
  try {
    weekdayFormatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

function isWeekdayAt(ms, timeZone) {
  const day = weekdayFormatter(timeZone).format(new Date(ms));
  return day !== 'Sat' && day !== 'Sun';
}

// The moment `durationMs` of Monday-to-Friday time has passed since `startMs`.
function addWeekdayTime(startMs, durationMs, timeZone) {
  let t = startMs;
  let remaining = durationMs;
  while (remaining > 0) {
    const chunk = Math.min(remaining, (Math.floor(t / QUARTER_HOUR_MS) + 1) * QUARTER_HOUR_MS - t);
    if (isWeekdayAt(t, timeZone)) remaining -= chunk;
    t += chunk;
  }
  return t;
}

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]', '0.0.0.0'];

// The email links here, so a server without a real site address must not send.
function approvalPageUrlFrom(baseUrl) {
  try {
    const url = new URL(String(baseUrl ?? '').trim());
    if (!['http:', 'https:'].includes(url.protocol) || LOCAL_HOSTS.includes(url.hostname)) return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}/approval`;
  } catch {
    return null;
  }
}

// The recipient lives in the shared database, so only a production server may act on it.
function readConfig(env) {
  if (String(env?.NODE_ENV ?? '').trim() !== 'production') return { enabled: false, reason: 'NOT_PRODUCTION' };
  const timeZone = String(env?.TECH_OVERDUE_ALERT_TIMEZONE ?? '').trim() || DEFAULT_TIMEZONE;
  if (!isValidTimeZone(timeZone)) return { enabled: false, reason: 'INVALID_TIMEZONE' };
  const approvalPageUrl = approvalPageUrlFrom(env?.BASE_URL);
  if (!approvalPageUrl) return { enabled: false, reason: 'NO_SITE_BASE_URL' };
  return { enabled: true, timeZone, approvalPageUrl };
}

function normalizeRecipient(value) {
  const email = typeof value === 'string' ? value.trim() : '';
  return EMAIL_PATTERN.test(email) ? email : null;
}

function parseTime(value) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

const stepNumber = (step) => {
  const n = Number(step && step.step);
  return Number.isFinite(n) ? n : null;
};

// When the deal started waiting at Technical, or null when it is not waiting there or the time is unknown.
function technicalWaitStart(workflow) {
  if (!workflow || !OPEN_STATUSES.includes(workflow.status) || workflow.isOverage === true) return null;
  const steps = Array.isArray(workflow.workflowSteps) ? workflow.workflowSteps.filter(Boolean) : [];
  const technical = steps.filter((s) => s.role === TECHNICAL_ROLE);
  if (technical.length !== 1 || !OPEN_STATUSES.includes(technical[0].status)) return null;
  const techNumber = stepNumber(technical[0]);
  if (techNumber === null || steps.some((s) => stepNumber(s) === null)) return null;

  const earlier = steps.filter((s) => stepNumber(s) < techNumber);
  if (earlier.length === 0) return parseTime(workflow.createdAt);
  if (earlier.some((s) => s.status !== 'approved')) return null;
  const times = earlier.map((s) => parseTime(s.timestamp));
  if (times.some((ms) => ms === null)) return null;
  return Math.max(...times);
}

function findDueAlerts(workflows, { now, liveSinceMs, timeZone }) {
  const due = [];
  for (const workflow of Array.isArray(workflows) ? workflows : []) {
    // Without an id the claim filter could match a different legacy record.
    const hasId = workflow && typeof workflow.id === 'string' && workflow.id !== '';
    if (!hasId || workflow[SENT_FIELD]) continue;
    const waitingSinceMs = technicalWaitStart(workflow);
    if (waitingSinceMs === null || waitingSinceMs > now) continue;
    const dueAtMs = addWeekdayTime(waitingSinceMs, OVERDUE_MS, timeZone);
    if (dueAtMs <= now && dueAtMs >= liveSinceMs) due.push({ workflow, waitingSinceMs, dueAtMs });
  }
  return due;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatLocalTime(ms, timeZone) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  }).format(new Date(ms));
}

function oneLine(value) {
  const text = String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
  return text.length > MAX_FIELD_LENGTH ? `${text.slice(0, MAX_FIELD_LENGTH)}…` : text;
}

function buildAlertEmail(workflow, { waitingSinceMs, timeZone, approvalPageUrl }) {
  const dealName = oneLine(workflow.documentId) || oneLine(workflow.id);
  const client = oneLine(workflow.clientName || workflow.companyName) || '—';
  const requester = oneLine(workflow.creatorName || workflow.creatorEmail) || '—';
  const since = `${formatLocalTime(waitingSinceMs, timeZone)} (${timeZone})`;
  const subject = oneLine(`Waiting at Technical Team for over 24 hours — ${dealName} (${client})`);
  const row = (label, value) =>
    `<p style="margin:6px 0"><strong>${label}:</strong> ${escapeHtml(value)}</p>`;
  const button = 'background:#0ea5e9;color:white;padding:12px 26px;text-decoration:none;'
    + 'border-radius:8px;font-weight:bold';
  const html = `<!DOCTYPE html><html><body style="font-family:Arial,sans-serif;line-height:1.6;color:#333">
    <div style="max-width:600px;margin:0 auto;padding:20px">
      <div style="background:#fef3c7;border-left:4px solid #f59e0b;padding:14px 18px;color:#92400e">
        <strong>This deal has waited at the Technical Team for more than 24 hours.</strong>
        Only weekdays (Monday to Friday) are counted.
      </div>
      <div style="background:#F3F4F6;padding:20px;border-radius:8px;margin:20px 0">
        ${row('Deal', dealName)}
        ${row('Client', client)}
        ${row('Requested by', requester)}
        ${row('Waiting at Technical since', since)}
      </div>
      <div style="text-align:center;margin:24px 0">
        <a href="${escapeHtml(approvalPageUrl)}" style="${button}">Open the Approval page</a>
      </div>
      <p style="font-size:12px;color:#6B7280">You get this email once per deal.</p>
    </div>
  </body></html>`;
  return { subject, html };
}

const ALERT_PROJECTION = {
  _id: 0, id: 1, documentId: 1, clientName: 1, companyName: 1, creatorName: 1, creatorEmail: 1,
  status: 1, createdAt: 1, isOverage: 1, workflowSteps: 1, [SENT_FIELD]: 1,
};

const LOG_SOURCE = 'technical-overdue-alert';
// A send that keeps failing (suppressed address, missing key) must not retry and log every hour forever.
const MAX_SEND_ATTEMPTS = 3;

async function loadLiveSinceMs(db, now) {
  const settings = db.collection('settings');
  const liveSince = new Date(now).toISOString();
  await settings.updateOne({ _id: SETTINGS_ID }, { $setOnInsert: { liveSince } }, { upsert: true });
  const marker = await settings.findOne({ _id: SETTINGS_ID });
  return parseTime(marker && marker.liveSince);
}

async function trySend(sendEmail, to, subject, html) {
  try {
    const result = await sendEmail(to, subject, html);
    return Boolean(result && result.success);
  } catch {
    return false;
  }
}

// Claim first so two servers never both send; release the claim on failure so a later run retries.
async function sendOneAlert({ db, sendEmail, config, nowMs }, item) {
  const workflows = db.collection('approval_workflows');
  const id = item.workflow.id;
  const claimedAt = new Date(nowMs).toISOString();
  const claim = await workflows.updateOne(
    { id, [SENT_FIELD]: { $exists: false } },
    { $set: { [SENT_FIELD]: claimedAt } },
  );
  if (!claim || claim.modifiedCount !== 1) return 'skipped';

  const { subject, html } = buildAlertEmail(item.workflow, {
    waitingSinceMs: item.waitingSinceMs, timeZone: config.timeZone, approvalPageUrl: config.approvalPageUrl,
  });
  if (await trySend(sendEmail, config.recipient, subject, html)) return 'sent';
  await workflows.updateOne({ id, [SENT_FIELD]: claimedAt }, { $unset: { [SENT_FIELD]: '' } });
  return 'failed';
}

async function findDueDeals(db, config, nowMs, failures) {
  const liveSinceMs = await loadLiveSinceMs(db, nowMs);
  if (liveSinceMs === null) return [];
  const candidates = await db.collection('approval_workflows')
    .find({ status: { $in: OPEN_STATUSES }, 'workflowSteps.role': TECHNICAL_ROLE, [SENT_FIELD]: { $exists: false } })
    .project(ALERT_PROJECTION)
    .toArray();
  return findDueAlerts(candidates, { now: nowMs, liveSinceMs, timeZone: config.timeZone })
    .filter((item) => (failures.get(item.workflow.id) || 0) < MAX_SEND_ATTEMPTS);
}

function recordOutcome({ logger, failures }, item, outcome) {
  const workflowId = item.workflow.id;
  if (outcome === 'sent') {
    failures.delete(workflowId);
    logger.info('Technical overdue alert sent', {
      source: LOG_SOURCE, workflowId, waitingSince: new Date(item.waitingSinceMs).toISOString(),
    });
  } else if (outcome === 'failed') {
    const attempt = (failures.get(workflowId) || 0) + 1;
    failures.set(workflowId, attempt);
    logger.warn('Technical overdue alert not sent', {
      source: LOG_SOURCE, workflowId, attempt, givingUp: attempt >= MAX_SEND_ATTEMPTS,
    });
  }
}

async function alertDueDeals({ db, sendEmail, logger, config, nowMs, failures }) {
  const due = await findDueDeals(db, config, nowMs, failures);
  if (due.length > MAX_ALERTS_PER_RUN) {
    logger.warn('Technical overdue alerts over the per-run limit; the rest go next run', {
      source: LOG_SOURCE, due: due.length, limit: MAX_ALERTS_PER_RUN,
    });
  }
  let sent = 0;
  for (const item of due.slice(0, MAX_ALERTS_PER_RUN)) {
    try {
      const outcome = await sendOneAlert({ db, sendEmail, config, nowMs }, item);
      recordOutcome({ logger, failures }, item, outcome);
      if (outcome === 'sent') sent += 1;
    } catch (error) {
      logger.error('Technical overdue alert failed for one deal', {
        source: LOG_SOURCE, workflowId: item.workflow.id, error: error.message,
      });
    }
  }
  return sent;
}

function createTechnicalOverdueAlertJob({ getDb, getRecipient, sendEmail, logger, env, now = () => Date.now() }) {
  let lastConfigProblem = null;
  // Per process, so a restart (e.g. after fixing the mail key) gives failed deals their tries back.
  const failures = new Map();
  return async function runTechnicalOverdueAlertJob() {
    const db = getDb();
    if (!db) return { sent: 0 };
    const config = readConfig(env);
    if (!config.enabled) {
      // NOT_PRODUCTION is the normal state on a laptop; a bad value is logged once, not every hour.
      if (config.reason !== 'NOT_PRODUCTION' && lastConfigProblem !== config.reason) {
        logger.error('Technical overdue alert is off: invalid setting', { source: LOG_SOURCE, reason: config.reason });
      }
      lastConfigProblem = config.reason;
      return { sent: 0 };
    }
    lastConfigProblem = null;
    try {
      const recipient = normalizeRecipient(await getRecipient(db));
      if (!recipient) {
        // With nobody to tell, go-live restarts when an admin adds someone, so no backlog is emailed.
        await db.collection('settings').deleteOne({ _id: SETTINGS_ID });
        return { sent: 0 };
      }
      const runConfig = { ...config, recipient };
      return { sent: await alertDueDeals({ db, sendEmail, logger, config: runConfig, nowMs: now(), failures }) };
    } catch (error) {
      logger.error('Technical overdue alert job failed', { source: LOG_SOURCE, error: error.message });
      return { sent: 0 };
    }
  };
}

module.exports = {
  TECHNICAL_ROLE,
  SENT_FIELD,
  SETTINGS_ID,
  DEFAULT_TIMEZONE,
  OVERDUE_MS,
  MAX_ALERTS_PER_RUN,
  MAX_FIELD_LENGTH,
  MAX_SEND_ATTEMPTS,
  isValidTimeZone,
  isWeekdayAt,
  addWeekdayTime,
  readConfig,
  technicalWaitStart,
  findDueAlerts,
  buildAlertEmail,
  createTechnicalOverdueAlertJob,
};
