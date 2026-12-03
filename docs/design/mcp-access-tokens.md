# Design spec: AI assistant access (MCP) and personal access tokens

Status: aligned with ADR-0010 (MCP server v1) and the contracts in
`web/src/contracts/mcp.ts`; awaiting frontend feasibility sign-off.

Fixed inputs (from the owner and ADR-0010, not reopened here):

- **Two-level switch.** Env `MCP_ENABLED` (default `false`) is the hard gate.
  While it is off, MCP does not exist in the UI. When it is on, HR admins get
  an in-app on/off switch (org setting, default off, audit-logged).
  `McpStatus` = `{ available, enabled, active }`.
- **Turning MCP off at either level does not revoke tokens.** Unrevoked,
  unexpired tokens work again when it is turned back on; the expiry clock
  keeps running.
- **Tokens:** `hrm_pat_<id>_<secret>`, shown once, stored hashed. Expiry is
  required: 7, 30 or 90 days (default and maximum). No non-expiring tokens.
  Name 1–100 characters. At most **10 active** (unrevoked, unexpired) tokens
  per user. Revoked and expired tokens stay listed for 90 days.
- **Scopes:** exactly one of `read` or `read_write`, plus optional `pii`.
  Defaults are `read` without `pii`.
- **HR admins** can list every user's tokens (name, owner, scopes, created,
  last used, expiry; never the secret) and revoke any of them; that revoke is
  audit-logged. Nobody creates tokens for another user.
- Tokens are revoked automatically when a user is terminated (login disabled)
  and when HR issues them a temporary password. While a user must change their
  password, their tokens are refused; after the change they work again.
- Data the assistant reads leaves the system to the assistant vendor, and the
  UI says so.

In the UI the feature is called **AI assistant access** and tokens are
**access tokens**. "MCP" appears only in technical help text and the config
snippets, because most HR users will not know the term.

## 1. Problem, users, jobs

| User | Job | Success looks like |
|---|---|---|
| Employee | "Let my assistant check my leave and profile for me." | Creates a read-only token in under a minute, pastes the config, it works. |
| HR admin | "Ask my assistant to summarise pending leave requests or find people in a department." | Creates a token with the scope they need and understands what leaves the network. |
| HR admin, as owner of the setting | "Decide whether our organisation allows this at all, and switch it off fast if something goes wrong." | Sees the state, turns it on or off in one place, and sees every token in use. |
| Anyone | "I lost my laptop / pasted the token somewhere." | Finds the token by name and revokes it in two clicks. |
| HR admin | "Someone's token leaked." | Finds it in the all-tokens list by owner and revokes it. |

## 2. Entry points, navigation and gating

| | env off (`available` false) | env on, switched off (`enabled` false) | env on, switched on (`active`) |
|---|---|---|---|
| User menu item, My profile button | hidden | shown | shown |
| `/profile/access-tokens` (list) | 404 | shown, W5 alert, no Create | shown (W1/W2) |
| `/profile/access-tokens/new` | 404 | W5 alert and link back, no form | form (W3) |
| Revoke own token | – | allowed | allowed |
| Settings nav item (HR) | hidden | shown | shown |
| `/settings/ai-access` (HR) | 404 | switch shown **Off**, all-tokens list | switch shown **On**, all-tokens list |

- **Routes:** `/profile/access-tokens` and `/profile/access-tokens/new`, both
  roles. `/settings/ai-access`, HR admin only; EMPLOYEE gets `/forbidden`.
- **User menu** (`user-menu.tsx`): item **AI assistant access**
  (`BotIcon`), between "Change password" and the theme group. Hidden in the
  `restricted` menu, like the other account items.
- **My profile** PageHeader actions: outline `ButtonLink` **AI assistant
  access** next to "Change password".
- **Breadcrumbs:** Dashboard > My profile > AI assistant access
  (> Create token); Settings > AI assistant access.
- **HR admin setting:** new nav group **Settings** in `NAV_BY_ROLE.HR_ADMIN`
  (`nav-config.ts`), placed last, directly after the **Appraisals** group
  (order: Dashboard, Employees, Notices, Leave, Appraisals, Settings). One
  item, **AI assistant access** (`BotIcon`, `/settings/ai-access`). The
  `EMPLOYEE` nav does not get the group, so it is hidden for everyone except
  HR admins. Owner decision.
