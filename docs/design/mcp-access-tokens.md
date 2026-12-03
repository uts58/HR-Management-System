# Design spec: AI assistant access (MCP) and personal access tokens

Status: draft for Architect alignment (MCP ADR, in progress) and frontend
feasibility sign-off. Scope is the MCP server v1 the owner approved.

Fixed inputs (not reopened here): MCP is off by default and an HR admin turns
it on for the organisation (env `MCP_ENABLED`); users create personal access
tokens (shown once, stored hashed, revocable, default 90-day expiry); scopes are
`read` or `read_write`, plus an opt-in `pii` scope; roles are `HR_ADMIN` and
`EMPLOYEE`; tokens stop working when the employee is terminated and while they
must change their password; data leaves the customer's network to the
assistant vendor the user connects, and the UI says so.

In the UI the feature is called **AI assistant access** and tokens are
**access tokens**. "MCP" appears only in technical help text and the config
snippet, because most HR users will not know the term.

## 1. Problem, users, jobs

| User | Job | Success looks like |
|---|---|---|
| Employee | "Let Claude check my leave balance and history for me." | Creates a read-only token in under a minute, pastes the config, it works. |
| HR admin | "Ask Claude to summarise pending leave requests or find people in a department." | Creates a token with the scope they need and understands what leaves the network. |
| HR admin, as owner of the setting | "Decide whether our organisation allows this at all." | Sees whether it is on, and what turning it on means, in one place. |
| Anyone | "I lost my laptop / pasted the token somewhere." | Finds the token by name and revokes it in two clicks. |

## 2. Entry points and navigation

Token management is personal, so it lives with the other personal account
pages (My profile, Change password), not in the role nav.

- **Route:** `/profile/access-tokens` (list) and `/profile/access-tokens/new`
  (create). Both roles.
- **User menu** (`user-menu.tsx`): new item **AI assistant access**
  (`BotIcon`), between "Change password" and the theme group. Shown only when
  MCP is enabled for the organisation. Hidden in the `restricted` menu, like
  the other account items.
- **My profile** PageHeader actions: outline `ButtonLink` **AI assistant
  access** next to "Change password". Same visibility rule.
- **Breadcrumbs:** Dashboard > My profile > AI assistant access
  (> Create token).
- **HR admin, organisation setting:** new HR-only route `/settings/ai-access`
  in a new last nav group **Settings** with one item **AI assistant access**
  (`BotIcon`). This is the only place the org-wide state is shown (W7). Nav
  placement is for the PM to confirm (Q6).

Direct visits to `/profile/access-tokens*` while MCP is disabled are not
blocked; they show the disabled state (W5) so a stale bookmark explains itself.

## 3. Token list (`/profile/access-tokens`)

### W1. List, with tokens

```
Dashboard > My profile > AI assistant access
AI assistant access                                     [+ Create token]
Connect an AI assistant such as Claude to the HR system using a personal
access token. The assistant can see and do only what you can.
+------------------------------------------------------------------------+
| Name            Access                  Created     Last used  Expires  |
|------------------------------------------------------------------------|
| Work laptop     Read and write          12 Nov 2026 2 hours ago 10 Feb 2027 [Revoke] |
|                 [Personal details]                                     |
| Claude Code     Read only               3 Sep 2026  Never      2 Dec 2026  [Revoke] |
|                                                    (Expires today)     |
| Old desktop     Read only               1 Jun 2026  4 Aug 2026 30 Aug 2026 [Remove] |
|                                                    (Expired)           |
+------------------------------------------------------------------------+
Tokens expire automatically. Revoke any token you no longer use.
```

Columns:

| Column | Content |
|---|---|
| Name | Token name, as entered. |
| Access | "Read only" or "Read and write". If the `pii` scope is granted, a second line with a `StatusPill` (tone `warning`) **Personal details**. |
| Created | Date (`CalendarDate`, same format as the rest of the app). |
| Last used | Relative time via `LocalTime` ("2 hours ago"); exact timestamp in `title` and the sr-only text. "Never" if unused. |
| Expires | Date. Under it a `StatusPill`: **Expires in {n} days** (tone `warning`) when 7 days or fewer remain, **Expires today** (`warning`), **Expired** (`neutral`). |
| Actions | Active: outline small **Revoke** (`ConfirmActionDialog`, W4). Expired: ghost small **Remove**, same dialog with "Remove" copy. |

Sorting: active tokens first, by expiry soonest; expired tokens last. No
pagination (Q7 asks whether there is a per-user token cap; with a cap of about
10 a plain table is enough).

