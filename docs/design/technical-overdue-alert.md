# Feature Design: 24-Hour Technical Overdue Alert

**Status:** Approved by the user 2026-12-04 (one email, only deals that cross after go-live, weekdays only, recipient set on Admin Settings)
**Workflow:** GStack `new-feature` (background job, email, admin setting, one new database field).

## Summary

When a deal has waited at the Technical Team step for more than 24 weekday hours, one person gets one email that names the deal and links to the Approval page. Approval admins choose that person on Admin Settings.

## Rules

- **Clock start:** the decision time of the step just before Technical (the Team Lead approval on quote deals). Manual deals, which have no earlier step, start at `createdAt`. A missing or invalid time means no alert.
- **Weekdays only:** only Monday to Friday counts, in `TECH_OVERDUE_ALERT_TIMEZONE` (default `Asia/Kolkata`). Saturday and Sunday are skipped. Public holidays are not known and do count.
- **Waiting at Technical** means all of these: the workflow is `pending` or `in_progress`, the Technical step is still pending, and every earlier step is approved.
- **Never alerted:** overage deals (they skip Technical), deals that were already alerted, and deals whose 24 weekday hours ran out before go-live.
- **Go-live** is stored in `settings` `{ _id: 'technical_overdue_alert', liveSince }` by the first run that finds a recipient (`$setOnInsert`). A run that finds no recipient deletes it, so adding someone later never emails a backlog.

## Recipient (Admin Settings)

- Stored with the existing admin email list module: `settings` `{ _id: 'technical_overdue_alert_recipients', emails: [one], updatedAt, updatedBy }`, `maxSize: 1`, no env variable.
- Routes: `GET/POST /api/settings/technical-overdue-alert`, `DELETE /api/settings/technical-overdue-alert/:email`. Approval admins only, checked before any read or write; writes have their own rate limiter; changes are logged with the actor.
- UI: a "Technical 24-Hour Alert" card on Admin Settings, using the existing `AdminEmailListSettings` component. A second add is refused with "Only one email is allowed. Remove the current one first."
- The recipient is read at send time, so a change applies from the next hourly run.

## Data

- New optional field `approval_workflows.technicalOverdueAlertSentAt` (ISO string). It is claimed with a conditional `updateOne` before sending, so only one copy goes out even with two servers, and it is removed again if the send fails so a later run retries.
- The field is in `LOCKED_WORKFLOW_FIELDS`, so the generic update route cannot clear it to trigger repeat emails.
- No migration. Old records lack the field.

## Configuration

| Variable | Meaning |
|---|---|
| `NODE_ENV` (existing) | Must be `production`. The recipient is in the shared database, so a laptop (`development`) never runs the job. |
| `BASE_URL` (existing) | Must be a real http(s) site, not localhost; otherwise the job is off and logs once. It builds the Approval page link. |
| `TECH_OVERDUE_ALERT_TIMEZONE` | IANA zone for weekdays. Invalid means the job is off and logs an error once. |

## Limits (from code and security review)

- At most 20 alerts per run; the rest go the next hour.
- At most 3 send attempts per deal per server process; a restart resets the count.
- Deal text is HTML-escaped, kept on one line in the subject, and cut at 200 characters.
- An error on one deal is logged with its `workflowId` and the run continues with the next deal.

## Job

Hourly, next to the existing auto-reminder job, so an email arrives within an hour after the 24 weekday hours are reached. The logic lives in `technical-overdue-alert.cjs` with its database, recipient lookup, mailer and clock passed in, so it is tested without Mongo or SendGrid (`tests/unit/technicalOverdueAlert.test.ts`).
