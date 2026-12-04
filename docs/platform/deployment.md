# Deployment topology and launch runbook

Owner: Platform / DevOps.

## 1. Target topology

```
                 Internet
                    │  443 (HTTPS), 80 → 301 to 443
          ┌─────────▼──────────┐
          │  Reverse proxy     │  Caddy (preferred: automatic Let's Encrypt)
          │  TLS termination   │  or nginx + certbot
          └─────────┬──────────┘
                    │ http://web:3000  (internal Docker network only)
   ┌────────────────▼────────────────┐       ┌──────────────────────┐
   │  web  (hr-web image, runner)     │       │ web-migrate (one-shot)│
   │  Next.js standalone, uid 1001    │       │ prisma migrate deploy │
   │  read-only rootfs, /api/health   │       └──────────┬───────────┘
   └────────────────┬────────────────┘                  │
                    │ 5432 (internal network only)      │
          ┌─────────▼───────────────────────────────────▼┐
          │  Postgres 16  (named volume on local disk)   │
          │   └─ hr_web   app database                   │
          └─────────┬────────────────────────────────────┘
                    │ nightly pg_dump + WAL archive
          ┌─────────▼──────────┐
          │ Off-host backups   │  S3-compatible bucket / backup server
          └────────────────────┘
```

**Host:** a single Linux VM with Docker Engine and the Compose plugin, at
least 2 vCPU, 4 GB RAM and an SSD. Start the stack with:

```bash
docker compose -f docker-compose.yml -f compose.prod.yml up -d
```

`docker-compose.yml` is the base. The production override
[`compose.prod.yml`](../../compose.prod.yml) adds Caddy, unpublishes the
web port (`ports: !reset []`) and derives `BETTER_AUTH_URL` from `APP_DOMAIN`.

**Reverse proxy (Caddy, [`docker/caddy/Caddyfile`](../../docker/caddy/Caddyfile)):**

- Caddy obtains and renews Let's Encrypt certificates for `APP_DOMAIN`
  automatically and redirects HTTP to HTTPS. It sends HSTS
  (`max-age=31536000; includeSubDomains`), `nosniff` and a referrer policy.
- `BETTER_AUTH_URL` must equal the public `https://` origin.
- Only Caddy publishes ports (80, 443/tcp, 443/udp). `web` and `db`
  are reachable only on the internal Docker network.
- Optional: rate-limit `/api/auth/*` (needs a Caddy rate-limit plugin) or
  rely on Better Auth's built-in rate limiter.

**Forwarded headers and client IPs:**

- **Caddy overwrites `X-Forwarded-For`.** No `trusted_proxies` is
  configured, so Caddy discards client-supplied `X-Forwarded-For`,
  `X-Forwarded-Proto` and `X-Forwarded-Host` (anti-spoofing) and sets them
  itself. `X-Forwarded-For` then holds exactly one address, the TCP peer
  that connected to Caddy, and `X-Forwarded-Proto` is `https`.
- Because there is exactly one trusted hop, Better Auth reads the client IP
  from `X-Forwarded-For` for rate limiting, and clients cannot spoof it.
- If a CDN or load balancer is ever placed in front of Caddy, add its ranges
  to Caddy's `trusted_proxies` and adjust the Better Auth setting together.
  Changing only one of them either lets clients spoof their IP or makes
  every request look as if it came from the CDN.
- Never publish the `web` port directly in production. A client that
  reaches the app without going through Caddy can set any
  `X-Forwarded-For` it likes. The app trusts `X-Forwarded-For`
  unconditionally (`ipAddressHeaders` in `web/src/auth/config.ts`), so its
  login rate limits are only sound behind Caddy. The base
  `docker-compose.yml` therefore publishes `web` on `127.0.0.1` only.

**Database roles:**

- The Postgres superuser (`DB_USER`/`DB_PASS`) is used only by `db-init`.
- The app connects as **`hr_web_app`** (`WEB_DB_USER`/`WEB_DB_PASS`).
  It is a `NOSUPERUSER NOCREATEDB NOCREATEROLE` login role that owns only
  the `hr_web` database. On PG15+ that also makes it owner of the database's
  `public` schema, so `prisma migrate deploy` can run DDL.
- The `db-init` job ([`docker/postgres/create-web-dbs.sh`](../../docker/postgres/create-web-dbs.sh))
  creates the role and database idempotently. It rotates the role's password
  to `WEB_DB_PASS` on every run and revokes `CONNECT` from `PUBLIC` on
  `hr_web`. `db-init` is the only service that uses superuser credentials.
