# Schema: decisions

Owner: Data lead. Revised 2026-11-21 for launch: the app is a new product with no legacy data to import, so everything that existed only for a data migration (placeholder employees, legacy ids, `OTHER` leave, bcrypt passwords, the migration script) is gone.
Files: [`web/prisma/schema.prisma`](../../web/prisma/schema.prisma), [`web/prisma/migrations/`](../../web/prisma/migrations/) (a single init migration), [`web/prisma/seed.ts`](../../web/prisma/seed.ts).
Inputs: the legacy app (as a functional spec only), the director's rulings, and the Architect's `docs/architecture/contracts.md` + ADR-0007.

## 1. Toolchain (verified, not assumed)

- **Prisma 7.10.1**, the latest stable release. npm's `latest` dist-tag currently points at `8.0.0-rc.34`, so **pin `7.10.1`**.
- Prisma 7 changes we follow (checked against the official upgrade guide and config reference):
  - Generator `provider = "prisma-client"` (Rust-free). `output` is required: `../src/generated/prisma`, so the app imports `@/generated/prisma/client`. This matches Platform's scaffold.
  - `datasource` in `schema.prisma` has only `provider`. The URL lives in Platform's `web/prisma7.config.ts` (`datasource.url`, `migrations.path`, `migrations.seed = "tsx prisma/seed.ts"`). The Prisma 7 CLI doesn't load `.env` itself, so that config imports `dotenv/config`.
  - The runtime needs a driver adapter: `new PrismaClient({ adapter: new PrismaPg({ connectionString }) })`.
  - Seeding no longer runs automatically on `migrate dev`/`reset`. Run `npm run db:seed`.
- Validated with Prisma 7.10.1: `prisma validate`, `migrate deploy`, `migrate diff` (no drift, including with the hand-written SQL below), `prisma generate`, and `prisma db seed` run twice.

## 2. Conventions

| Topic | Decision | Why |
|---|---|---|
| Naming | Models and fields are camelCase. Tables are **plural snake_case** (`employees`, `leave_requests`), columns snake_case, all through `@map`/`@@map`. Enum types are snake_case too (`leave_status`). | Consistent naming, and it avoids reserved words: `user` and `position` are awkward unquoted in Postgres. |
| Calendar dates | `@db.Date`: DOB, hire date, leave start/end, project start/end. | ADR-0007. No time zone, so no off-by-one birthdays. |
| Instants | `@db.Timestamptz(3)`, stored in UTC. | ADR-0007 (director decision 6). |
| Timestamps | `createdAt` / `updatedAt` on every table. New rows always get `now()`. | |
| Ids | `Int @default(autoincrement())` for domain tables; the database assigns them. Auth tables use `String` ids, as Better Auth expects. | Removes the legacy `max(id)+1` race in the add-employee form. |
| Deletes | Employees are **soft-deleted** (`employmentStatus`, `terminatedAt`). Every FK that points at an employee is `Restrict`. Org FKs are `Restrict`. Auth child tables (`sessions`, `accounts`) `Cascade` from `users`. `leave_requests.decided_by_id` is `SetNull`. | Director decisions 2 and 3: history is never lost. |

## 3. Constraints not in `schema.prisma`

Prisma schema can't express these. They are hand-written at the end of `migrations/20261121000000_init/migration.sql`. `prisma migrate diff` confirms Prisma doesn't try to drop them.

