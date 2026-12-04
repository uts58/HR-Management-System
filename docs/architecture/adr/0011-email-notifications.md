# ADR-0011: Email notifications for leave

- Status: Accepted
- Date: 2026-12-03

## Context

The app sends no email. HR admins don't watch the dashboard for new leave requests, and employees only learn about a decision when they next log in (roadmap Phase 0, B6; issue #31). Many self-hosted deployments have no mail server, so mail has to be optional, and a broken mail server must never break leave.

## Decision

### 1. Optional SMTP, validated at boot

SMTP is configured with env vars in `web/src/env.ts`. **`SMTP_HOST` unset (or empty) means mail is off**: no transport is created, no recipient query runs, and the app behaves exactly as before.

| Variable | Rule |
|---|---|
| `SMTP_HOST` | Hostname or IPv4 address. Unset = off. |
| `SMTP_PORT` | 1–65535, default `587`. |
| `SMTP_SECURE` | `true`/`false`. Implicit TLS. Unset = `true` on port 465, otherwise STARTTLS. |
| `SMTP_USER`, `SMTP_PASS` | Both or neither. With auth on a non-TLS port the transport requires STARTTLS, so credentials never go out in clear text. |
| `SMTP_FROM` | Required when `SMTP_HOST` is set. `hr@example.com` or `HR <hr@example.com>`. |

Links in emails use `BETTER_AUTH_URL`, which already has to be the public origin, so there is no new base-URL variable.

The transport is **`nodemailer`** (exact version pinned, ships its own types, no runtime dependencies), verified before adding: `npm view` repository `github.com/nodemailer/nodemailer`, sole maintainer its author, ~40M weekly downloads, npm provenance from the upstream release workflow. It is imported only in `web/src/server/notify/mailer.ts`.

### 2. When mail is sent, and to whom

| Event | Recipients |
|---|---|
| Leave request created (`applyForLeave`) | Every HR admin login except the requester |
| Leave approved or rejected (`decideLeaveRequest`) | The employee's own login, unless they decided it themselves (sole-admin case) |

Both fire from the leave service, so the UI server actions and the MCP tools `request_leave` and `decide_leave` (ADR-0010) send the same mail. A decision mail goes out only when the call actually moved the request out of `PENDING`; a `CONFLICT` sends nothing.

A login is skipped when its address is a placeholder (`emailIsPlaceholder`, or any `@users.invalid` address), it is disabled (`disabledAt`), or its employee is `TERMINATED`. There are no per-user preferences.

### 3. After commit, in the background, never failing the action

- The service calls `notifyLeaveSubmitted` / `notifyLeaveDecided` (`web/src/server/notify/leave.ts`) **after** `db.$transaction` resolves, so a rolled-back action never sends mail.
- The call returns at once. The recipient query and the sends run as a tracked background promise; the request does not wait on SMTP. The transport has 10 s connection and 20 s socket timeouts so a dead server can't leave sends hanging.
- Every failure (lookup, transport, rejected recipient) is caught and logged as one JSON line: event, leave request id, number failed, and the error's name and SMTP codes. **The error message is not logged**, because SMTP errors can echo recipient addresses. Credentials are never logged (nodemailer's logger is off).
- One email per recipient, so one bad address does not stop the others and admins don't see each other's addresses.
- `flushNotifications()` waits for queued sends; tests use it, and `setMailerForTesting()` swaps the transport so CI never sends real mail.

This is a single-process, best-effort queue. A send that is in flight when the process stops is lost. That is acceptable for notifications that duplicate what the app already shows.

### 4. Content

Plain text only, so the body needs no escaping. Subjects pass through `oneLine()` so a name can't inject a header. An email contains the employee's name, the leave type, the dates, the status and a link to the right page (`/leave/requests` for HR, `/leave/history` for the employee). **It never contains the leave reason**, which is personal data (ADR-0010 §7); the copy functions don't take it as input. All copy lives in `web/src/server/notify/copy.ts` so design can change it in one place.

## Consequences

- Deployments without SMTP see no change. With SMTP, HR and employees hear about leave without polling the app.
- Email content goes to the operator's mail provider; keeping the reason out limits what leaves the system.
- No retry or outbox: a send that fails is logged and dropped. If delivery guarantees are ever needed, replace the in-process queue with a database outbox; the call sites stay the same.
- Adding another notification means a copy function, a `notify…` function and a call after the service's transaction.