Revoked tokens leave the list. Expired tokens stay until removed so the user
can see why an assistant stopped working.

### W2. List, empty

```
AI assistant access                                     [+ Create token]
(description as W1)
+------------------------------------------------------------------------+
|                          (key icon)                                    |
|                     No access tokens yet                               |
|   Create a token to connect an AI assistant such as Claude Desktop     |
|   or Claude Code to your HR account.                                   |
|                        [Create token]                                  |
+------------------------------------------------------------------------+
```

`EmptyState` with `KeyRoundIcon`; the action duplicates the header button.

## 4. Create-token flow (`/profile/access-tokens/new`)

One page, two states: the form (W3a) and, after success, the one-time reveal
(W3b). The reveal replaces the form in place; the URL does not change and the
token is never put in a URL, toast or browser history. Reloading or leaving
the page loses it for good.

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
|      The assistant can also make changes you're allowed    |
|      to make, such as applying for leave.                  |
|                                                            |
| Expires after                                              |
|  [ 90 days (2 Mar 2027)                          v]        |
|                                                            |
| [ ] Include personal details                               |
|     Lets the assistant read date of birth, contact number, |
|     gender and marital status. Leave this off unless you   |
|     need it.                                               |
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

- Name: required, 1–50 characters, trimmed. Must be unique among the user's
  tokens (proposal; server owns the rule).
- Access: `RadioGroupField`, default **Read only**. Example in the "Read and
  write" hint must match what the ADR exposes as write tools for each role
  (Q4). For HR admins the hint reads "…such as approving leave or editing
  employee records" if those tools exist.
- Expires after: `SelectField` (native select). Options: 7 days, 30 days,
  90 days (default). Each option label shows the resulting date. Whether
  longer or "no expiry" is allowed is a security call (Q3); this spec offers
  none.
- Include personal details: checkbox, default off. Needs `ui/checkbox`
  (shadcn; the CSV import spec also needs it). The hint lists exactly the four
  fields. Whether an EMPLOYEE's `pii` token covers only their own record or
  every record they can see is answered by role rules, not here; the hint
  says only what fields are covered.
- The data-egress alert is always shown (not dismissible), `Alert` with
  `border-warning/40 bg-warning/5` and `TriangleAlertIcon`, same styling as
  the forced change-password alert.
- Submit: `SubmitButton` with pending label "Creating…". Cancel is a link back
  to the list.

### W3b. One-time reveal

```
Dashboard > My profile > AI assistant access > Create token
Token created
+------------------------------------------------------------+
| (key) Copy your token now                (warning panel)    |
| This token is shown only once. We store only a scrambled    |
| copy, so we can't show it again. If you lose it, revoke it  |
| and create a new one.                                       |
|                                                             |
| ACCESS TOKEN                                                |
| [ hrm_pat_3kQ9...............................x7Zp ] [Copy]  |
|                                                             |
| Work laptop · Read and write · Personal details ·           |
| Expires 2 Mar 2027                                          |
+------------------------------------------------------------+
| Connect your assistant                                      |
| [Claude Code] [Claude Desktop]          (tabs)              |
|                                                             |
| Run this in a terminal:                                     |
| +--------------------------------------------------------+ |
| | claude mcp add --transport http hr-system \            | |
| |   https://hr.example.com/api/mcp \                     | |
| |   --header "Authorization: Bearer hrm_pat_3kQ9…x7Zp"   | |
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
| |         "Authorization": "Bearer hrm_pat_3kQ9…x7Zp"    | |
| |       }                                                | |
| |     }                                                  | |
| |   }                                                    | |
| | }                                                      | |
| +--------------------------------------------------------+ |
|                                                  [Copy]     |
| Keep this file out of version control: it contains your     |
| token.                                                      |
+------------------------------------------------------------+
| [Done]                                                      |
+------------------------------------------------------------+
```

- The token uses the `CopyValue` pattern from `CredentialsPanel` (code box
  with `select-all`, icon button, `navigator.clipboard.writeText`). No new
  dependency: the browser Clipboard API is already used there. If the
  Clipboard API is unavailable or rejects, the button shows the error copy
  (§6) and the text stays selectable.
- Snippets show the real token (shown abbreviated above) and the real server
  URL. The URL, the token prefix (`hrm_pat_` is a placeholder) and the
  transport are the Architect's; the snippet text must be updated to match
  the ADR before build (Q1).
- **Claude Desktop tab:** content depends on how the ADR expects Desktop to
  connect with a bearer token (Q2). Until that is settled, the tab shows the
  generic block: Server URL (copy) and Header `Authorization: Bearer <token>`
  (copy), with the line "Add these in your assistant's settings for remote
  MCP servers." This spec does not recommend a third-party bridge package.