| Constraint | Purpose |
|---|---|
| `UNIQUE (lower(name))` on `departments`, `positions` | Case-insensitive unique names (director decision 3, contract Org rule 2). There is deliberately **no** plain `@unique` on `name`. Services catch the `departments_name_lower_key` / `positions_name_lower_key` violation and return `CONFLICT`. |
| `CHECK (username = lower(username))` on `users` | The Better Auth username plugin stores usernames normalised, so the plain unique index is case-insensitive in effect. |
| `CHECK (email_is_placeholder = (lower(email) LIKE '%@users.invalid'))` on `users` | The placeholder-email flag and the `@users.invalid` convention always agree (§4). |
| `CHECK (end_date >= start_date)` (NULL-tolerant) on `leave_requests`; the same on `appraisals.project_start/end` | Valid ranges. |
| `CHECK (rating BETWEEN 1 AND 5)` on `appraisals` | The form only offers 1–5. |
| `CHECK ((employment_status = 'TERMINATED') = (terminated_at IS NOT NULL))` | Soft-delete consistency. |
| `audit_logs_no_update_or_delete` trigger (`BEFORE UPDATE OR DELETE`, raises) on `audit_logs`, plus `CHECK (jsonb_typeof(changes) = 'object')` (migration `20261202000000_audit_log`) | Audit entries are append-only (§7). |
| `CHECK (employee_number IS NULL OR (employee_number <> '' AND employee_number = btrim(employee_number)))` on `employees` (migration `20261126000000_employee_job_fields`) | Services trim the employee number and store blank as NULL. The check stops `""`, `" A1"` and `"A1"` from becoming separate unique values. |
| On `access_tokens` (migration `20261202100000_mcp_access_tokens`): `scopes` is exactly `{read}`, `{read_write}`, `{read,pii}` or `{read_write,pii}`; `id ~ '^[a-z2-7]{8}$'`; `token_hash ~ '^[0-9a-f]{64}$'`; `name` 1–100 characters; `expires_at > created_at AND expires_at <= created_at + 90 days` | Token rules from ADR-0010 §3 hold even for writes that bypass `AccessTokenApi` (§8). |
| `CHECK (id = 1)` on `org_settings`, and the migration inserts that row | Single-row settings table (§8). |
| `CHECK (token_id IS NULL OR source = 'MCP')` and `CHECK (details IS NULL OR jsonb_typeof(details) = 'object')` on `audit_logs` | Only MCP entries carry a token id (§7). The check uses `source` because a new enum value can't be referenced in the migration that adds it. |

## 4. Enums and notable columns

