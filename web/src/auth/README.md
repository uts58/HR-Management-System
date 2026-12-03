# web/src/auth (Security)

Authentication and authorization for the new app, on Better Auth 1.7
(ADR-0004, contract `web/src/contracts/auth.ts`). Nothing outside this
folder (and the one-line route in `src/app/api/auth/[...all]/route.ts`)
imports `better-auth`.

## What to import

| Import           | Who                                                       | What                                                                                                                                                                                                          |
| ---------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@/auth`         | server code (pages, actions via `defineAction`, services) | `getSession`, `requireSession`, `requireRole`, `Role`, `AuthError`, `isAuthError`, `accountAdmin` (+ types `Session`, `SessionUser`, `RequireOptions`, `AuthFailure`, `AccountAdminApi`, `IssuedCredentials`) |
| `@/auth/actions` | Frontend forms                                            | server actions `changePassword`, `signOut`                                                                                                                                                                    |
| `@/auth/client`  | the login form (client component) only                    | `signInWithUsername(input, callbackUrl?)`                                                                                                                                                                     |
| `@/auth/paths`   | anyone                                                    | `LOGIN_PATH`, `CHANGE_PASSWORD_PATH`, `DASHBOARD_PATH`, `FORBIDDEN_PATH`, `safeCallbackPath`                                                                                                                  |

Everything else in this folder is internal.

## Pages and actions

```ts
// Protected page (Server Component)
const session = await requireRole(Role.HR_ADMIN, { onFail: "redirect" });

// Mixed page (login): redirect signed-in users away
const session = await getSession();
if (session)
  redirect(
    session.user.mustChangePassword ? CHANGE_PASSWORD_PATH : DASHBOARD_PATH,
  );

// Server actions: use defineAction (Backend); it calls requireRole/requireSession in throw mode.
```

`onFail: "redirect"`: anonymous → `/login?callbackUrl=<path>`, wrong role →
`/forbidden` (**Frontend: please provide this page**), pending forced
change → `/change-password`. Throw mode: `AuthError` with `code`
`UNAUTHENTICATED` / `FORBIDDEN`.

`getSession()` reads the database every request (memoised per request with
React `cache`). It returns null for expired/revoked sessions, deleted users,
`users.disabledAt` set, or a TERMINATED employee (and deletes that user's
sessions).

## Login form (Frontend)

```tsx
"use client";
import { signInWithUsername } from "@/auth/client";

const result = await signInWithUsername(
  { username, password },
  searchParams.get("callbackUrl"),
);
if (result.ok) router.replace(result.data.redirectTo);
else setError(result.error.message); // always generic, or the rate-limit message
```

It POSTs JSON to `/api/auth/sign-in/username` from the browser (not a server
action), so Better Auth's rate limiter applies. `redirectTo` is
`/change-password` for users who must change their password, otherwise a
same-origin `callbackUrl` or `/dashboard`. After a successful sign-in call
`router.refresh()` or navigate with `router.replace` so server components
see the new cookie.

## Change password / sign out (Frontend)

```tsx
import { changePassword, signOut } from "@/auth/actions";

<form action={changePassword}> currentPassword, newPassword, confirmPassword </form>
// or: const [state, action] = useActionState(changePassword, null);

<form action={signOut}><button>Sign out</button></form>
```

- `changePassword`: `changePasswordSchema` (lib/validation/auth.ts) + current
  password check + not equal to the username.
  Field errors on `currentPassword` / `newPassword` / `confirmPassword`.
  On success: argon2id hash written, `mustChangePassword` cleared, every
  **other** session of the user deleted (this one stays). Then redirect to
  `/dashboard` yourself.
- `signOut`: `role: "PUBLIC"`. Deletes the caller's own session (from the
  request cookie) and clears the cookies. Always returns
  `{ ok: true, data: undefined }`, also when already signed out, the
  session expired or was revoked, or a password change is pending. Then
  redirect to `/login`.

## Wiring Frontend's UI (after both branches merge)

| Frontend expects                                                         | Use                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app/_stubs/session.ts` (session for the `(app)` layout and page guards) | `getSession()` in the layout for the header; each page calls `requireRole(…, { onFail: "redirect" })` / `requireSession({ onFail: "redirect" })` itself (layouts are not an auth boundary, ADR-0004 rule 4). Then delete the stub. |
| `signOutAction` for `AppShell`                                           | `signOut` from `@/auth/actions` (pass it as `signOutAction={signOut}`). After it resolves, `router.replace(LOGIN_PATH)`.                                                                                                           |
| `changePassword` in `change-password-form.tsx` (also the forced change)  | `changePassword` from `@/auth/actions`. The page itself calls `requireSession({ onFail: "redirect", allowPendingPasswordChange: true })`. On `ok`, `router.replace(DASHBOARD_PATH)`.                                               |
| `login/login-form.tsx`                                                   | `signInWithUsername` from `@/auth/client`, as in "Login form" above.                                                                                                                                                               |
| `/` and `/login` redirects                                               | `getSession()`: signed out → `/login` (on `/`); signed in → `CHANGE_PASSWORD_PATH` if `session.user.mustChangePassword`, else `DASHBOARD_PATH`.                                                                                    |

