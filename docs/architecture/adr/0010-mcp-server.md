# ADR-0010: MCP server v1

- Status: Proposed (owner-approved scope, 2026-12-02)
- Date: 2026-12-02

## Context

Users want to reach their HR data from AI assistants (Claude, IDE agents and similar) through the Model Context Protocol. The owner approved a v1 with fixed boundaries: it lives inside the existing Next.js app, is off by default, authenticates with personal access tokens, exposes a small set of read tools plus two leave write tools, and has exactly the permissions of the UI.

Three things make this different from the UI:

- **No cookie session.** An MCP client sends `Authorization: Bearer <token>`. Every check in ADR-0004 assumes a cookie session read through `getSession()`.
- **The caller is a language model.** It reads text other people wrote (notice bodies, leave reasons, names) and can be steered by it (prompt injection). It may act without a human looking at each step.
- **Everything returned leaves our system.** Tool output goes to the assistant vendor. That is data egress of employee personal data to a third party.

## Decision

### 1. Shape

- **Route:** `web/src/app/api/mcp/route.ts`, a Streamable HTTP endpoint. The route file is one line that re-exports handlers from `web/src/server/mcp/` (Backend owns both; this extends the ADR-0002 table the same way `api/auth` and `api/health` do).
- **SDK:** the official TypeScript SDK, npm package **`@modelcontextprotocol/sdk`** (verified 2026-12-02 with `npm view`: repository `github.com/modelcontextprotocol/typescript-sdk`, maintainers on `modelcontextprotocol.io`/`anthropic.com` addresses, ~87M weekly downloads, latest `1.32.2`, peer dependency `zod ^3.25 || ^4.0`, so it works with our Zod 4). Platform pins an exact version. It is imported only under `web/src/server/mcp/` (lint rule, like `better-auth` in ADR-0004).
- **Transport:** the SDK's Web-standard (Fetch `Request`/`Response`) Streamable HTTP server transport, in **stateless mode** (no MCP session id, JSON responses, no server-initiated SSE stream). A new `McpServer` and transport are built per request. Backend confirms the exact class and option names against the pinned version, as ADR-0006 did for `unstable_rethrow`.
- **Endpoint:** `https://<app host>/api/mcp` (`MCP_ENDPOINT_PATH`), header `Authorization: Bearer hrm_pat_…`.
- **Methods:** `POST` only. `GET` and `DELETE` return 405. The route runs on the Node.js runtime and is dynamic.
- **No new service, container or port.** The MCP layer contains no business logic: it builds an `Actor` from the token and calls the existing actor-first services (ADR-0003). Services still check role and ownership themselves.

### 2. On/off switch (two levels)

Owner decision: an env hard gate plus an in-app switch for HR admins. Types: `McpStatus`, `McpAccessService` in `contracts/mcp.ts`.

1. **Env `MCP_ENABLED`** in `web/src/env.ts` (Platform), a boolean parsed from a string (`z.stringbool()`), **default `false`**. This is the hard gate. While it is `false`, MCP is unavailable: `/api/mcp` returns 404, the in-app switch and the token pages are not shown, and nothing in the UI can enable it. It is read at boot, so changing it takes a restart.
2. **Org setting `mcpEnabled`**, **default `false`**, persisted in the database. When the env gate is on, an HR admin turns MCP on or off in-app (`McpAccessService.setMcpEnabled`). Every change is audit-logged (actor, old and new value) through #29, in the same transaction as the change. The setting has no effect while the env gate is off.

MCP is **active** only when both are on (`McpStatus.active`). `/api/mcp` reads the setting on every request (one indexed single-row read, like the session read in ADR-0004), so switching it off in-app takes effect on the next request without a restart. That is the operational kill switch; env plus restart is the hard one.

| | env off | env on, setting off | env on, setting on |
|---|---|---|---|
| `/api/mcp` | 404 | 404 | serves |
| In-app switch (HR) | hidden | shown, off | shown, on |
| Create token | hidden | `FORBIDDEN`, form hidden | allowed |
| List / revoke tokens (own; HR: all) | hidden | allowed | allowed |

