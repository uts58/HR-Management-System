# AI assistant access (MCP): operator guide

Owner: Platform / DevOps. Design: [ADR-0010](../architecture/adr/0010-mcp-server.md).
UI: [`docs/design/mcp-access-tokens.md`](../design/mcp-access-tokens.md).

The app can act as a Model Context Protocol (MCP) server, so a user can
connect an AI assistant to their own HR account. The assistant gets exactly
the permissions the user has in the UI, through a personal access token. It
is **off by default**, and a deployment that leaves it off is unaffected.

**Data egress.** Everything an assistant reads through a token is sent to the
company that runs the assistant (for example Anthropic for Claude) and is
handled under that company's terms. Names, emails, departments, leave dates
and types, and notices leave your system for every user who connects;
date of birth, contact number, gender, marital status and leave reasons
leave only for tokens with the `pii` scope. Turning MCP on is the operator's
decision. Have a data-processing agreement with the vendors your users are
allowed to use, and tell users which ones those are.

## 1. Enabling it

There are two switches. MCP is active only when both are on.

1. **Env gate `MCP_ENABLED`** (`web/src/env.ts`, default `false`). Set
   `MCP_ENABLED=true` in the root `.env`; `docker-compose.yml` passes it to
   the `web` container. It is read at boot, so restart `web`:

   ```bash
   docker compose up -d web
   ```

   For `npm run dev`, set it in `web/.env`.

2. **In-app switch.** An HR admin opens **Settings > AI assistant access**
   (`/settings/ai-access`) and turns it on. Every change is recorded in the
   audit log (`/audit`). The switch is read on every request, so turning it
   off takes effect immediately, without a restart. This is the operational
   kill switch; `MCP_ENABLED=false` plus a restart is the hard one.

| | `MCP_ENABLED=false` | env on, switch off | env on, switch on |
|---|---|---|---|
| `POST /api/mcp` | 404 | 404 | serves |
| Settings > AI assistant access (HR) | 404, hidden | shown, Off | shown, On |
| Users create tokens | 404, hidden | not allowed | allowed |
| Users list and revoke their own tokens | 404, hidden | allowed | allowed |

While MCP is not active, `/api/mcp` returns a plain 404, the same as an
unknown route. **Turning MCP off at either level does not revoke tokens.**
When it is turned back on, every unrevoked, unexpired token works again. To
cut tokens off for good, revoke them (section 5).

## 2. Proxy and network

- **No new service, container or port.** The endpoint is
  `https://<APP_DOMAIN>/api/mcp`, served by the existing `web` container
  behind Caddy. The Caddyfile needs no change: `reverse_proxy web:3000`
  already forwards `/api/mcp` and the `Authorization` header.
- **`POST` only.** `GET` and `DELETE` return 405 (404 while inactive). The
  server is stateless and answers with JSON; it opens no SSE stream, so no
  proxy streaming or buffering settings are needed. Request bodies are capped
  at 256 KiB (413 above that).
- **Origin check.** A request that carries an `Origin` header must come from
  the app's own origin (`BETTER_AUTH_URL`, set to `https://$APP_DOMAIN` by
  `compose.prod.yml`), else 403 `forbidden_origin`. Desktop and CLI clients
  normally send no `Origin`.