- The server name `hr-system` is a placeholder; PM may want the product name.
- **Done** returns to the list with a toast "Token created". If the user
  never pressed any Copy button, Done first opens a small `AlertDialog`
  (W3c). The browser `beforeunload` prompt is also set while the reveal is
  shown and nothing was copied.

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

## 5. Revoke, expired and disabled states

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

Success toast: "Token revoked". The row leaves the list; focus moves to the
next row's action button, or to "Create token" if the list is now empty.
Expired rows use the same dialog with the Remove copy (§6).

### Expired token

Shown in the list with the **Expired** pill (W1). The assistant gets an error
from the server; its wording is the Architect's (Q5). Suggested: "This HR
system access token has expired. Create a new one under My profile > AI
assistant access."

### Account-level stops (terminated, must change password)

No UI in the HR app: a terminated user can't sign in, and a user who must
change their password is held on the change-password page. Their tokens are
unchanged in the list. After a forced password change the tokens work again
(as fixed). The assistant-side error wording is the Architect's (Q5).

### W5. MCP disabled for the organisation (token pages)

```
AI assistant access
+------------------------------------------------------------------------+
| (i) AI assistant access is turned off                                  |
| Your organisation hasn't turned on AI assistant access, so tokens      |
| can't be created or used. Ask your HR administrator if you need it.    |
+------------------------------------------------------------------------+
(if tokens exist: the W1 table, with Revoke/Remove still available)
(if none: nothing else)
```

- "Create token" is not rendered (not disabled-and-unexplained).
  `/profile/access-tokens/new` shows the same alert and a link back.
- For HR admins the alert's last sentence is replaced by a link: "Turn it on
  in Settings > AI assistant access."
- Whether existing tokens survive a disable and work again on re-enable is
  the Architect's (Q8). This screen keeps them listed and revocable either way.

### W6. What HR admins see about other people's tokens

Not decided here (Q9). This spec designs only the personal list. If the
owner decides admins can see or revoke others' tokens, the expected home is a
tab or section on the employee detail page (`/employees/[id]`), reusing the
W1 table without the Create button and with the W4 dialog worded "Revoke
{name}'s token "{token}"?". No wireframe until decided.

### W7. Organisation setting (`/settings/ai-access`, HR admin only)

Two variants, depending on the ADR (Q10).

**W7a. Env-only (no in-app toggle).** Read-only status.

```
Settings > AI assistant access
AI assistant access
+------------------------------------------------------------------------+
| Status   [Off]                                                         |
| AI assistant access is turned off. It's controlled by the server       |
| setting MCP_ENABLED. Ask whoever runs your HR system to change it.     |
|                                                                        |
| What turning it on means                                               |
| - Each person can create their own access token and connect an AI      |
|   assistant such as Claude.                                            |
| - An assistant can see and do only what that person can.               |
| - Data the assistant reads is sent to the company that runs it and     |
|   leaves your network. Personal details are only shared if the person  |
|   ticks "Include personal details" on their token.                     |
+------------------------------------------------------------------------+
```

When on: Status pill **On** (`success`), and the sentence becomes "AI
assistant access is turned on. Everyone can create tokens under My profile."

**W7b. In-app toggle (if the ADR adds one).** Same card, plus a button
**Turn on** / **Turn off**, each behind a `ConfirmActionDialog`:

```
+------------------------------------------------+
| Turn on AI assistant access?                   |
| Everyone in your organisation will be able to  |
| connect AI assistants to their HR account.     |
| Data those assistants read leaves your network |
| and is handled by the assistant's provider     |
| under their terms.                             |
|          [Cancel] [Turn on]                    |
+------------------------------------------------+

+------------------------------------------------+
| Turn off AI assistant access?                  |
| All access tokens stop working straight away.  |
| People can't create new ones until it's turned |
| back on.                                       |
|          [Cancel] [Turn off] (destructive)     |
+------------------------------------------------+
```