**403 decision:** a role failure in a **page** (`onFail: "redirect"`)
**redirects to `/forbidden`** (Frontend's page with `ForbiddenState`). We
don't render it in place because `forbidden()` needs the experimental
`authInterrupts` flag, which is off. Actions return `FORBIDDEN` through
`defineAction`, so forms show the message instead.

## AccountAdminApi (Backend's employee service)

```ts
import { accountAdmin } from "@/auth";

await prisma.$transaction(async (tx) => {
  const employee = await tx.employee.create({ ... });
  const { userId, credentials } = await accountAdmin.createLoginAccount(tx, actor, {
    employeeId: employee.id, username, displayName, email, role,
  });
  return { employee, credentials }; // show credentials.temporaryPassword ONCE
});
```

- `createLoginAccount(tx, actor, input)`: username lower-cased and checked against
  `USERNAME_PATTERN`; taken → `ServiceError`-shaped `CONFLICT` (field
  `username`). Email: the given one (lower-cased) if valid and not used by
  another user, else `<username>@users.invalid` with
  `emailIsPlaceholder = true`. 16-character temporary password, argon2id,
  `mustChangePassword = true`.
- `issueTemporaryPassword(tx, actor, userId)`: new temporary password,
  `mustChangePassword = true`, all sessions deleted. `NOT_FOUND` for an
  unknown user or a missing credential row.
- `disableLogin(tx, actor, userId)`: sets `disabledAt` (keeps an earlier value) and
  deletes all sessions. `NOT_FOUND` for an unknown user.
- `updateDisplayName(tx, actor, userId, name)`: sets `user.name` (header/menu
  name) when HR renames an employee; never changes the username. The name
  is trimmed (inner whitespace collapsed), required, max 200 characters, no
  control characters (`VALIDATION`, field `name`). `NOT_FOUND` for an
  unknown user.

All of them write with the caller's `tx`, so they roll back with it, and each
writes one audit entry (`actor` = who made the change, null for the system)
through the same `tx`. Never log
`temporaryPassword`.

`setInitialPassword(tx, actor, userId, password)` (not part of `AccountAdminApi`) is
used only by `npm run create-admin`: it checks the password policy, writes an
argon2id hash and clears `mustChangePassword`.

## Security behaviour

- **Hashing**: argon2id (`@node-rs/argon2`, m = 19 MiB, t = 2, p = 1) for
  every hash. Verify accepts argon2id only; any other stored format never
  matches.
- **Disabled / terminated**: `hooks.before` on `/sign-in/username` rejects
  them with the same 401 and message as a wrong password, after spending an
  argon2 hash so timing matches.
- **Endpoints**: only `/sign-in/username`, `/sign-out`, `/get-session`,
  `/ok`, `/error` are served (allowlist in `route-handler.ts`, plus
  `disabledPaths`). No sign-up, email sign-in, update-user, password reset
  or account linking over HTTP. All `user.additionalFields` are
  `input: false`.
- **Rate limits on `/sign-in/username`** (HTTP only; client IP =
  `X-Forwarded-For`, which Caddy overwrites, docs/platform/deployment.md):
  - **per username + IP: 10 failures per 60 s**
    (`login-limiter.ts`, enforced in the sign-in hooks). A success clears
    it. One person mistyping locks only themselves, not colleagues behind
    the same office NAT address, and failures from elsewhere don't lock
    the account for everyone.
  - **per IP: 50 attempts per 60 s** (Better Auth built-in, enabled in
    every environment). Other endpoints: 100 per 60 s.
  - Both answer 429 (`X-Retry-After`), which the client shows as "Too many
    attempts, try again shortly".
  - **Both are in-memory, per process. That is only correct for the single
    v1 container.** With more than one instance, move both to shared
    storage (Better Auth `storage: "database"` and a DB-backed failure
    counter).
- **Sessions**: database-backed, cookie cache off, 7-day expiry refreshed
  daily, cookies `Secure` when `BETTER_AUTH_URL` is https.
- **Forced password change**: enforced server-side in
  `requireSession`/`requireRole` (FORBIDDEN / redirect) unless the caller
  passes `allowPendingPasswordChange` (only `changePassword` and `signOut`).
  `proxy.ts` also redirects page loads to `/change-password` using the
  `hr.must_change_password` hint cookie set at sign-in; it is only a hint
  (no DB access in the proxy), so removing it gains nothing.
- **Proxy** (`src/proxy.ts`): anonymous GET/HEAD of a protected page →
  `/login?callbackUrl=…`. Never the authorization boundary.
- **Times**: everything is UTC on the server; `Session.expires` is an ISO
  UTC string. Format it in the viewer's browser if it is ever shown.

## Security headers (src/proxy.ts, security-headers.ts)

Every request the proxy matches (all routes except `_next/static`,
`_next/image`, `favicon.ico` and files with an extension) gets these
headers, on normal responses and on the proxy's redirects:

| Header                       | Value                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Content-Security-Policy`    | `default-src 'self'; script-src 'self' 'nonce-<per request>' 'strict-dynamic'` (+ `'unsafe-eval'` only under `next dev`)`; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'` (+ `upgrade-insecure-requests` in production over https) |
| `Strict-Transport-Security`  | `max-age=31536000; includeSubDomains`, production over https only                                                                                                                                                                                                                                                                                                      |
| `X-Content-Type-Options`     | `nosniff`                                                                                                                                                                                                                                                                                                                                                              |
| `Referrer-Policy`            | `strict-origin-when-cross-origin`                                                                                                                                                                                                                                                                                                                                      |
| `Permissions-Policy`         | `camera=(), microphone=(), geolocation=()`                                                                                                                                                                                                                                                                                                                             |
| `Cross-Origin-Opener-Policy` | `same-origin`                                                                                                                                                                                                                                                                                                                                                          |

How the nonce works (Next 16 CSP guide): the proxy puts the CSP on the
forwarded request too; Next.js reads the nonce from it and adds it to its
own scripts.

**Nonce request header: `x-nonce`** (constant `NONCE_HEADER` in
`@/auth/security-headers`). The proxy sets it on every matched request and
overwrites any client-sent value. Hand-written inline scripts read it in a
Server Component, preferably with the helper:

```ts
import { getCspNonce } from "@/auth/csp-nonce"; // = (await headers()).get("x-nonce") ?? undefined
const nonce = await getCspNonce();
```

Reading it also makes the page dynamic, as nonces require.

- **Scripts are nonce-only.** Any `<script>` without the nonce is blocked.
- **Styles allow `'unsafe-inline'`** (no nonce in `style-src`, since a
  nonce would make browsers ignore `'unsafe-inline'`): sonner injects a
  `<style>` element at runtime without a nonce, and React/shadcn use inline
  `style` attributes, which can't carry one.

**Required Frontend change** (must land together with this; until then the
theme no-flash script is blocked and the prerendered `/` and `/_not-found`
pages lose all their scripts). In `web/src/app/layout.tsx`:

```diff
+import { getCspNonce } from "@/auth/csp-nonce";
 import { THEME_INIT_SCRIPT } from "@/components/shell/theme-script";
 …
-export default function RootLayout({ children }: LayoutProps<"/">) {
+export default async function RootLayout({ children }: LayoutProps<"/">) {
+  const nonce = await getCspNonce();
   return (
 …
-        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
+        <script
+          nonce={nonce}
+          dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }}
+        />
```

Reading headers in the root layout makes every page dynamic (nonces can't
be prerendered; `cacheComponents` is already off). Verified with
`next build` + `next start`: with the change, every `<script>` on `/login`,
a 404 page and `/forbidden` carries the response's nonce. Without it,
`/login` has one blocked script (the theme script) and the static 404 page
has all 13 blocked.

**Caddy overlap** (docker/caddy/Caddyfile): Caddy also sets
`Strict-Transport-Security`, `X-Content-Type-Options` and `Referrer-Policy`
with the **same values**. Its `header` block is deferred (it contains a
`-Server` deletion), so Caddy's values replace ours: no duplicates, no
conflict. Caddy sets no CSP, Permissions-Policy or COOP, so those come only
from the app. No Caddyfile change is required. Optional for Platform:
static assets under `_next/static` bypass the proxy, so outside Caddy
(e.g. `next start` locally) they get no `nosniff`; adding it via
`next.config.ts` `headers()` would cover that.

## Tests

- Unit (no DB): `src/auth/*.test.ts`, `src/proxy.test.ts`.
- Integration (real Postgres): `tests/integration/auth/`. Needs a migrated
  throwaway database: the tests TRUNCATE the auth and employee tables.

```bash
DATABASE_URL=postgresql://…/hr_web_test BETTER_AUTH_SECRET=<32+ chars> \
BETTER_AUTH_URL=http://localhost:3000 npm run test:integration
```