- The app launches with an empty `hr_web`.
- Revoke `UPDATE`, `DELETE` and `TRUNCATE` on `audit_logs` from `hr_web_app` (or use a separate owner role) so the audit log stays append-only; see [schema decisions §7](../data/schema-decisions.md#7-audit-log-audit_logs-roadmap-b3).

**App containers:**

- `web` runs the image built from `web/Dockerfile` (target `runner`). It runs
  as non-root (uid 1001) with a read-only rootfs plus tmpfs for `/tmp` and
  `.next/cache`, and it is restarted with `unless-stopped`.
- The `HEALTHCHECK` calls `GET /api/health`. The Caddy health check
  calls the same endpoint.
- Env validation happens at boot (`src/env.ts`). A bad config makes the
  container exit, so nothing broken gets served. `SKIP_ENV_VALIDATION` is
  honoured only during `next build`. At runtime it is ignored with a loud
  warning.
- **Time zones:** there is no company time zone. Timestamps are stored in
  UTC and rendered in each viewer's browser zone. Server-side date handling
  is deterministic because every web container runs with `TZ=UTC`, set in
  `web/Dockerfile` and in compose. Don't override it per deployment.
- **Migrations run as a separate step.** The `web-migrate` image (target
  `migrator`) runs `prisma migrate deploy` once per release, before the new
  `web` image starts. Compose enforces the order with
  `service_completed_successfully`. Migrations must be backward-compatible
  with the previous release (expand/contract) so that a rollback only needs
  the old image.
- Images are tagged by git SHA, for example `hr-web:<sha>`. Never deploy
  `:latest`.
- AI assistant access (MCP, `/api/mcp`) is off by default (`MCP_ENABLED`).
  It runs in the same `web` container behind Caddy; see [mcp.md](mcp.md).

**Email notifications (optional, `SMTP_*`):**

The app can email HR admins when a leave request is submitted and the
employee when it is approved or rejected, including requests and decisions
made through MCP ([ADR-0011](../architecture/adr/0011-email-notifications.md)).
With `SMTP_HOST` unset, no mail is attempted. Set these in the root `.env`;
`docker-compose.yml` passes them to `web`, and `src/env.ts` validates them at
boot (a bad value stops the container).

| Variable                 | Required          | Default | Notes |
| ------------------------ | ----------------- | ------- | ----- |
| `SMTP_HOST`              | no                | unset   | Hostname or IPv4 address. Unset or empty = mail off. |
| `SMTP_PORT`              | no                | `587`   | 1–65535. |
| `SMTP_SECURE`            | no                | `true` on port 465, else `false` | `true` = implicit TLS; `false` = STARTTLS. With a user set, the app refuses to authenticate without TLS. |
| `SMTP_USER`, `SMTP_PASS` | no                | unset   | Set both or neither. `SMTP_PASS` is a secret: keep it in the root-only `.env`. |
| `SMTP_FROM`              | if `SMTP_HOST` set | –      | `hr@example.com` or `HR <hr@example.com>`. |

- Links in emails point at `BETTER_AUTH_URL` (`https://$APP_DOMAIN` in
  production).
- Mail is skipped for placeholder addresses (`@users.invalid`), disabled
  logins and terminated employees. Emails never include the leave reason.
- Sending happens after the leave change is saved and does not hold up the
  request. If the mail server is down, the leave action still succeeds and
  the app logs one JSON error line with
  `"msg":"Leave notification email failed"`, the leave request id and the
  SMTP error code, without addresses. Failed emails are not retried.
- The `web` container needs outbound access to `SMTP_HOST:SMTP_PORT`.

**Secrets:** `BETTER_AUTH_SECRET`, the DB password and so on live in a
root-only `.env` on the host, or in Docker secrets. They are never committed
and never baked into images, because the build uses `SKIP_ENV_VALIDATION=1`
and carries no secrets.

**Postgres backups:**

| What                    | How                                                         | Retention         |
| ----------------------- | ----------------------------------------------------------- | ----------------- |
| Nightly logical dump    | `pg_dump -Fc hr_web` via cron/sidecar, encrypted, shipped off-host | 30 daily, 12 monthly |
| Point-in-time recovery  | WAL archiving (e.g. `wal-g` / `pgBackRest`) to object storage | 7–14 days         |
| Pre-deploy snapshot     | `pg_dump -Fc` before every release that contains migrations | 5 most recent     |
| Restore drill           | Restore the latest dump into a scratch container and run smoke tests | Monthly |

A backup counts only after a restore from it has been tested. Record the
date of each drill.

**Observability (minimum):** container logs go to journald or Loki through
the Docker logging driver, and the app writes JSON logs at `LOG_LEVEL`. Add
uptime monitoring on `https://hr.example.com/api/health`, alerts on disk
usage for the DB volume, and alerts on backup job failure.

## 2. Environments

| Env        | How                                                                 |
| ---------- | ------------------------------------------------------------------- |
| Local dev  | `compose.dev.yml` (Postgres only) + `npm run dev` on the host        |
| CI         | GitHub Actions with a Postgres service container (`.github/workflows/ci.yml`) |
| Staging    | Same compose stack as prod on a separate host/DB, restored from an anonymised prod dump |
| Production | Single Docker host as above                                          |

## 3. Launch runbook

The app is a new product: it starts with an empty database.

### T-2 weeks: readiness

- [ ] Prod host is provisioned. TLS works on a temporary hostname. Backups
      are running and a restore has been tested.
- [ ] Rollback plan reviewed and the go/no-go owner named.

### T-1 day

- [ ] Build and tag the release images (`hr-web:<sha>`, `hr-web-migrate:<sha>`)
      and pull them onto the host.
- [ ] Lower the DNS TTL if the hostname changes.

### T-0: launch

1. `docker compose run --rm db-init`, then `docker compose run --rm web-migrate`
   to create the `hr_web` schema.
2. Create the first HR admin from the migrator image (no `web/` checkout
   needed): `docker compose run --rm -e CREATE_ADMIN_PASSWORD=... web-migrate
   node create-admin.mjs --username <name>`. It is idempotent and never
   prints the password.
3. `docker compose -f docker-compose.yml -f compose.prod.yml up -d`. Wait for
   `web` to report healthy.
4. Smoke tests: log in as the new admin, add an employee, sign in as them,
   and run Playwright against prod (`PLAYWRIGHT_BASE_URL`) with a test account.
5. Watch logs, error rate and `/api/health` for 60 minutes.

### Rollback

1. Redeploy the previous release images. Migrations are backward-compatible,
   so only the image changes.
2. Post-mortem before attempting again.

## 4. Open questions

- Which hostname and certificate source? Is the deployment internal-only
  behind a VPN, or public?
- Backup target (S3 provider or on-premises) and the retention required by
  HR or legal.
- Is a single host enough? Are there uptime SLOs that would justify a
  managed Postgres or a second app node?