- **Client IP.** The per-IP limit below reads the client IP from
  `X-Forwarded-For`, which is only trustworthy behind Caddy (see
  [deployment.md, forwarded headers](deployment.md#1-target-topology)).
  Never publish the `web` port directly.
- Only bearer tokens authenticate `/api/mcp`. Cookies are ignored, and
  tokens in query strings are never accepted.

## 3. Rate limits

| Limit | Key | Value |
|---|---|---|
| Requests | token | 60 per minute |
| Write-tool calls (`request_leave`, `decide_leave`) | token | 10 per minute, counted within the 60 |
| Failed bearer authentications | client IP | 20 per minute, checked before the token lookup |

Over a limit, the response is 429 `rate_limited` with `Retry-After`.

**Single instance only.** The counters are in memory
(`web/src/auth/login-limiter.ts`), like the sign-in limits (ADR-0004). With
more than one `web` container each one counts separately, so the effective
limits multiply. Move the limiters to shared storage before scaling out.

## 4. Connecting a client

v1 supports clients that speak MCP Streamable HTTP natively **and** let the
user set a custom `Authorization` header on a remote server. Any such client
needs two values:

```
Server URL:  https://hr.example.com/api/mcp
Header:      Authorization: Bearer hrm_pat_<id>_<secret>
```

Users create the token under **My profile > AI assistant access**
(`/profile/access-tokens`). The page shows the token once, with these values
filled in, and a **Claude Code** tab with the command below ready to copy.

**Claude Code** (checked against its MCP docs, 2026-12-03):

```bash
claude mcp add --transport http hr-system https://hr.example.com/api/mcp \
  --header "Authorization: Bearer hrm_pat_<id>_<secret>"
```

or in `.mcp.json`:

```json
{
  "mcpServers": {
    "hr-system": {
      "type": "http",
      "url": "https://hr.example.com/api/mcp",
      "headers": {
        "Authorization": "Bearer ${HR_MCP_TOKEN}"
      }
    }
  }
}
```

Claude Code expands `${HR_MCP_TOKEN}` from the environment, which keeps the
token out of a file that might be committed. If you paste the token into
`.mcp.json` instead, keep that file out of version control.

**Not supported in v1:**

- **Claude Desktop.** Its remote connectors expect OAuth, which v1 doesn't
  offer. It becomes a client when OAuth 2.1 lands.
- **stdio-to-HTTP bridges** such as `mcp-remote`. A bridge sees every token
  passed through it, and none has had a security review. Don't use one.

What the assistant gets back when it can't get in:

| Case | Status | `error` |
|---|---|---|
| MCP not active | 404 | plain `Not Found` |
| Token missing, malformed, unknown, expired or revoked; user disabled or terminated | 401, `WWW-Authenticate: Bearer error="invalid_token"` | `invalid_token` |
| User must change their password | 403 | `password_change_required` |
| `Origin` present and not ours | 403 | `forbidden_origin` |
| Rate limited | 429, `Retry-After` | `rate_limited` |

All 401 cases share one message on purpose. The user sees the real state
(expired or revoked) on their token page.

## 5. Token security

- **Format** `hrm_pat_<id>_<secret>`. The fixed `hrm_pat_` prefix lets
  secret scanners find leaked tokens: add it as a custom pattern in GitHub
  secret scanning or gitleaks.
- **Shown once.** Only a SHA-256 hash is stored. A lost token can't be
  recovered: revoke it and create a new one.
- **Expiry is mandatory:** 7, 30 or 90 days, 90 at most. There are no
  non-expiring tokens.
- **Least privilege.** Tokens default to read-only. `read_write` lets the
  assistant apply for leave (and, for HR admins, approve or reject it)
  without asking. Text it reads, such as a leave reason, could steer it, so
  grant write access only when needed.
- **`pii` scope.** Without it, date of birth, contact number, gender,
  marital status and leave reasons are withheld (returned as `pii: null`),
  even on the user's own records. Grant it only when the assistant needs
  those fields.
- **At most 10 active tokens per user.**
- **Revoke on loss or suspicion.** Users revoke their own tokens on their
  token page. HR admins can see every user's tokens and revoke any of them
  in **Settings > AI assistant access**. Terminating a user or disabling
  their login, and an HR password reset, revoke all of that user's tokens.
  A voluntary password change does not.
- **Role is not stored on the token.** It is read from the user on every
  request, so a role change applies at once.

## 6. Audit

Every tool call (success or failure), every token creation and revocation,
and every change to the in-app switch is written to the audit log, visible
to HR admins at `/audit`. Tool-call entries hold the tool, outcome, token id
and target ids, never arguments, outputs or the token. Changes made through
MCP are tagged with source `MCP` and the token id: `request_leave` also writes
a leave-request `CREATE` entry and `decide_leave` a leave-decision entry, the
same entries the web app writes. Neither stores the leave reason.

The audit table is append-only by trigger, but the app role owns it and could
still truncate it. Apply the production hardening in
[schema decisions §7](../data/schema-decisions.md#7-audit-log-audit_logs-roadmap-b3)
(`REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM hr_web_app`, or a
separate owner role) before relying on the log, especially once MCP is on.