- **Env gate off (W8):** nothing about the feature renders anywhere. The
  pages call `notFound()`, matching ADR-0010 ("the in-app switch and the token
  pages are not shown"). There is no "ask your operator" screen in the app;
  operators find the env var in `web/README.md`.

All visibility comes from `McpAccessService.getMcpStatus(actor)`, read on the
server per request; no client-side flag.

## 3. Token list (`/profile/access-tokens`)

### W1. List, with tokens

```
Dashboard > My profile > AI assistant access
AI assistant access                                     [+ Create token]
Connect an AI assistant to the HR system using a personal access token.
The assistant can see and do only what you can.
3 of 10 active tokens
+-----------------------------------------------------------------------------------+
| Name         Token              Access          Created     Last used   Expires     Status                 |
|-----------------------------------------------------------------------------------|
| Work laptop  hrm_pat_k3x9q2mf   Read and write  12 Nov 2026 2 hours ago 10 Feb 2027 [Active]      [Revoke] |
|                                 [Personal details]                                 |
| Claude Code  hrm_pat_7wd2mz4a   Read only       3 Sep 2026  Never       2 Dec 2026  [Expires today] [Revoke] |
| Old laptop   hrm_pat_p0r8tq3c   Read only       1 Jun 2026  4 Aug 2026  30 Aug 2026 [Expired]            |
| Test         hrm_pat_b5nn6e2x   Read only       2 Oct 2026  Never       31 Dec 2026 [Revoked 5 Oct 2026] |
+-----------------------------------------------------------------------------------+
Tokens expire automatically. Revoke any token you no longer use. Revoked and
expired tokens are listed for 90 days.
```

Columns:

| Column | Content |
|---|---|
| Name | Token name, as entered. |
| Token | `displayPrefix` in monospace (`hrm_pat_<id>`). Identifies the token without revealing it; matches the start of the value in the user's config. |
| Access | "Read only" or "Read and write". If `grant.pii`, a second line with a `StatusPill` (tone `warning`) **Personal details**. |
| Created | Date (`CalendarDate`). |
| Last used | Relative time via `LocalTime` ("2 hours ago"); exact timestamp in `title` and sr-only text. "Never" if null. The server updates it at most every 5 minutes, so the footer needs no precision note. |
| Expires | Date. |
| Status | `StatusPill`: **Active** (`success`); **Expires in {n} days** (`warning`) when 7 days or fewer remain; **Expires today** (`warning`); **Expired** (`neutral`); **Revoked {date}** (`neutral`). Revoked wins over Expired. |
| Actions | Active rows only: outline small **Revoke** (W4). Expired and revoked rows have no action. |

- **Cap counter:** "{n} of 10 active tokens" under the description
  (`text-muted-foreground`, from `MAX_ACTIVE_ACCESS_TOKENS`). Counts rows
  that are neither revoked nor expired.
- **At the cap:** the header **Create token** button is disabled and the
  counter line becomes "10 of 10 active tokens. Revoke one to create another."
  (linked via `aria-describedby` to the button). The server's `CONFLICT` is
  still handled on the form (§6) for races.
- **Sorting:** active first, by expiry soonest; then expired and revoked, most
  recent first. The server returns at most 10 active plus 90 days of
  inactive ones, so no pagination.
- No delete or "Remove" action: the API keeps rows for audit and drops them
  from the list after 90 days.
- If HR revoked the token, or it was revoked by a password reset or
  termination, the row just shows **Revoked {date}**; the summary has no
  "revoked by" field.

### W2. List, empty

```
AI assistant access                                     [+ Create token]
(description as W1)
0 of 10 active tokens
+------------------------------------------------------------------------+
|                          (key icon)                                    |
|                     No access tokens yet                               |
|   Create a token to connect an AI assistant, such as Claude Code, to   |
|   your HR account.                                                     |
|                        [Create token]                                  |
+------------------------------------------------------------------------+
```

`EmptyState` with `KeyRoundIcon`; the action duplicates the header button.

## 4. Create-token flow (`/profile/access-tokens/new`)

One page, two states: the form (W3a) and, after success, the one-time reveal
(W3b). The reveal replaces the form in place; the URL does not change and the
token is never put in a URL, toast or browser history. Reloading or leaving
the page loses it for good.

Visiting the page at the cap shows the form with the cap alert (§6) already
shown and the submit button disabled.

### W3a. Form

Centred, `max-w-lg`, like Change password.

```
Dashboard > My profile > AI assistant access > Create token
Create access token
+------------------------------------------------------------+
| Token name                                                 |
| [ Work laptop                                    ]         |
| So you can recognise it later, e.g. "Work laptop" or       |
| "Claude Code".                                             |
|                                                            |
| Access                                                     |
|  (o) Read only                                             |
|      The assistant can look things up but can't change     |
|      anything.                                             |
|  ( ) Read and write                                        |
|      The assistant can also apply for leave for you.       |
|      (HR admin: ...apply for leave and approve or reject   |
|      leave requests.)                                      |
|  +------------------------------------------------------+  |
|  | (!) Only when Read and write is selected:            |  |
|  | The assistant can act without asking you. Text it    |  |
|  | reads, such as a leave reason, could trick it into   |  |
|  | an action you didn't intend.                         |  |
|  +------------------------------------------------------+  |
|                                                            |
| Expires after                                              |
|  [ 90 days (2 Mar 2027)                          v]        |
|                                                            |
| [ ] Include personal details                               |
|     Lets the assistant read date of birth, contact number, |
|     gender and marital status, and leave reasons, on the   |
|     records you can already see, including your own.       |
|     Leave this off unless you need it.                     |
|     [ ] I understand these details will be sent to my      |
|         assistant's provider.   (only when ticked above)   |
|                                                            |
| +--------------------------------------------------------+ |
| | (!) Your data will leave this system                   | |
| | Anything the assistant reads through this token is     | |
| | sent to the company that runs the assistant (for       | |
| | example Anthropic for Claude) and handled under their  | |
| | terms, not ours. Only connect assistants your          | |
| | organisation allows.                                   | |
| +--------------------------------------------------------+ |
|                                                            |
| [Create token]   [Cancel]                                  |
+------------------------------------------------------------+
```

- **Name:** required, 1–100 characters (`ACCESS_TOKEN_NAME_MAX`), trimmed.
  Names need not be unique; the token prefix tells duplicates apart.
- **Access:** `RadioGroupField`, default **Read only** (`read`). The "Read and
  write" hint is per role and matches ADR-0010 exactly: EMPLOYEE gets
  `request_leave`; HR_ADMIN gets `request_leave` and `decide_leave`. Nothing
  else is writable in v1, so the hint must not say "editing employee records".
- **Write warning:** inline `Alert` (warning styling) under the radio group,
  shown only while "Read and write" is selected (ADR-0010 §3, §10).
- **Expires after:** `SelectField` (native select). Options exactly 7, 30 and
  90 days, from `ACCESS_TOKEN_EXPIRY_DAYS`; default 90. Each label shows the
  resulting date. No other options.
- **Include personal details:** checkbox, default off. The hint lists the
  four `MCP_PII_FIELDS` plus leave reasons (`MCP_LEAVE_PII_FIELDS`; owner
  decision: a leave reason is personal data) and says the scope only covers
  records the user can already see (own record and own leave for an
  employee; any employee and any leave request for an HR admin), so it grants
  no extra access. Without it, the assistant gets no leave reasons at all,
  not even the user's own (ADR-0010 §7). Ticking it reveals a nested **required**
  acknowledgement checkbox (ADR-0010 §7); submit fails with a field error if
  `pii` is on and the acknowledgement is off. Unticking hides and clears it.
- **Egress alert:** always shown, not dismissible. `Alert` with
  `border-warning/40 bg-warning/5` and `TriangleAlertIcon`, same styling as
  the forced change-password alert.
- **Submit:** `SubmitButton`, pending label "Creating…". Cancel links back to
  the list. Calls `createMyAccessToken` with
  `{ name, access, pii, expiresInDays }`.

### W3b. One-time reveal

```
Dashboard > My profile > AI assistant access > Create token
Token created
+-------------------------------------------------------------+
| (key) Copy your token now                (warning panel)    |
| This token is shown only once. We store only a scrambled    |
| copy, so we can't show it again. If you lose it, revoke it  |
| and create a new one.                                       |
|                                                             |
| ACCESS TOKEN                                                |
| [ hrm_pat_k3x9q2mf_Qv3...........................x7Zp ] [Copy] |
|                                                             |
| Work laptop · Read and write · Personal details ·           |
| Expires 2 Mar 2027                                          |
+-------------------------------------------------------------+
| Connect your assistant                                      |
| [Any MCP client] [Claude Code]          (tabs)              |
|                                                             |
| --- Any MCP client (default tab) ---                        |
| Use these in your assistant's settings for a remote MCP     |
| server (Streamable HTTP).                                   |
| Server URL                                                  |
| [ https://hr.example.com/api/mcp                ] [Copy]    |
| Header                                                      |
| [ Authorization: Bearer hrm_pat_k3x9q2mf_Qv3…x7Zp ] [Copy]  |
| Your assistant must support remote MCP servers over HTTP    |
| with a custom Authorization header.                         |
|                                                             |
| --- Claude Code ---                                         |
| Run this in a terminal:                                     |
| +--------------------------------------------------------+ |
| | claude mcp add --transport http hr-system \            | |
| |   https://hr.example.com/api/mcp \                     | |
| |   --header "Authorization: Bearer hrm_pat_k3x9…x7Zp"   | |
| +--------------------------------------------------------+ |
|                                                  [Copy]     |
| Or add this to .mcp.json:                                   |
| +--------------------------------------------------------+ |
| | {                                                      | |
| |   "mcpServers": {                                      | |
| |     "hr-system": {                                     | |
| |       "type": "http",                                  | |
| |       "url": "https://hr.example.com/api/mcp",         | |
| |       "headers": {                                     | |
| |         "Authorization": "Bearer hrm_pat_k3x9…x7Zp"    | |
| |       }                                                | |
| |     }                                                  | |
| |   }                                                    | |
| | }                                                      | |
| +--------------------------------------------------------+ |
|                                                  [Copy]     |
| Keep this file out of version control: it contains your     |
| token.                                                      |
+-------------------------------------------------------------+
| [Done]                                                      |
+-------------------------------------------------------------+
```

- **Token value:** the full `CreatedAccessToken.secret`
  (`hrm_pat_<8-char id>_<43-char secret>`), shown in full in the box
  (abbreviated above only for the wireframe). It uses the `CopyValue` pattern
  from `CredentialsPanel` (code box with `select-all`, icon button,
  `navigator.clipboard.writeText`). If the Clipboard API is unavailable or
  rejects, the button shows the error copy (§6) and the text stays selectable.
- **Endpoint:** `{app origin}` + `MCP_ENDPOINT_PATH` (`/api/mcp`), built on
  the server from the configured app URL, never hard-coded. Transport is
  Streamable HTTP, `POST`, `Authorization: Bearer` header only (no query
  string or cookie).
- **Clients (ADR-0010 §13):** only clients that speak Streamable HTTP
  natively and accept a custom `Authorization` header. The generic
  **Any MCP client** tab comes first, as in the README. The **Claude Code**
  tab ships only if Platform's check of Claude Code's current docs confirms
  the command and `.mcp.json` shape above; otherwise only the generic tab
  ships. **No Claude Desktop tab** (its remote connectors need OAuth, which
  v1 doesn't offer) and **no stdio bridge** such as `mcp-remote` anywhere in
  the UI.
- The server name `hr-system` in the snippets is a placeholder; PM may want
  the product name.
- **Done** returns to the list with a toast "Token created". If the user
  never pressed any Copy button, Done first opens W3c. The browser
  `beforeunload` prompt is also set while the reveal is shown and nothing was
  copied.

### W3c. Leaving without copying

```
+------------------------------------------+
| Leave without copying the token?         |
| You won't be able to see it again. You   |
| can revoke it and create a new one.      |
|          [Stay and copy] [Leave anyway]  |
+------------------------------------------+
```

Default focus on "Stay and copy".

## 5. Revoke, stopped tokens, switched-off states

### W4. Revoke confirmation (`ConfirmActionDialog`, destructive)

```
+------------------------------------------+
| Revoke "Work laptop"?                    |
| Any assistant using this token loses     |
| access straight away. This can't be      |
| undone; you'd need to create a new token.|
|              [Cancel] [Revoke token]     |
+------------------------------------------+
```

Calls `revokeMyAccessToken`. Success toast "Token revoked". The row stays,
now with **Revoked {date}** and no action; focus moves to the next active
row's Revoke button, or to "Create token" if none is left. The cap counter
updates. Revoke is idempotent, so a token revoked elsewhere (by HR, another
tab) just refreshes the row with the "already revoked" note (§6).

### When a token stops working (what the user sees vs. the assistant)

The assistant gets HTTP errors from ADR-0010 §4 (`MCP_HTTP_ERRORS`). The
user diagnoses from the token list.

| Cause | Assistant receives | Token list shows |
|---|---|---|
| Expired | 401 `invalid_token` "The access token is missing, invalid, expired or revoked." | **Expired** |
| Revoked (by the user, by HR, by an HR password reset, or on termination) | 401 `invalid_token` (same text) | **Revoked {date}** |
| User must change password | 403 `password_change_required` "Sign in to the HR system and change your password to continue." | **Active** (works again after the change) |
| MCP switched off in-app or env gate off | 404, plain "Not Found" | W5 alert (in-app off) or nothing (env off) |
| Rate limited (60/min per token, 10 writes/min) | 429 `rate_limited` "Too many requests. Try again later." | – |
| Action not allowed by role or a read-only token | tool error `FORBIDDEN` "You do not have permission to do that." / "This token is read-only." | – |

The 401 text is the same for every cause on purpose, so the help text in the
UI should point people to the list: the list footer (W1) is enough, no extra
help page in v1.

### W5. Switched off in-app (env on, `enabled` false), token pages

```
AI assistant access
+------------------------------------------------------------------------+
| (i) AI assistant access is turned off                                  |
| Your organisation has turned off AI assistant access, so tokens can't  |
| be created or used right now. Your tokens are kept and work again if   |
| it's turned back on, unless they've expired. Ask your HR administrator |
| if you need it.                                                        |
+------------------------------------------------------------------------+
{n} of 10 active tokens
(if tokens exist: the W1 table, Revoke still available)
(if none: nothing else)
```

- "Create token" is not rendered (not disabled-and-unexplained).
  `/profile/access-tokens/new` shows the same alert and a link back to the
  list.
- For HR admins the last sentence is replaced by a link: "Turn it on in
  Settings > AI assistant access."
- Expiry keeps running while off; the Status pills say so implicitly.

### W8. Env gate off (`available` false)

No wireframe: nothing renders. Menu item, My profile button and Settings nav
group are absent; all three routes return the standard 404 page. Existing
tokens are not shown anywhere until the gate is back on.

## 6. HR admin: settings and all tokens (`/settings/ai-access`)

One page, two cards: the switch (W7) and the all-tokens list (W6). Only
reachable when `available` is true; EMPLOYEE gets `/forbidden`.

### W7. Switch

```
Settings > AI assistant access
AI assistant access
+------------------------------------------------------------------------+
| Organisation access                                   [Off]            |
| AI assistant access is turned off. No one can connect an assistant or  |
| create tokens. Existing tokens are kept.                               |
|                                                        [Turn on]       |
|                                                                        |
| What turning it on means                                               |
| - Each person can create their own access token and connect an AI      |
|   assistant.                                                           |
| - An assistant can see and do only what that person can.               |
| - Data the assistant reads is sent to the company that runs it and     |
|   leaves your network. Personal details are only shared if the person  |
|   ticks "Include personal details" on their token.                     |
| - Every change to this setting is recorded in the audit log.           |
+------------------------------------------------------------------------+
```

On: pill **On** (`success`), text "AI assistant access is turned on. People
can create tokens under My profile and connect assistants.", button
**Turn off** (outline, destructive text). Default state is Off.

The control is a button plus `StatusPill`, not a bare switch, because each
change goes through a confirmation dialog and an audit entry. Calls
`setMcpEnabled`; on success, toast and the page re-reads `McpStatus`.

```
+------------------------------------------------+
| Turn on AI assistant access?                   |
| Everyone in your organisation will be able to  |
| connect AI assistants to their HR account.     |
| Data those assistants read leaves your network |
| and is handled by the assistant's provider     |
| under their terms. Existing unexpired tokens   |
| start working again.                           |
|          [Cancel] [Turn on]                    |
+------------------------------------------------+

+------------------------------------------------+
| Turn off AI assistant access?                  |
| Every assistant loses access straight away and |
| no one can create new tokens. Tokens aren't    |
| revoked: they work again if you turn this back |
| on, unless they've expired. To cut off a token |
| for good, revoke it below.                     |
|          [Cancel] [Turn off] (destructive)     |
+------------------------------------------------+
```

### W6. All access tokens (HR admin)

```
All access tokens
Everyone's tokens, including yours. You can revoke any of them; you can't
see or create token values.
[ Filter by owner or token name ]   Show: [Active v]  (Active / All)
+-----------------------------------------------------------------------------------------+
| Owner              Name         Token             Access          Created     Last used    Expires     Status    |
|-----------------------------------------------------------------------------------------|
| Ana Silva (E0042)  Work laptop  hrm_pat_k3x9q2mf  Read and write  12 Nov 2026 2 hours ago  10 Feb 2027 [Active]  [Revoke] |
|                                                   [Personal details]                    |
| Raj Patel (E0107)  Claude Code  hrm_pat_7wd2mz4a  Read only       3 Sep 2026  Never        2 Dec 2026  [Expires today] [Revoke] |
+-----------------------------------------------------------------------------------------+
```

- Data: `listAllAccessTokens` (`AdminAccessTokenSummary[]`). Owner shows
  `displayName`, with the employee number in brackets when `employee` is
  set, linked to `/employees/[id]`; users with no employee show
  `displayName` (`username`).
- Same columns, pills and sorting as W1, plus Owner first. Never shows a
  secret or hash (the API has neither).
- **Show:** Active (default) or All (adds revoked and expired from the last
  90 days). Filter is client-side text match on owner and token name. No
  pagination in v1 (10 active per user, bounded inactive window).
- Works while switched off in-app, so HR can clean up before turning it back
  on.
- **Revoke** opens:

```
+------------------------------------------------+
| Revoke Ana Silva's token "Work laptop"?        |
| Any assistant using it loses access straight   |
| away. Ana can create a new one. This is        |
| recorded in the audit log.                     |
|              [Cancel] [Revoke token]           |
+------------------------------------------------+
```

  Calls `revokeAnyAccessToken`. For the admin's own tokens the dialog uses
  the W4 copy. Success toast "Token revoked"; the row updates in place
  (stays under "All", leaves "Active").
- Empty states: Active filter with none, "No active tokens."; All with none,
  "No one has created an access token yet."

## 7. Copy

### Labels and actions

| Key | Copy |
|---|---|
| Feature name (nav, menu, page title) | AI assistant access |
| List description | Connect an AI assistant to the HR system using a personal access token. The assistant can see and do only what you can. |
| Cap counter | {n} of 10 active tokens |
| Cap reached | 10 of 10 active tokens. Revoke one to create another. |
| List footer | Tokens expire automatically. Revoke any token you no longer use. Revoked and expired tokens are listed for 90 days. |
| Create button | Create token |
| Column headers | Name · Token · Access · Created · Last used · Expires · Status (HR list adds Owner first) |
| Access values | Read only / Read and write |
| PII pill | Personal details |
| Last used, never | Never |
| Status pills | Active / Expires in {n} days / Expires today / Expired / Revoked {date} |
| Row action | Revoke |
| Row action aria-label | Revoke token {name} (HR list: Revoke {owner}'s token {name}) |
| Create page title | Create access token |
| Name label / hint | Token name / So you can recognise it later, e.g. "Work laptop" or "Claude Code". |
| Access label | Access |
| Read only hint | The assistant can look things up but can't change anything. |
| Read and write hint (employee) | The assistant can also apply for leave for you. |
| Read and write hint (HR admin) | The assistant can also apply for leave for you and approve or reject leave requests. |
| Write warning | The assistant can act without asking you. Text it reads, such as a leave reason, could trick it into an action you didn't intend. |
| Expiry label | Expires after |
| Expiry options | 7 days ({date}) / 30 days ({date}) / 90 days ({date}) |
| PII checkbox / hint | Include personal details / Lets the assistant read date of birth, contact number, gender and marital status, and leave reasons, on the records you can already see, including your own. Leave this off unless you need it. |
| PII acknowledgement | I understand these details will be sent to my assistant's provider. |
| Egress alert title | Your data will leave this system |
| Egress alert body | Anything the assistant reads through this token is sent to the company that runs the assistant (for example Anthropic for Claude) and handled under their terms, not ours. Only connect assistants your organisation allows. |
| Submit / pending | Create token / Creating… |
| Cancel | Cancel |
| Reveal page title | Token created |
| Reveal panel heading | Copy your token now |
| Reveal panel body | This token is shown only once. We store only a scrambled copy, so we can't show it again. If you lose it, revoke it and create a new one. |
| Token label | Access token |
| Copy button aria-label | Copy access token / Access token copied |
| Token summary | {name} · {Read only / Read and write} · Personal details (if granted) · Expires {date} |
| Connect heading | Connect your assistant |
| Tabs | Any MCP client / Claude Code |
| Generic intro | Use these in your assistant's settings for a remote MCP server (Streamable HTTP). |
| Generic labels | Server URL / Header |
| Generic note | Your assistant must support remote MCP servers over HTTP with a custom Authorization header. |
| Claude Code, command intro | Run this in a terminal: |
| Claude Code, file intro | Or add this to .mcp.json: |
| Snippet copy aria-labels | Copy server URL / Copy header / Copy terminal command / Copy .mcp.json snippet |
| Snippet copied | Copied |
| Snippet warning | Keep this file out of version control: it contains your token. |
| Done | Done |
| Leave dialog | Leave without copying the token? / You won't be able to see it again. You can revoke it and create a new one. / Stay and copy / Leave anyway |
| Revoke dialog (own) | Revoke "{name}"? / Any assistant using this token loses access straight away. This can't be undone; you'd need to create a new token. / Cancel / Revoke token / pending: Revoking… |
| Revoke dialog (HR, someone else's) | Revoke {owner}'s token "{name}"? / Any assistant using it loses access straight away. {owner first name} can create a new one. This is recorded in the audit log. / Cancel / Revoke token / pending: Revoking… |
| Toasts | Token created / Token revoked |
| Empty title / body | No access tokens yet / Create a token to connect an AI assistant, such as Claude Code, to your HR account. |
| Switched-off alert | AI assistant access is turned off / Your organisation has turned off AI assistant access, so tokens can't be created or used right now. Your tokens are kept and work again if it's turned back on, unless they've expired. Ask your HR administrator if you need it. |
| Switched-off alert, HR admin | …unless they've expired. Turn it on in Settings > AI assistant access. |
| Settings card title | Organisation access |
| Settings status | On / Off |
| Settings, off | AI assistant access is turned off. No one can connect an assistant or create tokens. Existing tokens are kept. |
| Settings, on | AI assistant access is turned on. People can create tokens under My profile and connect assistants. |
| Settings buttons | Turn on / Turn off |
| Settings, explainer heading | What turning it on means |
| Settings, explainer bullets | Each person can create their own access token and connect an AI assistant. / An assistant can see and do only what that person can. / Data the assistant reads is sent to the company that runs it and leaves your network. Personal details are only shared if the person ticks "Include personal details" on their token. / Every change to this setting is recorded in the audit log. |
| Turn on dialog | Turn on AI assistant access? / Everyone in your organisation will be able to connect AI assistants to their HR account. Data those assistants read leaves your network and is handled by the assistant's provider under their terms. Existing unexpired tokens start working again. / Cancel / Turn on / pending: Turning on… |
| Turn off dialog | Turn off AI assistant access? / Every assistant loses access straight away and no one can create new tokens. Tokens aren't revoked: they work again if you turn this back on, unless they've expired. To cut off a token for good, revoke it below. / Cancel / Turn off / pending: Turning off… |
| Toasts (settings) | AI assistant access turned on / AI assistant access turned off |
| All tokens heading / intro | All access tokens / Everyone's tokens, including yours. You can revoke any of them; you can't see or create token values. |
| All tokens filter / show | Filter by owner or token name / Show: Active, All |
| All tokens empty | No active tokens. / No one has created an access token yet. |

### Errors

| Case | Server result | Where | Copy |
|---|---|---|---|
| Name empty | `VALIDATION` | Name field | Enter a name for this token. |
| Name too long | `VALIDATION` | Name field | Use 100 characters or fewer. |
| PII without acknowledgement | client/`VALIDATION` | Acknowledgement checkbox | Confirm that you understand before including personal details. |
| Token cap reached | `CONFLICT` | Form alert | You already have 10 active tokens. Revoke one first. (Server message, shown as is, with a link to the list.) |
| Switched off while on the form | `FORBIDDEN` | Form alert | AI assistant access was turned off, so this token wasn't created. |
| Create failed (other) | `INTERNAL` | Form alert | The token couldn't be created. Try again. (Plus error digest pattern.) |
| Copy failed | – | Next to the Copy button, `role="status"` | Couldn't copy. Select the text and copy it yourself. |
| Revoke failed | `INTERNAL` | Dialog alert | The token couldn't be revoked. Try again. |
| Token not found (own list, stale) | `NOT_FOUND` | Dialog alert, then list refreshes | This token no longer exists. |
| Already revoked elsewhere | ok (idempotent) | Toast, row refreshes | This token was already revoked. |
| Settings change failed | `INTERNAL` | Dialog alert | The setting couldn't be changed. Try again. |

## 8. Edge cases

| Case | Behaviour |
|---|---|
| Reload or back on the reveal | Token is gone; the page shows the empty form. The new token is in the list. |
| Double submit | Submit disabled while pending; one token only. |
| Token expires while list is open | Pill updates on next render; no live timer. The cap counter follows the same render. |
| User at 10 opens the form in two tabs | Second submit gets `CONFLICT`; form alert as §7. |
| Token revoked by HR or a password reset | Own list shows **Revoked {date}** on next load; no notification in v1. |
| Must change password | User is held on Change password; tokens show **Active** and resume after the change. |
| Terminated | Can't sign in; tokens were revoked with login disabled. HR sees them as Revoked under "All". |
| Role changes | Token rights follow the current role on the next request (role is not stored on the token). The Access column doesn't change; the list shows no per-role hint, so nothing goes stale. |
| HR admin turns MCP off while someone is on the reveal | The token is already created and shown; copy still works. It won't work until turned back on. |
| Very long token name | Truncates in tables with full name in `title`; dialog titles wrap. |
| Mobile (375px) | Tables become stacked cards: name + status on top, then token prefix, access, Created / Last used / Expires as a description list, action button full width. HR cards add the owner as the first line. Snippets scroll horizontally inside their box; the page does not. Tabs stay tabs. |

## 9. Accessibility acceptance criteria

1. One `<h1>` per page (the page titles in §7). The reveal state swaps the
   `<h1>` to "Token created" and moves focus to it; the document title becomes
   "Token created".
2. On reveal, a polite live region announces "Token created. Copy it now; it's
   shown only once." The token value itself is **not** auto-announced. It sits
   in a labelled `<code>` (label "Access token", `aria-describedby` the
   one-time warning) that screen-reader users reach next in reading order.
3. The token and every snippet are selectable text (`select-all` on the token)
   so copying works without the button.
4. Copy buttons are real `<button>`s, reachable by Tab and activated by Enter
   or Space. After copying, the accessible name changes to "{label} copied"
   and a polite live region says "Copied"; the icon swaps to a check. Focus
   stays on the button.
5. Snippet tabs use the Base UI tabs pattern (arrow keys between tabs, Tab
   into the panel). Code blocks have `tabindex="0"` and an accessible name
   ("Terminal command", ".mcp.json snippet") so keyboard users can scroll them.
6. Form fields have visible labels; hints and errors are linked with
   `aria-describedby`; on a failed submit focus goes to the first invalid
   field (existing `ActionForm` behaviour).
7. Access is a radio group with a `<legend>`. The write warning appears after
   the group in reading order and is static (not a live region). The PII
   acknowledgement checkbox is announced as required, appears directly after
   its parent checkbox, and receives no automatic focus when revealed. The
   egress alert is static text and sits before the submit button.
8. The disabled "Create token" button at the cap is `aria-disabled` (still
   focusable) and described by the cap sentence, so the reason is announced.
9. Dialogs (Revoke, Leave, Turn on/off) use `ConfirmActionDialog` or
   `AlertDialog`: focus trapped, Escape cancels, focus returns to the trigger
   (or as §5 W4 after revoking). Default focus on the non-destructive button.
10. The settings status is text ("On"/"Off") next to the heading, and the
    button label states the action ("Turn on"/"Turn off"), not a bare toggle.
    After a change, a polite live region announces the toast text.
11. Tables: `sr-only` captions "Your access tokens" and "All access tokens",
    `scope="col"` headers. Row action buttons have aria-labels that include
    the token name (and owner in the HR list). Status pills always carry
    text; colour is secondary. The HR filter input has a visible label.
12. "Last used" shows the absolute date and time in sr-only text next to the
    relative label.
13. Works at 375px with no page-level horizontal scroll; touch targets ≥36px.

## 10. Component mapping (for the frontend lead)

| Wireframe | Existing components | New |
|---|---|---|
| Nav, menu | `user-menu.tsx`, `nav-config.ts`, `PageHeader` + `ButtonLink` on My profile | – |
| W1, W6 | `PageHeader`, `Card`, `Table`, `StatusPill`, `CalendarDate`, `LocalTime`, `ConfirmActionDialog`, `TextField`, `SelectField` | – |
| W2 | `EmptyState` | – |
| W3a | `ActionForm`, `TextField`, `RadioGroupField`, `SelectField`, `Alert`, `SubmitButton` | **Checkbox** (`ui/checkbox`, shared with CSV import) |
| W3b | `CredentialsPanel` styling, its `CopyValue` (extract to a shared component) | **Tabs** (`ui/tabs`, Base UI); **CodeBlock** (pre + copy button, reuses `CopyValue` logic) |
| W3c, W4, W7 dialogs | `AlertDialog`, `ConfirmActionDialog` | – |
| W5 | `Alert` | – |
| W7 | `PageHeader`, `Card`, `StatusPill`, `Button`, `/forbidden` | – |
| W8 | `notFound()` | – |

Data comes from `McpAccessService` through server actions
(`server/actions/mcp.ts`): `getMcpStatus`, `setMcpEnabled`,
`createMyAccessToken`, `listMyAccessTokens`, `revokeMyAccessToken`,
`listAllAccessTokens`, `revokeAnyAccessToken`. Constants come from
`contracts/mcp.ts` (`ACCESS_TOKEN_EXPIRY_DAYS`, `MAX_ACTIVE_ACCESS_TOKENS`,
`ACCESS_TOKEN_NAME_MAX`, `MCP_ENDPOINT_PATH`, `MCP_PII_FIELDS`); copy must not
hard-code the numbers separately.

No npm packages are proposed. Copy uses `navigator.clipboard.writeText`, as
`CredentialsPanel` already does.

## 11. Open questions

Answered by ADR-0010 and the owner, and folded in above: endpoint and token
format, Claude Desktop (not a v1 client), expiry options, write tools per
role, assistant-side errors, token cap, disable/re-enable behaviour, HR view
of all tokens, the in-app switch, and `pii` scope reach.

Closed by the owner:

1. **Leave `reason` as personal data:** yes. Reasons are withheld without the
   `pii` scope, own leave included (ADR-0010 §7); the PII hint now mentions
   leave reasons.
2. **Settings nav:** a new HR-admin-only **Settings** group after Appraisals,
   holding `/settings/ai-access` (section 2).

No questions are open.