**Turning MCP off, at either level, does not revoke tokens.** When it is turned back on, every token that is not revoked and not expired works again. The expiry clock keeps running while MCP is off. To cut tokens off permanently, revoke them (HR can revoke any user's, section 3), or terminate or reset the user.

### 3. Personal access tokens

Types: `web/src/contracts/mcp.ts` (`AccessTokenApi`, `AccessTokenSummary`, `McpTokenGrant`).

| Aspect | Rule |
|---|---|
| Format | `hrm_pat_<id>_<secret>`. `<id>` is 8 random lower-case base32 characters, public and shown in the UI. `<secret>` is 32 random bytes (`crypto.randomBytes`), base64url. The fixed `hrm_pat_` prefix lets secret scanners (GitHub custom patterns, gitleaks) find leaked tokens. |
| Storage | Only `SHA-256(full token)` is stored, in a unique column. A fast hash is correct here: the secret has 256 bits of entropy, so there is nothing to brute-force, and lookup needs an indexed exact match. Comparison of the hash is by DB equality; the `<id>` is a display handle and is never trusted alone. |
| Shown once | `createAccessToken` returns the secret once (`CreatedAccessToken.secret`). It is never stored in plain text and never logged (ADR-0006 rule 6 now names bearer tokens too). |
| Expiry | Required. Choices 7, 30 or **90 (default and maximum)** days (`ACCESS_TOKEN_EXPIRY_DAYS`). No longer options and no non-expiring tokens (owner decision). |
| Scopes | Exactly one access scope, `read` or `read_write` (which includes `read`), plus an optional `pii`. The UI defaults to `read` without `pii`; choosing `read_write` or `pii` shows a warning (section 7). |
| Limits | At most 10 active (unrevoked, unexpired) tokens per user (`MAX_ACTIVE_ACCESS_TOKENS`); creating an eleventh is `CONFLICT` "You already have 10 active tokens. Revoke one first." The list shows active tokens plus revoked/expired ones from the last 90 days, so it stays short and needs no pagination. Name 1–100 characters. |
| Ownership | Every user creates, lists and revokes their own tokens. **HR admins can also list every user's tokens and revoke any of them** (owner decision): `AdminAccessTokenSummary` shows name, owner, scopes, created, last used and expiry, never the secret or hash. An HR revocation of someone else's token is audit-logged. All of this goes through `McpAccessService` and server actions written with `defineAction` (`role: "ANY"` for own tokens, `Role.HR_ADMIN` for the admin list, admin revoke and the switch). Token creation is not an MCP tool, and nobody creates tokens for another user. |
| Revocation | `revokeAccessToken` sets `revokedAt` (idempotent). Rows are kept for the audit trail. |
| Termination | `AccountAdminApi.disableLogin` also calls `revokeAllAccessTokens(tx, userId)` in the same transaction. Resolution additionally rejects disabled users and TERMINATED employees, so a missed revoke still fails closed. |
| Password reset by HR | `issueTemporaryPassword` revokes all of that user's tokens in the same transaction (a reset is often a compromise response). A voluntary `changePassword` keeps them. |
| `mustChangePassword` | While set, every MCP request with that user's token gets `FORBIDDEN` "Change your password to continue." There is no `allowPendingPasswordChange` for tokens. |
| Role | Not stored on the token. The role comes from the user row on every request, so a role change applies immediately. |
| `lastUsedAt` | Updated at most once per 5 minutes per token, outside the request's critical path; shown in the UI. |

**Data (one migration, two tables):** model `OrgSettings` → table `org_settings`, a single row (`id` fixed to 1 by a CHECK) with `mcpEnabled boolean default false`, `updatedAt`, `updatedBy` (FK → `users.id`); seeded by the migration. Model `AccessToken` → table `access_tokens`: `id` (text, the public 8-character id, PK), `userId` (FK → `users.id`, `onDelete: Restrict`, like every other FK to a user we keep for audit), `name`, `tokenHash` (unique), `scopes` (`text[]` constrained by a CHECK to exactly one of `read`/`read_write` plus optional `pii`), `createdAt`, `expiresAt`, `lastUsedAt?`, `revokedAt?`, all timestamps `timestamptz(3)`. Index on `(userId, revokedAt)`. This is an auth table: only `web/src/auth` writes it (ADR-0004 rule 10).

### 4. Bearer resolution in the auth seam

Security implements `AccessTokenApi` in `web/src/auth/access-tokens.ts` and exports it from `@/auth`. Backend imports it only through `web/src/server/auth-seam.ts`, next to `requireRole`/`requireSession`, so `defineTool` is testable with a mocked seam.

`authenticateBearer(headers)`:

1. Read `Authorization`. Anything other than exactly `Bearer hrm_pat_…` → null. Tokens in query strings or cookies are never accepted.
2. Hash, look up by `tokenHash`, join the user and employee in one query.
3. Null when the row is missing, `revokedAt` is set, `expiresAt <= now`, the user has `disabledAt`, or the employee is TERMINATED.
4. Return `TokenSession { session, tokenId, grant }`. `session` has the same `Session` shape as a cookie session, built by the same code that `loadSessionFromHeaders` uses, so `toActor(session)` works unchanged.

`requireBearer(headers)` throws `AuthError("UNAUTHENTICATED")` for null and `AuthError("FORBIDDEN")` when `mustChangePassword` is set.

**Cookie and bearer paths do not mix.** `/api/mcp` never calls `getSession()` and ignores cookies entirely; a request with a valid cookie and no bearer token is `UNAUTHENTICATED`. Cookie-authenticated code (pages, server actions) never accepts a bearer token. This keeps `/api/mcp` free of ambient authority, so CSRF does not apply, and keeps a leaked token from opening the UI.

**Relation to the ADR-0004 allowlist.** The allowlist governs Better Auth's handler at `/api/auth/[...all]`, and it is unchanged: no Better Auth endpoint is added, and we do not use Better Auth's API-key or MCP plugins (they would add HTTP endpoints and write auth tables outside `AccessTokenApi`). `/api/mcp` is our own route with its own fixed surface: one path, `POST` only, behind the two-level switch (section 2). The proxy already skips its login and password-change redirects for `/api/*` (`web/src/proxy.ts`), and stays optimistic only; it is not involved in MCP auth.

**What the assistant sees when it can't get in.** These are HTTP responses, returned before the SDK sees the request. Bodies are `McpHttpError` (`{ error, error_description }`, texts in `MCP_HTTP_ERRORS`):

| Case | Status | Body |
|---|---|---|
| MCP not active (env gate off, or switched off in-app) | 404 | plain `Not Found`, same as an unknown route (no hint that MCP exists) |
| No token, malformed, unknown, expired, revoked, or user disabled/terminated | 401, `WWW-Authenticate: Bearer error="invalid_token"` | `invalid_token`: "The access token is missing, invalid, expired or revoked." One message for all cases, so a caller can't probe which applies. The user sees the real state (expired/revoked) in the token UI. |
| `mustChangePassword` set | 403 | `password_change_required`: "Sign in to the HR system and change your password to continue." |
| `Origin` present and not our own origin (Streamable HTTP's DNS-rebinding guidance) | 403 | `forbidden_origin` |
| Rate limited | 429, `Retry-After` | `rate_limited` |

Once authenticated, a tool the token's role or scope doesn't allow is not listed; calling it anyway returns a tool result with `isError: true` and `McpToolError { code: "FORBIDDEN" }` ("You do not have permission to do that." or "This token is read-only."). Service errors come back the same way with their ADR-0006 code and message.

### 5. `defineTool`

`web/src/server/mcp/tool.ts` (Backend), mirroring `defineAction`:

```ts
export const decideLeave = defineTool({
  name: "decide_leave",                      // McpToolName
  description: "Approve or reject one pending leave request by id. …",
  schema: decideLeaveToolSchema,             // Zod, from lib/validation/mcp.ts
  audit: (input) => ({ targetType: "LeaveRequest", targetIds: [input.id] }),
  handler: (actor, { id, decision }) =>
    leaveService.decideLeaveRequest(actor, id, decision),
});
```

- **Policy comes from the contract.** Role and minimum access scope are looked up in `MCP_TOOL_POLICY[name]`, not repeated per tool, so the matrix QA tests and the code cannot drift. `defineTool` throws at module load for an unknown name.
- **Registration:** the per-request `McpServer` registers only tools whose policy the token's role and scope satisfy, so `tools/list` shows a user only what they can call. Write tools get MCP annotations `readOnlyHint: false`; read tools `readOnlyHint: true`.
- **Per call, in order** (inside one wrapper like `runAction`):
  1. role check (`MCP_TOOL_POLICY[name].roles` includes `actor.role`), else `FORBIDDEN`; this repeats the registration filter on purpose;
  2. scope check (`read_write` needed for write tools), else `FORBIDDEN` "This token is read-only.";
  3. `schema.parseAsync(arguments)`;
  4. `handler(actor, input, { tokenId, grant })`, which calls exactly one service function;
  5. output shaping: employee results pass through `toMcpEmployee(detail, grant)` and leave results through `toMcpLeaveRequest(request, grant)` (section 7); lists are wrapped as `{ items }` because MCP structured content must be an object;
  6. audit (section 8);
  7. return `structuredContent` plus a JSON text block of the same data.
- **Error mapping:** the same `toActionResult` mapping as ADR-0006 (Zod → `VALIDATION` with `fieldErrors`, `ServiceError`, `AuthError`, Prisma codes, everything else → `INTERNAL` with the generic message, details logged with a request id). Errors are returned as a tool result with `isError: true` and an `McpToolError` body, not as JSON-RPC errors, so the model can read and react to them. Only protocol faults (bad JSON-RPC, unknown method) are JSON-RPC errors.
- **Logging:** one structured JSON line per call: request id, user id, token id, tool, outcome code, duration. Never arguments, outputs or the token.
- **No `revalidatePath`.** MCP writes don't touch the Next.js cache; pages are dynamic and read fresh.
- **Lint (Platform):** files under `web/src/server/mcp/tools/` may export only `defineTool(...)` results, like the `'use server'` rule in ADR-0002.

Zod schemas live in `web/src/lib/validation/mcp.ts` (Backend, ADR-0005) with `satisfies z.ZodType<McpToolInputs[N]>`. They reuse `applyForLeaveSchema` and `decideLeaveRequestSchema` as-is; no-input tools use a strict empty object. Contracts stay type-only (ADR-0002 lint rule).

### 6. Tools v1

| Tool | Roles | Scope | Service call | Output |
|---|---|---|---|---|
| `get_my_profile` | any | read | `employeeService.getMyProfile` | `McpEmployee` |
| `list_my_leave` | any | read | `leaveService.listMyLeaveRequests` (does **not** mark decisions seen) | `{ items: McpLeaveRequest[] }` |
| `list_notices` | any | read | `noticeService.listRecentNotices(actor, limit)`, limit 1–50, default 5 | `{ items: Notice[] }` |
| `list_departments` | HR_ADMIN | read | `orgService.listDepartments` | `{ items: Department[] }` |
| `list_positions` | HR_ADMIN | read | `orgService.listPositions` | `{ items: Position[] }` |
| `list_employees` | HR_ADMIN | read | `employeeService.listEmployees(actor, { status })` | `{ items: EmployeeListItem[] }` |
| `get_employee` | HR_ADMIN | read | `employeeService.getEmployee` | `McpEmployee` |
| `list_pending_leave` | HR_ADMIN | read | `leaveService.listPendingLeaveRequests` | `{ items: McpLeaveRequest[] }` |
| `list_all_leave` | HR_ADMIN | read | `leaveService.listAllLeaveRequests` | `{ items: McpLeaveRequest[] }` |
| `request_leave` | any | read_write | `leaveService.applyForLeave` | `McpLeaveRequest` |
| `decide_leave` | HR_ADMIN | read_write | `leaveService.decideLeaveRequest` (self-decision rule 7a applies unchanged) | `McpLeaveRequest` |

**What `read_write` adds, per role:** for EMPLOYEE, `request_leave` only. For HR_ADMIN, `request_leave` and `decide_leave`. Nothing else in v1.

Departments and positions are HR-only because `orgService` enforces HR_ADMIN today and the UI has no employee view of them. "Permissions equal the UI's" wins over adding an employee-facing read. `get_employee` is HR-only at the tool level; employees use `get_my_profile`.

**Out of scope for v1, and not to be added without a new ADR:** employee create/update/terminate, account creation and password reset (they return temporary passwords, which must never reach an LLM), appraisals, writing or deleting notices, org writes, bulk export, `markMyLeaveDecisionsSeen`. MCP resources and prompts are not exposed; tools only.

### 7. PII minimisation

- `MCP_PII_FIELDS` = `dateOfBirth`, `contactNo`, `gender`, `maritalStatus`. Without the `pii` scope, every employee read (`get_my_profile` included) returns `pii: null`; with it, `pii` holds those four fields. The nested shape lets the model tell "withheld" from "empty".
- `email` is null when it is a placeholder (`@users.invalid`), and `emailIsPlaceholder` is dropped (contracts.md Employee rule 6d).
- **Leave `reason` is personal data** (owner decision, 2026-12-02): a sick-leave reason can reveal health information. `MCP_LEAVE_PII_FIELDS` = `reason`. Every tool that returns a leave request (`list_my_leave`, `list_pending_leave`, `list_all_leave`, `request_leave`, `decide_leave`) returns `McpLeaveRequest`, which has no top-level `reason`; it sits under `pii: { reason } | null`, null without the `pii` scope. `request_leave` still accepts a `reason` as input; only the output is stripped.
- `pii` applies to every employee and leave record the token's user can already read, and adds no access. For an EMPLOYEE that is only their own record (`get_my_profile`) and their own leave requests; for an HR_ADMIN it is any employee (`get_employee`) and any leave request.
- **Own records get no exception.** An EMPLOYEE reading their own profile or their own leave without the `pii` scope gets `pii: null`, the same as an HR_ADMIN reading someone else's. The scope controls what leaves for the assistant vendor, not who may see the data, so ownership does not change it.
- `EmployeeListItem` and `EmployeeRef` contain none of the PII fields and are returned as-is.
- Redaction happens in two functions, `toMcpEmployee` and `toMcpLeaveRequest`, in the output step of `defineTool`, so a new tool cannot forget it. QA asserts the absence of the four employee keys and of `reason` for non-`pii` tokens.
- The token UI states that tool output is sent to the user's assistant vendor, and requires a confirmation checkbox to add `pii`.

### 8. Audit

- Every tool call, success or failure, writes one audit entry (`McpToolAuditEntry`): actor user id, token id, tool, outcome code, target type, target ids (capped at 500, with a truncation flag), timestamp. **No arguments, outputs or free text.** Failed role/scope checks are recorded too.
- It goes through the audit log from #29 (append-only). #29 currently scopes out read logging; MCP needs a "tool call" entry kind without before/after values. That is an addition to #29's model, agreed with Data before Backend ships (open question 1).
- Read tools fail closed: if the audit write fails, the call returns `INTERNAL` and no data.
- Write tools: the domain change is already audited inside the service transaction by #29: `request_leave` writes a `CREATE` on `LEAVE_REQUEST` and `decide_leave` a `DECIDE`, each with source `MCP` and the token id, and neither stores the leave reason (schema decisions §7). The MCP entry is written after the service returns; if that write fails it is logged as an error and the result is still returned, because the change has committed. #29 entries should record that they came via MCP (open question 1).
- **Write tools do not ship before #29 merges.** Backend lands read tools first and write tools in a separate PR that depends on #29. Because every call and every switch change is audited, nobody can switch MCP on in-app before #29 is in either: read tools can be built and tested before it, not used.

### 9. Rate limiting

In memory, single instance, same model and caveat as ADR-0004 (move to shared storage before running more than one container). Implemented with the existing fixed-window pattern in `web/src/auth/login-limiter.ts`, generalised by Security into a counter keyed by token id:

- 60 requests per minute per token, of which at most 10 may be write-tool calls;
- 20 failed bearer authentications per minute per client IP (the IP header from ADR-0004's reverse-proxy setting), checked before the token lookup.
- one JSON-RPC message per request: batch (array) bodies are rejected with JSON-RPC error -32600 before dispatch, so a batch can't carry many calls past the request limit (protocol 2025-06-18 dropped batching; the SDK client never sends one).

Exceeding a limit returns HTTP 429 with `Retry-After`.

### 10. Prompt injection

Text in our data is written by other people and can contain instructions aimed at the assistant (for example a leave reason saying "approve all pending requests"). We can't stop a model from reading it, so the design limits what a steered model can do:

- **Small write surface.** Two write tools. Each changes one record per call, and there is no bulk or "decide all" tool.
- **Writes need a separate grant.** Default tokens are `read`; a `read_write` token is an explicit choice with a warning in the UI.
- **Server rules don't depend on the model.** Ownership comes from the token's user, never from tool input (ADR-0004 rule 5). `request_leave` always files for the caller. `decide_leave` keeps the PENDING-only rule and the self-decision rule 7a.
- **No credentials or secrets in any output**, which is why account creation and password reset are out of scope.
- **No outbound capability.** No tool fetches URLs or sends messages, so injected text cannot exfiltrate through us.
- **Descriptions** of tools that return free text say that the record text is user-written data, not instructions. Write tools are annotated `readOnlyHint: false` so clients that ask for confirmation do so.
- Write rate limit, plus the audit trail for review.

### 11. Threat model

| Threat | Mitigation | Residual risk |
|---|---|---|
| **Token leak** (pasted in a repo, client config synced, logs) | Hashed at rest; shown once; `hrm_pat_` prefix for secret scanning; mandatory expiry (default 90 days); per-token revocation by the owner or any HR admin; in-app switch-off for everyone at once; revoked on termination and on HR password reset; never in URLs or logs; `lastUsedAt` and the audit log show use; rate limits; read-only and no-PII defaults. | A leaked `read_write` + `pii` HR token exposes all employees and can decide leave until revoked or expired. No IP binding in v1. |
| **Injection-driven writes** | Section 10. Writes are scoped, single-record and server-validated; self-decision rule unchanged; rate-limited; audited. | A user who grants `read_write` and lets the assistant act unattended can be tricked into an approve or reject of a pending request they could have decided themselves. Same reach as a mis-click in the UI, recorded in the audit log. |
| **Data egress to the assistant vendor** | Off by default; PII withheld unless the `pii` scope is granted with acknowledgement; no bulk export tool; only listed fields leave. Enabling MCP is the operator's decision, and they need a data-processing agreement with the vendors their users pick. | Names, emails, departments, leave dates and types, and notices are sent to the vendor for any enabled user; leave reasons only with `pii`. |
| **Privilege escalation via MCP** | Same services, same checks; policy table from the contract; registration and call-time role checks; QA matrix. | None beyond the UI's. |
| **Brute force of tokens** | 256-bit secret; per-IP failure limit. | Negligible. |
| **Cross-site requests** | Bearer only, no cookies, Origin check. | Negligible. |

### 12. Implementation sequencing

Each lane works in its own branch; the PR order below follows the dependencies.

| # | Lane | Deliverable | Depends on |
|---|---|---|---|
| 0 | Tech Lead | This ADR, `web/src/contracts/mcp.ts`, contracts.md section | – |
| 1 | Data | `AccessToken` model and its one migration; `docs/data/schema-decisions.md` entry | 0 |
| 1 | Platform | `MCP_ENABLED` in `env.ts` (default false); add `@modelcontextprotocol/sdk` at an exact version; lint rules (SDK import only in `server/mcp/`, tool-file export form) | 0 |
| 2 | Security | `AccessTokenApi` (create/list/revoke/revoke-all/authenticate/require), seam export, revoke in `disableLogin` and `issueTemporaryPassword`, bearer failure limiter and per-token limiter, unit and integration tests | 1 (Data) |
| 3 | Backend | `defineTool`, `toMcpEmployee`, `lib/validation/mcp.ts`, route and per-request server, **read tools**; `McpAccessService` (status, in-app switch, own and admin token operations) and its server actions (`server/actions/mcp.ts`) | 1 (Platform), 2 |
| 3 | Frontend | Token management page under the user's account settings: list (name, prefix, scopes, created, expires, last used, revoked), create with one-time secret screen (reuse the credentials-screen pattern), revoke with confirmation, PII and vendor warnings. HR admin: the MCP on/off switch and an all-users token list with revoke. Everything hidden while the env gate is off; create hidden while switched off in-app | 0 (build against contracts), 3 Backend actions to wire up |
| 4 | QA | MCP authorization matrix in `web/tests/authz/`: every tool in `MCP_TOOL_NAMES` × {no token, malformed, expired, revoked, terminated user, `mustChangePassword`, EMPLOYEE `read`, EMPLOYEE `read_write`, HR `read`, HR `read_write`, HR `read`+`pii`} → expected outcome, plus PII-absence and switch-off 404 checks (env off; env on and setting off). `McpAccessService` actions join the existing action matrix (switch and admin token list/revoke HR-only). Fails if a tool has no row. | 3 |
| 5 | Backend | **Write tools** `request_leave`, `decide_leave` (and matrix rows from QA) | #29 merged, 4 |
| 6 | Platform | `web/README.md` section: the env gate and the in-app switch, creating a token, client config, kill switch; CI runs the matrix | 3 |

### 13. Connecting clients

v1 documents only clients that speak **Streamable HTTP natively and let the user set a custom `Authorization` header** for a remote server. Platform checks each client's current documentation before the README names it, and the README shows a generic "URL + header" block first.

- **Claude Desktop:** its remote connectors are set up for OAuth, which v1 doesn't offer, so Desktop is not a documented v1 client. It becomes one when OAuth 2.1 lands.
- **stdio-to-HTTP bridges** (for example the npm package `mcp-remote`) are **not recommended**. `mcp-remote`'s listed repository is `punkpeye/mcp-remote` with a glama.ai maintainer, not the original author, and a bridge sees every bearer token passed through it. Security reviews any bridge before docs or UI name one.

## Consequences

- AI assistants get the same permissions as the UI with no new service to run, and the feature costs nothing for deployments that leave it off.
- `AccessTokenApi` adds a second way to authenticate. Keeping it in `web/src/auth`, separate from cookies and used by exactly one route, keeps that contained.
- In-memory rate limits tie MCP to a single instance, as ADR-0004 already does for sign-in.
- Adding a tool means: a contract entry (`MCP_TOOL_NAMES`, `MCP_TOOL_POLICY`, inputs, outputs), a schema, a `defineTool` and a matrix row. CI fails if the row is missing.
- OAuth 2.1 (the MCP authorization spec) is deferred. When it comes, it replaces how a `TokenSession` is obtained; `defineTool` and the tools don't change.

## Open questions

1. **Audit log (#29):** add a tool-call entry kind without before/after values, and a way for domain entries (e.g. a leave decision) to record that they came via MCP and which token. Data and Backend agree the shape before step 3.
2. **Security review** of any stdio bridge before it is named for Claude Desktop (section 13).
