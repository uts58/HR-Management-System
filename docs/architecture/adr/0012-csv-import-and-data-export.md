# ADR-0012: CSV import of employees and full data export

- Status: Accepted
- Date: 2026-12-04

## Context

A fresh install has one admin and no data, and there is no way to get data out (roadmap Phase 0, B2; issue #32). The design spec is `docs/design/csv-import.md`. The owner settled its open questions on 2026-12-04: no login accounts on import, email optional, a short list of required fields, all-or-nothing by default with an opt-in "skip bad rows", no leave import, export of employees, org and leave as CSV and JSON with every import and export audited, and caps of 5 MB and 5,000 rows.

## Decision

### 1. Scope

- **Import:** employees from one CSV, with their departments and positions (created on the fly or treated as errors, HR's choice). No leave, appraisal or notice import. **No login accounts are created**; logins come later through the existing per-person flow.
- **Export:** employees, departments, positions and leave requests, as CSV (one file per entity, or a ZIP of all four) and as JSON. No appraisals or notices.
- **HR_ADMIN only**, enforced in the route handler (`requireRole(HR_ADMIN, { onFail: "throw" })`) and again in the service (`assertRole`).

Code: `web/src/server/data/` (service, import, export, CSV, ZIP, HTTP), contracts in `web/src/contracts/data.ts`, validation in `web/src/lib/validation/data.ts`.

### 2. One transaction, re-planned under a lock

The import runs in three calls: **analyze** (headers, samples, suggested mapping), **dry run** (the full report, writes nothing) and **commit**.

- Commit is **one `db.$transaction`**. It takes a Postgres advisory lock (`pg_advisory_xact_lock`, one key for all imports, so two admins never import at once), locks the employee rows the file could match (`FOR UPDATE`), and **re-runs the whole plan** inside the transaction.
- The dry-run report carries a **fingerprint**: SHA-256 of the file bytes, the options, every row's outcome, problems and warnings, the matched employees' `updated_at`, and the org names to create. Commit takes `expectedFingerprint`. If the re-run plan has a different fingerprint, commit writes nothing and answers `{ status: "stale", report }` with the fresh report. This replaces the spec's 30-minute dry-run token: there is no server-side state to store or expire.
- With errors left and `skipInvalidRows` off, commit is `CONFLICT`. With it on, error rows are skipped and the rest is written.
- Any failure (including a unique violation from a form save racing the import, which becomes `CONFLICT`) rolls everything back: no partial data.
- Writes are set-based: departments and positions with `createManyAndReturn`, employees with `createManyAndReturn` in batches of 1,000, updates one row at a time, and the per-employee `CREATE`/`UPDATE` audit entries with `recordAuditMany` (`createMany`, batches of 1,000). The interactive-transaction timeout is raised from Prisma's 5 s to 120 s. Measured: **a 5,000-row commit takes about 2.5 s** on a local Postgres 16 (integration test `5,000-row import`).

### 3. Uploads go through route handlers, not server actions

The file is sent as `multipart/form-data` to `POST /api/data/import/{analyze,dry-run,commit}`. These handlers read at most 5 MB plus 64 KiB of framing and answer `413` beyond it. `experimental.serverActions.bodySizeLimit` stays at Next's default (1 MB), so no other server action accepts large bodies. The proxy's request-body buffer (`proxyClientMaxBodySize`, 10 MB by default) is already above the cap.

Server actions get an Origin check from Next; these handlers do it themselves: a POST whose `Origin` is not our origin (`BETTER_AUTH_URL`) is `403`. The export GET refuses `Sec-Fetch-Site: cross-site`. The POSTs answer with the same `ActionResult<T>` JSON as server actions, with matching HTTP statuses, so the frontend handles one result shape.

### 4. Matching, validation and update rules

- Rows are validated with the employee form's limits and messages. Required (owner decision): employee number, first name, last name, department, position, hire date. Every other cell is optional and checked only if it has a value. Enum cells take the code or the label, case and punctuation ignored. Dates are `YYYY-MM-DD`, or `DD/MM/YYYY` if HR picks it. Email is optional; a placeholder address is never shown or exported.
- Duplicates in the file: the later row with the same employee number or email (case-insensitive) is an error.
- Against the database: match by employee number; otherwise by email, but only to an employee who has no employee number (that employee gets the number on update). An email that belongs to an employee with a different number is an error, never a merge. A name-only match is a warning.
- Existing people: `skip` (default) or `update`. Update writes only mapped, non-empty cells, never changes employment status (a warning says so) and never touches terminated employees. A rename also updates the login's display name, as the employee form does.
- A row imported as `Terminated` is terminated as of the commit time. The original termination date is not in the CSV.

### 5. Export

`GET /api/data/export?format=csv|json&entity=all|employees|departments|positions|leave&includeTerminated=true|false` and `GET /api/data/template`, with `Cache-Control: no-store` and `Content-Disposition: attachment`. CSV is RFC 4180 with CRLF and a UTF-8 BOM (Excel). `entity=all` as CSV is a ZIP written with `node:zlib` (`deflateRawSync` and `zlib.crc32`, available since Node 22.2; CI and the Docker image use Node 26), so no new dependency. JSON (`DataExport`, `formatVersion: 1`) uses codes, the CSV uses the UI labels. The HR-only export includes leave reasons and login usernames (JSON only).

### 6. CSV parsing and formula injection

There is no CSV library: `server/data/csv.ts` is a small RFC 4180 reader and writer (quotes, embedded delimiters and line breaks, BOM, CRLF/LF/CR, `,` or `;` detected from the header). Files must be UTF-8; binary files and invalid UTF-8 are refused with the spec's messages.

Every exported cell that starts with `=`, `+`, `-`, `@`, tab or CR gets a leading `'`, so a spreadsheet shows it as text instead of running it. The importer removes a leading `'` **only when the next character is one of those**, which is exactly what the exporter added, so an export re-imports unchanged. The one value that does not survive is a cell that genuinely starts with `'` followed by one of those characters.

### 7. Round trip

The employee CSV export has exactly the template columns, in template order (`IMPORT_FIELDS`). Username is not in the CSV (import creates no logins) but is in the JSON. An integration test exports the employee CSV, empties the database, imports the file and compares every employee field, department and position.

### 8. Audit

Migration `20261204000000_audit_import_export` adds `IMPORT` and `EXPORT` to `audit_action` and `DATASET` to `audit_target_type` (`ALTER TYPE ... ADD VALUE`, the append-only trigger is untouched). A commit writes one `CREATE`/`UPDATE` entry per employee plus one `IMPORT` entry on `DATASET` `employees`; each export writes one `EXPORT` entry on `DATASET` `<entity>`, before the file is sent. Both keep `changes = {}` and put counts and choices in `details`, never row values or leave reasons. Dry runs, analysis and template downloads write nothing.

## Consequences

- An import holds row locks on matched employees and the import lock for a few seconds; a form save on one of those employees waits for it.
- A large report (up to 5,000 rows, with the error CSV inline) is a few MB of JSON. Acceptable at this cap; streaming would be the next step if the cap grows.
- Org units created by an import are recorded only in the `IMPORT` entry's counts: departments and positions have no audit target of their own (unchanged).
- Re-importing a terminated employee loses the original termination date (documented in the spec).