If the env var and an in-app toggle both exist, the screen shows which one
wins (for example "Turned off by the server setting MCP_ENABLED; this switch
has no effect"); exact rule from the ADR.

EMPLOYEE users visiting `/settings/ai-access` get `/forbidden`.

## 6. Copy

### Labels and actions

| Key | Copy |
|---|---|
| Feature name (nav, menu, page title) | AI assistant access |
| List description | Connect an AI assistant such as Claude to the HR system using a personal access token. The assistant can see and do only what you can. |
| List footer | Tokens expire automatically. Revoke any token you no longer use. |
| Create button | Create token |
| Column headers | Name · Access · Created · Last used · Expires |
| Access values | Read only / Read and write |
| PII pill | Personal details |
| Last used, never | Never |
| Expiry pills | Expires in {n} days / Expires today / Expired |
| Row actions | Revoke / Remove |
| Row action aria-label | Revoke token {name} / Remove expired token {name} |
| Create page title | Create access token |
| Name label / hint | Token name / So you can recognise it later, e.g. "Work laptop" or "Claude Code". |
| Access label | Access |
| Read only hint | The assistant can look things up but can't change anything. |
| Read and write hint (employee) | The assistant can also make changes you're allowed to make, such as applying for leave. |
| Read and write hint (HR admin) | The assistant can also make changes you're allowed to make, such as approving leave or editing employee records. (Adjust to ADR tools, Q4.) |
| Expiry label | Expires after |
| Expiry options | 7 days ({date}) / 30 days ({date}) / 90 days ({date}) |
| PII checkbox / hint | Include personal details / Lets the assistant read date of birth, contact number, gender and marital status. Leave this off unless you need it. |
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
| Tabs | Claude Code / Claude Desktop |
| Claude Code, command intro | Run this in a terminal: |
| Claude Code, file intro | Or add this to .mcp.json: |
| Snippet copy aria-labels | Copy terminal command / Copy .mcp.json snippet / Copy server URL / Copy header |
| Snippet copied | Copied |
| Snippet warning | Keep this file out of version control: it contains your token. |
| Claude Desktop, generic | Add these in your assistant's settings for remote MCP servers. / Server URL / Header |
| Done | Done |
| Leave dialog | Leave without copying the token? / You won't be able to see it again. You can revoke it and create a new one. / Stay and copy / Leave anyway |
| Revoke dialog | Revoke "{name}"? / Any assistant using this token loses access straight away. This can't be undone; you'd need to create a new token. / Cancel / Revoke token / pending: Revoking… |
| Remove dialog | Remove "{name}"? / This token has already expired. Removing it clears it from your list. / Cancel / Remove token / pending: Removing… |
| Toasts | Token created / Token revoked / Token removed |
| Empty title / body | No access tokens yet / Create a token to connect an AI assistant such as Claude Desktop or Claude Code to your HR account. |
| Disabled alert | AI assistant access is turned off / Your organisation hasn't turned on AI assistant access, so tokens can't be created or used. Ask your HR administrator if you need it. |
| Disabled alert, HR admin | …so tokens can't be created or used. Turn it on in Settings > AI assistant access. |
| Settings status | Status · On / Off |
| Settings, off (env) | AI assistant access is turned off. It's controlled by the server setting MCP_ENABLED. Ask whoever runs your HR system to change it. |
| Settings, on (env) | AI assistant access is turned on. Everyone can create tokens under My profile. |
| Settings, explainer heading | What turning it on means |
| Settings, explainer bullets | Each person can create their own access token and connect an AI assistant such as Claude. / An assistant can see and do only what that person can. / Data the assistant reads is sent to the company that runs it and leaves your network. Personal details are only shared if the person ticks "Include personal details" on their token. |
| Turn on dialog | Turn on AI assistant access? / Everyone in your organisation will be able to connect AI assistants to their HR account. Data those assistants read leaves your network and is handled by the assistant's provider under their terms. / Cancel / Turn on / pending: Turning on… |
| Turn off dialog | Turn off AI assistant access? / All access tokens stop working straight away. People can't create new ones until it's turned back on. / Cancel / Turn off / pending: Turning off… |
| Toasts (settings) | AI assistant access turned on / AI assistant access turned off |

### Errors

| Case | Where | Copy |
|---|---|---|
| Name empty | Name field | Enter a name for this token. |
| Name too long | Name field | Use 50 characters or fewer. |
| Name taken | Name field | You already have a token called "{name}". Choose another name. |
| Token limit reached (if Q7 sets one) | Form alert | You have {n} tokens, the most allowed. Revoke one you no longer use, then try again. |
| MCP turned off while on the form | Form alert | AI assistant access was turned off, so this token wasn't created. |
| Create failed (other) | Form alert | The token couldn't be created. Try again. (Plus error digest pattern.) |
| Copy failed | Next to the Copy button, `role="status"` | Couldn't copy. Select the text and copy it yourself. |
| Revoke failed | Dialog alert | The token couldn't be revoked. Try again. |
| Already revoked elsewhere | Dialog alert, then list refreshes | This token was already revoked. |
| Settings toggle failed | Dialog alert | The setting couldn't be changed. Try again. |

## 7. Edge cases

| Case | Behaviour |
|---|---|
| Reload or back on the reveal | Token is gone; the page shows the empty form. The new token is in the list. |
| Double submit | Submit disabled while pending; one token only. |
| Token expires while list is open | Pill updates on next render; no live timer. |
| Last used | Updated by the server; precision (exact vs. "within the last hour") is the Architect's. The UI shows whatever it gets, via `LocalTime`. |
| Very long token name | Truncates in the table with full name in `title`; dialog titles wrap. |
| Mobile (375px) | Table becomes stacked cards: name + access on top, Created / Last used / Expires as a description list, action button full width. Snippets scroll horizontally inside their box; the page does not. Tabs stay tabs. |
| User role changes | Out of scope for the UI; token rights follow the current role (Architect). |

## 8. Accessibility acceptance criteria

1. One `<h1>` per page (the page titles in §6). The reveal state swaps the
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
7. Access is a radio group with a `<legend>`; the PII checkbox's hint is part
   of its description. The egress alert is static text, not a live region,
   and sits before the submit button in reading order.
8. Dialogs (Revoke, Remove, Leave, Turn on/off) use `ConfirmActionDialog` or
   `AlertDialog`: focus trapped, Escape cancels, focus returns to the trigger
   (or as §5 W4 after a row is removed). Default focus on the non-destructive
   button.
9. Table: `sr-only` caption "Your access tokens", `scope="col"` headers. Row
   action buttons have aria-labels that include the token name. Status pills
   always carry text; colour is secondary.
10. "Last used" shows the absolute date and time in sr-only text next to the
    relative label.
11. Works at 375px with no page-level horizontal scroll; touch targets ≥36px.

## 9. Component mapping (for the frontend lead)

| Wireframe | Existing components | New |
|---|---|---|
| Nav, menu | `user-menu.tsx`, `nav-config.ts`, `PageHeader` + `ButtonLink` on My profile | – |
| W1 | `PageHeader`, `Card`, `Table`, `StatusPill`, `CalendarDate`, `LocalTime`, `ConfirmActionDialog` | – |
| W2 | `EmptyState` | – |
| W3a | `ActionForm`, `TextField`, `RadioGroupField`, `SelectField`, `Alert`, `SubmitButton` | **Checkbox** (`ui/checkbox`, shared with CSV import) |
| W3b | `CredentialsPanel` styling, its `CopyValue` (extract to a shared component) | **Tabs** (`ui/tabs`, Base UI); **CodeBlock** (pre + copy button, reuses `CopyValue` logic) |
| W3c, W4, W7b | `AlertDialog`, `ConfirmActionDialog` | – |
| W5 | `Alert` | – |
| W7 | `PageHeader`, `Card`, `StatusPill`, `ConfirmActionDialog`, `/forbidden` | – |

No npm packages are proposed. Copy uses `navigator.clipboard.writeText`, as
`CredentialsPanel` already does.

## 10. Open questions

For the Architect (ADR):

1. **Server URL, transport and token format.** Exact MCP endpoint path,
   transport (the snippets assume Streamable HTTP with an `Authorization:
   Bearer` header) and token prefix, so the snippets are correct.
2. **Claude Desktop.** How Desktop should connect with a bearer token. This
   spec shows a generic URL + header block. Bridges such as the npm package
   `mcp-remote` exist, but its listed repository and maintainer
   (`punkpeye/mcp-remote`, glama.ai) differ from the original author's, so
   Security should vet it before any snippet names it.
3. **Expiry options.** Is 90 days the maximum? Any longer options or "no
   expiry"? (Security.)
4. **Write tools per role.** Which write actions `read_write` exposes for
   EMPLOYEE and HR_ADMIN, so the hint copy is accurate.
5. **Assistant-side error messages** for expired, revoked, terminated,
   must-change-password and MCP-disabled cases.
6. **Settings nav** (PM): is a new "Settings" group the right home for the
   org setting?
7. **Per-user token cap?** Affects the limit error and whether the list needs
   pagination.
8. **Disable then re-enable:** do existing tokens resume working, or are they
   revoked when MCP is turned off?
9. **Admin view of others' tokens** (Architect/owner): can HR admins see
   and/or revoke other employees' tokens? Designed only as a placeholder (W6).
10. **In-app toggle:** is `MCP_ENABLED` the only switch, or is there also an
    in-app setting (and which wins)? W7a vs W7b.
11. **PII scope for EMPLOYEE:** own record only, or every record they can see
    today? The hint copy is neutral, but the PM may want it to say.