| Item | Decision |
|---|---|
| `Role` | `HR_ADMIN`, `EMPLOYEE`. Our `users.role` column is the source of truth; Better Auth's admin-plugin `role`/`banned` fields are **not** used. The first HR admin comes from `npm run create-admin` (web/README.md). |
| `LeaveType` | `SICK`, `ANNUAL`, `CASUAL`, `MATERNITY`, `UNPAID` (the legacy form's five options). |
| `LeaveStatus` | `PENDING`, `APPROVED`, `REJECTED`. `seen_by_employee` is false while HR has decided and the employee hasn't looked yet. `self_approved` is true when the requester decided their own request as the sole active HR admin (contracts.md Leave rule 7a); a CHECK keeps it false on PENDING rows. |
| `NoticeType` | `GENERAL`, `URGENT`, `HOLIDAY`. |
| `EmploymentStatus` | `ACTIVE`, `TERMINATED` (soft delete). |
| `Gender` | `MALE`, `FEMALE`, `NON_BINARY`, `PREFER_NOT_TO_SAY`. The column stays nullable and the form allows blank ("Not specified"). |
| `EmploymentType` | `FULL_TIME`, `PART_TIME`, `CONTRACTOR`. **NOT NULL, default `FULL_TIME`.** Every employee has some employment type, so NULL would only mean "unknown" and every reader would have to handle it. The default keeps `create-admin`, test fixtures and the future CSV import (B2) working when the source has no type. The HR form always sends a value, preselected to Full-time. |
| `employees.employee_number` | Optional HR-assigned identifier (`TEXT`, max 50 in validation). Plain `@unique` (`employees_employee_number_key`); Postgres allows many NULLs, so "unique when set". Case-sensitive, because customers' numbering schemes are opaque to us. Services map the violation to `CONFLICT` on the `employeeNumber` field. Not to be confused with `employees.id` (shown as "Employee ID"). |
| `employees.hire_date` | Optional calendar date (`@db.Date`, ADR-0007). Future dates are allowed (a signed offer with a later start), within the 1900–2100 input range. |
| `users.email` + `users.email_is_placeholder` | Better Auth requires a unique email on every account, but `employees.email` is optional and not unique. The login email is the employee's email, lower-cased, when it is present, plausible and not used by another account. Otherwise it is **`<username>@users.invalid`** (RFC 2606, never routes; unique because usernames are) with `email_is_placeholder = true`. The app shows "No email on file" and never sends mail to it. |
| `users.must_change_password` | `true` while the user holds an HR-issued temporary password (account creation, password reset). Cleared by `changePassword`. `create-admin` sets a known password, so it leaves this `false`. |
| `users.disabled_at` | Login is blocked while it's set (director ruling 5). `terminateEmployee` sets it; it also works for users with no employee record. |
| `accounts.password` | argon2id only (`@node-rs/argon2`), on the `provider_id = 'credential'` row with `account_id = user_id`. The seed and test fixtures use argon2id too. |

## 5. Auth tables (Better Auth)

The Better Auth core schema (`user`, `session`, `account`, `verification`) plus the `username` plugin fields (`username`, `displayUsername`), with field names exactly as Better Auth expects. Only tables and columns are snake_case-mapped, so the Prisma adapter needs no `fields` remapping. HR fields on `User` (`role`, `mustChangePassword`, `employeeId`, `disabledAt`, `emailIsPlaceholder`) are declared in Better Auth `user.additionalFields`, all `input: false`. The section is marked **SECURITY reviews/owns** in the schema.

Better Auth constraints that drove decisions: `user.email` is **required and unique** (hence the placeholder emails); `user.name` is required; the password lives on `account`, not `user`; sessions are DB-backed (`sessions.token` unique).

## 6. Notes for other leads

1. `users.employee_id` is `Restrict` (no hard delete in v1). If hard delete is ever added, the user must be removed first.
2. Some read-model columns are still nullable (`createdAt`, leave dates, appraisal project fields). Nothing writes NULL into them today; tightening them to NOT NULL is a separate change.

## 7. Audit log (`audit_logs`, roadmap B3)

| Item | Decision |
|---|---|
| What is recorded | One row per change: create, update and terminate on employees (`EMPLOYEE`) and login accounts (`ACCOUNT`), every new leave request (`CREATE` on `LEAVE_REQUEST`, actor = the employee who filed it), and every leave decision (`DECIDE` on `LEAVE_REQUEST`), including the pending requests that termination rejects. Roles live on the account (`users.role`), so a role assignment appears as the `role` field of an `ACCOUNT` entry; there is no separate role target. |
| Columns | `actor_user_id` (NULL = the system, i.e. the `create-admin` CLI), `action` (`audit_action`: `CREATE`, `UPDATE`, `TERMINATE`, `DECIDE`, `REVOKE`, `TOOL_CALL`, `IMPORT`, `EXPORT`), `target_type` (`audit_target_type`: `EMPLOYEE`, `ACCOUNT`, `LEAVE_REQUEST`, `ACCESS_TOKEN`, `ORG_SETTINGS`, `MCP_TOOL`, `DATASET`), `target_id` (`TEXT`, because account ids are strings), `changes` (`JSONB` object `{ "<field>": { "before": v, "after": v } }` holding only changed fields), `token_id` (FK → `access_tokens.id`, `Restrict`; MCP entries only), `details` (`JSONB`, `TOOL_CALL`, `IMPORT` and `EXPORT` entries only), `created_at`. |
| MCP readiness (ADR-0010) | `source` (`audit_source`: `WEB`, `MCP`; NOT NULL, default `WEB`) records the channel. `recordAudit` takes it from the event, else from `Actor.source`, else `WEB`, so an MCP server only has to build its `Actor` with `source: "MCP"` and every service it calls tags its entries. `audit_action` is append-only: a later MCP tool-call kind is an `ALTER TYPE audit_action ADD VALUE`, which needs no data change; readers fall back to the raw value for kinds they don't know. |
| MCP entries (ADR-0010 §8, migration `20261202100000_mcp_access_tokens`) | An MCP request's `Actor` has `source: "MCP"` and `tokenId`; `recordAudit` stores both, so domain changes made through MCP (a leave request from `request_leave`, a leave decision from `decide_leave`) record which token made them, next to the call's `TOOL_CALL` entry. Each tool call writes one `TOOL_CALL` entry through `recordMcpToolCall(client, McpToolAuditEntry)`: `target_type = MCP_TOOL`, `target_id` = tool name, `changes = {}`, and `details = { outcome, targetType, targetIds, targetIdsTruncated }` with `targetIds` capped at 500. No arguments, outputs or free text. Token lifecycle: `CREATE` and `REVOKE` on `ACCESS_TOKEN` (fields `name`, `userId`, `scopes`, `expiresAt`; `revokedAt`), never the secret or hash. Revocations by `disableLogin` and `issueTemporaryPassword` write one `REVOKE` per token with the HR actor. The in-app switch is an `UPDATE` on `ORG_SETTINGS` id `1` (`mcpEnabled` before/after). |
| Import and export (ADR-0012, migration `20261204000000_audit_import_export`) | A CSV import commit writes one `CREATE` or `UPDATE` on `EMPLOYEE` per row it writes (same snapshot as the employee form, via `recordAuditMany`, which batches `createMany` in the commit's transaction) and one `IMPORT` on `DATASET`, `target_id` `employees`, with `details = { rows, created, updated, skipped, errorRowsSkipped, createdDepartments, createdPositions, existing, unknownOrg }`. Each export writes one `EXPORT` on `DATASET`, `target_id` = the entity (`all`, `employees`, `departments`, `positions`, `leave`), with `details = { format, includeTerminated, counts }`, before the file is sent. Both have `changes = {}` and hold counts and choices only: no row values, no leave `reason`. Dry runs, analysis and template downloads write nothing. A rename on update also writes the account's `UPDATE` (display name), as the form does. |
| Same transaction | Services write the entry through the transaction client of the change, with `recordAudit(tx, { actor, action, target, before, after })` in `web/src/server/audit/record.ts`, so the entry commits or rolls back with it. An `UPDATE` that changes no field writes nothing. |
| Append-only | No `updated_at`: rows never change. A trigger rejects every `UPDATE` and `DELETE`, and no service exposes either. `TRUNCATE` (test resets only) is not blocked. `actor_user_id` is `Restrict`, like the other user references, because users are never hard-deleted. |
| Production hardening | The row trigger does not stop `TRUNCATE`, and the app role (`hr_web_app`) owns `audit_logs` because it runs the migrations, so it could still empty or drop the table. Production deployments should `REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM hr_web_app`, or better, have a separate role own the schema and run migrations so the app role cannot re-grant itself. There is no `TRUNCATE` trigger because the tests reset the database with `TRUNCATE ... CASCADE`. |
| Personal data (known limitation) | `CREATE` entries on employees (`web/src/server/employee/audit.ts`) permanently store date of birth, gender, marital status and contact number. Only HR admins can read the audit log, but because it is append-only these values cannot be erased on a GDPR erasure request. Erasure or redaction of audit entries is future work. |
| Leave requests | A `CREATE` on `LEAVE_REQUEST` (`web/src/server/leave/audit.ts`) stores `employeeId`, `leaveType`, `startDate`, `endDate` and `status` (`PENDING`). A `DECIDE` stores `status`, `decidedAt`, `decidedById` and `selfApproved`. Neither stores the leave `reason`: it is personal data (ADR-0010 §7) and stays only on the leave request itself, where it can be erased. A refused request (validation, no employee record, role) writes nothing. |
| Secrets | Password hashes are never stored. A password change appears as `password: "[redacted]" → "[redacted, changed]"`. |
| Indexes | `(created_at DESC, id DESC)` for the newest-first view, `(target_type, target_id)` and `actor_user_id` for its filters. |

## 8. MCP access tokens and org settings (ADR-0010)

| Item | Decision |
|---|---|
| `access_tokens` | One row per personal access token. `id` is the public 8-character base32 id from `hrm_pat_<id>_<secret>` (PK, shown in the UI). `token_hash` is the hex SHA-256 of the full token, `UNIQUE`; the secret itself is never stored. A fast hash is correct here: the secret is 256 random bits, and lookup is an indexed exact match. `scopes` is `text[]` (CHECK, §3). `expires_at` is required and at most 90 days out. `revoked_at` marks revocation; rows are never deleted, because audit entries reference them (`audit_logs.token_id`, `Restrict`). `last_used_at` is written at most once per 5 minutes per token, off the request's critical path. `user_id` is `Restrict` like every other user reference. Index `(user_id, revoked_at)` serves the per-user list and the 10-active-token cap. Only `web/src/auth` writes this table (ADR-0004 rule 10). |
| `org_settings` | Exactly one row, `id = 1` (CHECK), inserted by the migration. `mcp_enabled` (default `false`) is the in-app switch HR admins toggle; it has no effect while env `MCP_ENABLED` is off. `updated_by` (FK → `users.id`, `Restrict`) and `updated_at` record the last change; the audit log has the history. Test resets truncate the table, so code treats a missing row as the defaults and writes it with an upsert. |
| Turning MCP off | Neither switch revokes tokens; revocation is per token, or for all of a user's tokens on termination and HR password reset. |
