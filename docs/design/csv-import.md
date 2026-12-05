# Design spec: CSV import and full data export (B2)

Status: approved for build (owner decisions of 2026-12-04, §10).
Roadmap: `pm-roadmap.md` §4.0 B2, §5.2. Backend: ADR-0012, contracts in
`web/src/contracts/data.ts`.

## 1. Problem, users, jobs

A fresh install has one CLI-created admin and no data. HR moving from a
spreadsheet or another HR tool has to add every person through a ~15-field
form. There is also no way to get data out, which contradicts the "own your
data" promise.

| User | Job | Success looks like |
|---|---|---|
| HR admin, first week | "Get my 20–300 people, departments and positions in today." | One file, one pass, errors fixed in the spreadsheet, not one by one. |
| HR admin, ongoing | "Add this month's 8 starters from the recruiter's sheet." | Existing people are not duplicated or overwritten by accident. |
| HR admin, leaving or auditing | "Give me everything, in a format another tool can read." | One download with employees, org and leave history. |

Out of reach for this spec: employees (`EMPLOYEE` role) never see import or
export. Leave history, appraisals and notices are not imported; appraisals and
notices are not exported. Import never creates login accounts (§10).

## 2. Entry points

- `/employees` PageHeader actions: `Add employee` (primary, existing) and
  `Import` (outline) linking to `/employees/import`.
- Empty employee list: the `EmptyState` action offers both (see W0).
- Nav: one new HR item, **Import and export** (`/data`), in the Employees group.
  `/data` holds the import launcher and the export card (W9).

## 3. Import flow

Five steps, shown as "Step N of 5" text plus a step list. Nothing is written
to the database until step 5. Every step has Back, and Cancel returns to
`/data` without changes.

1. **Upload.** Choose a CSV file of employees. Download a template. Org rows
   come from the employee file (Department, Position columns), so there is no
   separate org import.
2. **Map columns.** Auto-match headers to fields by name and common aliases
   (`Surname` → Last name, `Dept` → Department). HR fixes the rest. Required
   fields that are unmapped block Next.
3. **Review (dry run).** The server validates every row against the same rules
   as the form and reports counts plus row-level errors. This is the dry run:
   it writes nothing. HR picks how to handle duplicates and unknown org names.
4. **Confirm.** A summary of what will happen, in a `ConfirmActionDialog`.
5. **Result.** What was created, updated and skipped, and an error report to
   download. No logins are created; HR issues them per person later.

### Rules

- **All-or-nothing commit by default.** Rows with errors are excluded only if
  HR ticks "Import the valid rows and skip rows with errors". Otherwise Next is
  disabled until the error count is 0. This avoids silent partial imports.
- **Duplicate detection** (employees): match on employee number first, then
  email (case-insensitive), but only to an existing employee who has no
  employee number (the update then sets it). An email that belongs to an
  employee with a different number is a row error. Name-only matches are
  flagged as "possible duplicate" warnings, never auto-merged.
- **Duplicate handling** (one choice for the whole file): `Skip existing`
  (default) or `Update existing` (only mapped, non-empty cells overwrite;
  blank cells never erase data). Update never changes employment status (a
  warning says so) and never changes terminated employees. There is no
  delete.
- **Unknown department or position:** one choice: `Create them` (default; the
  new names are listed in the review) or `Treat as errors`. Matching is
  case-insensitive and trims spaces, as the DB unique index does.
- **No logins:** import creates employee records only. Logins are issued
  later through the existing per-person flow.
- **No email:** allowed on import. Placeholder addresses are never shown,
  exported or emailed.
- **Terminated rows:** a row with Status `Terminated` creates a terminated
  employee whose termination date is the commit time (the CSV has no
  termination date column).
- **Re-run safety:** the dry run returns a fingerprint of its plan. Commit
  re-plans inside its transaction under a lock; if the plan changed (someone
  edited the data meanwhile), it saves nothing and returns the fresh report,
  and the wizard goes back to step 3 with the "Stale dry run" notice. This
  replaces the earlier 30-minute token: there is no server-side state.

## 4. Fields

Employee template columns, in order. The employee CSV export uses exactly
these columns, so an export can be re-imported. "Req" is the owner decision
for imports (§10); optional cells are validated only when filled.

| Column header | Field | Req | Format / allowed values |
|---|---|---|---|
| Employee number | `employeeNumber` | Yes | Text ≤50, unique |
| First name | `firstName` | Yes | ≤100 |
| Middle name | `middleName` | No | ≤100 |
| Last name | `lastName` | Yes | ≤100 |
| Email | `email` | No | Valid email, ≤254 |
| Contact number | `contactNo` | No | 5–20, digits, spaces, `+ - ( )` |
| Date of birth | `dateOfBirth` | No | Date, in the past |
| Gender | `gender` | No | Male, Female, Non-binary, Prefer not to say (also M, F) |
| Marital status | `maritalStatus` | No | Single, Married, Divorced |
| Country | `country` | No | Name from the country list |
| Home town | `homeTown` | No | ≤100 |
| Department | `department` | Yes | Name ≤100 |
| Position | `position` | Yes | Name ≤100 |
| Hire date | `hireDate` | Yes | Date |
| Employment type | `employmentType` | No | Full-time (default), Part-time, Contractor |
| Status | `employmentStatus` | No | Active (default), Terminated |

There is no Username column: import creates no logins. The JSON export
includes usernames.

Enum cells accept the label or the code, case and punctuation ignored. A
leading `'` that the export added in front of `= + - @` (formula guard, W9)
is removed again on import. Dates also accept
`DD/MM/YYYY` only if HR picks that in step 2 ("Date format" select), because
`03/04/2026` is ambiguous.

## 5. Wireframes

Desktop at ≥`md`. Mobile notes in §7.

### W0. Employees, empty

```
+--------------------------------------------------------------+
| Employees                               [Import] [Add employee]|
+--------------------------------------------------------------+
|                    (users icon)                              |
|                 No employees yet                             |
|   Add people one at a time, or import a spreadsheet.         |
|        [Import from CSV]   [Add employee]                    |
+--------------------------------------------------------------+
```

### W1. Step 1, upload

```
Import and export > Import
Import data                                     Step 1 of 5
(1 Upload)  2 Map  3 Review  4 Confirm  5 Result
+--------------------------------------------------------------+
| Employees, with their departments and positions              |
|                                                              |
| CSV file                                                     |
| +----------------------------------------------------------+ |
| |  Drag a .csv file here, or  [Choose file]                | |
| |  UTF-8, up to 5 MB and 5,000 rows.                       | |
| +----------------------------------------------------------+ |
| Need a starting point? Download the template (CSV)           |
|                                                              |
| [Next: map columns]   [Cancel]                               |
+--------------------------------------------------------------+
```

W1a, file chosen: the drop zone shows `staff.csv · 214 rows · 38 KB [Remove]`.
W1b, file error: inline error under the file field (copy in §6), Next disabled.

### W2. Step 2, map columns

```
Map columns                                     Step 2 of 5
We matched 12 of 14 columns. Check the rest.
+--------------------------------------------------------------+
| Column in your file   Sample value       Import as           |
|--------------------------------------------------------------|
| Given name            Ayesha             [First name      v] |
| Surname               Rahman             [Last name       v] |
| Dept                  Finance            [Department      v] |
| Start                 2024-02-01         [Hire date       v] |
| Notes                 likes tea          [Don't import    v] |
| Phone ext             204                [Choose a field  v] |  <- needs a choice
+--------------------------------------------------------------+
| Date format   [YYYY-MM-DD v]                                 |
| ! Required field not mapped: Position                        |
| [Back] [Next: check data]                                    |
+--------------------------------------------------------------+
```

Each field can be chosen once; a chosen field shows "(used by Surname)" in
other selects. "Don't import" is always available.

### W3. Step 3, review (dry run)

```
Check your data                                 Step 3 of 5
Nothing has been saved yet.
+--------------+--------------+--------------+---------------+
| 190 new      | 12 existing  | 9 errors     | 3 warnings    |
+--------------+--------------+--------------+---------------+
| New departments and positions (4)                          |
|  Departments: Logistics, Legal   Positions: Driver, Paralegal|
|  (o) Create them   ( ) Treat as errors                     |
| People who already exist (12)                              |
|  (o) Skip them     ( ) Update them with values from the file|
+--------------------------------------------------------------+
| Show: [Errors (9) v]                      Download error report|
| Row  Name             Problem                                |
|  14  Ken Ito          Email: Enter a valid email address     |
|  27  Mia Diaz         Same employee number as row 12.        |
|  31  (blank)          First name is required                 |
|  ...                                                        |
| Showing 1-9 of 9                     [Previous] [Next]       |
+--------------------------------------------------------------+
| [ ] Import the valid rows and skip rows with errors          |
| [Back] [Re-upload fixed file] [Next: confirm]                |
+--------------------------------------------------------------+
```

"Show" filters: Errors, Warnings, New, Existing, All. Each row expands to list
every problem for that row, not only the first. The count tiles are text, with
colour as a secondary cue.

W3a, no problems: tiles show `0 errors`, the table defaults to "New", and a
success line reads "All 214 rows are ready to import."

### W4. Step 4, confirm (ConfirmActionDialog)

```
+------------------------------------------+
| Import 202 employees?                    |
| This will:                               |
|  - add 190 employees                     |
|  - update 12 existing employees          |
|  - create 2 departments and 2 positions  |
|  - skip 9 rows with errors               |
| You can't undo an import.                |
|            [Cancel] [Import 202 employees]|
+------------------------------------------+
```

### W5. Importing (in progress)

```
Importing…                                      Step 5 of 5
[=============>               ] (indeterminate)
Keep this page open. This usually takes under a minute.
```

The commit is a single request (5,000 rows take a few seconds), so there is
no row count to report; show an indeterminate progress bar.

### W6. Step 5, result

```
Import complete                                 Step 5 of 5
+--------------------------------------------------------------+
| (check) 190 added · 12 updated · 9 skipped                   |
| Created: departments Logistics, Legal; positions Driver,     |
| Paralegal.                                                   |
| [Download skipped rows (CSV)]                                |
+--------------------------------------------------------------+
| [View employees] [Import another file]                       |
```

No logins are created, so there is no credentials section. The skipped-rows
file is the original rows plus an `Error` column, ready to fix and re-import.

### W7. Partial failure during commit

```
+--------------------------------------------------------------+
| (alert, destructive) The import stopped at row 140.          |
| No changes were saved. Try again; if it keeps failing,       |
| quote reference 7f3a2c to your administrator.                |
| [Try again] [Back to review]                                 |
+--------------------------------------------------------------+
```

The commit is one transaction, so "partial" means nothing saved.

### W8. No permission

Non-HR users hitting `/data` or `/employees/import` get the existing
`/forbidden` page (`ForbiddenState`). No new screen.

### W9. Export (`/data`)

```
Import and export
+------------------------------+  +---------------------------------+
| Import                       |  | Export                          |
| Add employees from a CSV     |  | Download a copy of your data.   |
| file.                        |  | Format  (o) CSV (ZIP)  ( ) JSON |
| [Start import]               |  | Include [x] Employees           |
| Template: Employees (CSV)    |  |         [x] Departments, positions|
+------------------------------+  |         [x] Leave history       |
                                  |         [ ] Terminated employees|
                                  | [Download export]               |
                                  | Last export: 26 Nov 2026, 14:02 |
                                  +---------------------------------+
```

- CSV export is a ZIP with one file per entity, using the import template
  headers so an export can be re-imported. JSON is one file with the same
  entities.
- Never exported: password hashes, sessions, tokens, placeholder
  `@users.invalid` emails (written as blank). Usernames are in the JSON only.
- Formula guard: a CSV cell starting with `=`, `+`, `-`, `@`, tab or CR gets a
  leading `'` so spreadsheets don't run it; import strips it again.
- Leave export includes the reason (HR only). Each export is audited, without
  reasons.
- Dates are ISO (`YYYY-MM-DD`, instants in UTC ISO 8601).
- Filename: `hr-export-2026-11-26.zip` / `.json`.
- Button shows "Preparing…" while pending; a toast confirms "Export ready".

## 6. Copy

### Labels and actions

| Key | Copy |
|---|---|
| Page title | Import data |
| Step list | Upload · Map columns · Check data · Confirm · Result |
| File hint | UTF-8, up to 5 MB and 5,000 rows. |
| Template link | Download the template (CSV) |
| Map intro | We matched {n} of {total} columns. Check the rest. |
| Skip option | Don't import |
| Review intro | Nothing has been saved yet. |
| Org choice | Create them / Treat as errors |
| Duplicate choice | Skip them / Update them with values from the file |
| Update hint | Empty cells in your file never erase existing data. |
| Partial opt-in | Import the valid rows and skip rows with errors |
| Confirm button | Import {n} employees |
| Result title | Import complete |
| Export title / button | Export / Download export |

### Errors

| Case | Where | Copy |
|---|---|---|
| No file | File field | Choose a CSV file to import. |
| Not CSV | File field | This file isn't a CSV. In your spreadsheet, use Save as > CSV UTF-8. |
| Empty file | File field | This file has no rows. Add data under the header row and try again. |
| Header only | File field | We found the column headers but no data rows. |
| Wrong encoding | File field | Some characters couldn't be read. Save the file as CSV UTF-8 and upload it again. |
| Too big | File field | This file is over 5 MB or 5,000 rows. Split it into smaller files. |
| Duplicate headers | Map step | Two columns are called "{name}". Rename one in your file. |
| Required unmapped | Map step | Required field not mapped: {fields} |
| Field invalid | Review row | {Field}: {same message as the employee form} |
| Duplicate in file | Review row | Same {employee number/email} as row {n}. |
| Email of someone else | Review row | Email {e} belongs to {name} (employee number {n}). Check the employee number. |
| Unknown org (reject) | Review row | Department "{name}" doesn't exist. |
| Status not changed | Review warning | The import doesn't change an existing employee's status. Use the employee page to terminate someone. |
| Possible duplicate | Review warning | Same name as an existing employee ({name}). Check this isn't the same person. |
| Stale dry run | Review alert | Data changed since you checked this file. We checked it again. |
| Commit failed | Result alert | The import stopped at row {n}. No changes were saved. … reference {digest}. |
| Export failed | Export card | The export couldn't be prepared. Try again. |

### Empty and success states

| State | Copy |
|---|---|
| Employees empty | No employees yet. Add people one at a time, or import a spreadsheet. |
| Review, no problems | All {n} rows are ready to import. |
| Review, nothing new | Every row matches an existing employee. Choose "Update them" or upload a different file. |
| Export, nothing to export | There's no data to export yet. (Button disabled.) |

## 7. Edge cases

| Case | Behaviour |
|---|---|
| Empty or header-only file | W1b error, stays on step 1. |
| Wrong encoding | Detect UTF-8 BOM and UTF-8; anything else (or replacement chars) → encoding error. Excel "CSV UTF-8" and Google Sheets work. Semicolon delimiters are auto-detected. |
| Huge file | Client checks size before upload; server enforces row cap. Review table is paginated (25 rows); counts cover the whole file. |
| Unknown department or position | Per-file choice in W3. New names listed before commit. |
| No email | Allowed; no warning. Placeholder email never shown. |
| Same person twice in the file | Row error on the later row. |
| Partial failure | All-or-nothing commit (W7). Skipping bad rows is an explicit opt-in in W3. |
| Two admins importing at once | Stale dry run detection (§3) re-checks before commit. |
| Leaving mid-wizard | State is lost; browser `beforeunload` warning only while W5 is running. |
| Permission denied | `/forbidden` (W8). Server actions re-check role. |
| Mobile (375px) | Supported, not optimised. Step list collapses to "Step 2 of 5: Map columns". Mapping table becomes stacked cards (column name, sample, select). Review table shows Row + Problem; name moves under the problem. Drop zone becomes a plain file button. Buttons stack full width. |

## 8. Accessibility acceptance criteria

1. One `<h1>` ("Import data"); each step has an `<h2>` that receives focus when
   the step changes, and the document title includes "Step N of 5".
2. The step list is an `<ol>` with the current step marked
   `aria-current="step"`; completed and upcoming are stated in text, not only
   colour.
3. The file control is a real `<input type="file" accept=".csv,text/csv">`
   with a visible label; the drop zone is an enhancement, and keyboard users
   reach the same input. File errors are linked with `aria-describedby` and
   focus moves to the field.
4. Each mapping select has an accessible name that includes the source column
   ("Import 'Surname' as").
5. The review table has an `sr-only` caption with the current filter and
   counts, `scope="col"` headers, and row numbers that match the file's line
   numbers (header = row 1).
6. Count tiles and status chips always show text; colour is secondary.
7. Validation results, filter changes and import progress are announced
   through a polite live region; progress updates at most every 10%.
8. Confirm uses `ConfirmActionDialog` (focus trap, Escape cancels, focus
   returns to trigger).
9. Result page focuses its `<h2>`.
10. All of it works at 375px with no horizontal page scroll (the review table
    may scroll inside its card) and touch targets ≥36px.
11. Downloads are buttons with explicit file type in the label.

## 9. Component mapping (for the frontend lead)

| Wireframe | Existing components | New |
|---|---|---|
| W0 | `PageHeader`, `EmptyState`, `ButtonLink` | – |
| W1 | `PageHeader`, `Card`, `RadioGroupField`, `FormField`, `Button` | **FileField** (file input + drop zone, size check); **Stepper** (step list pattern) |
| W2 | `Card`, `Table`, `NativeSelect` via `SelectField`, `Alert` | Stepper |
| W3 | `Card`, `Table`, `RadioGroupField`, `Badge`/`StatusPill`, `Alert`, `Button` | **Checkbox** (no `ui/checkbox` yet; `npx shadcn add checkbox`); **Pagination** (shared with U5 list work); **StatTile** (count tiles, could be `Card` variant) |
| W4 | `ConfirmActionDialog` | – |
| W5 | `Card` | **Progress** (`npx shadcn add progress`) |
| W6 | `Alert`, `Button` | – |
| W7 | `Alert` (destructive), error digest pattern from `(app)/error.tsx` | – |
| W8 | `/forbidden`, `ForbiddenState` | – |
| W9 | `PageHeader`, `Card`, `RadioGroupField`, `LocalTime`, `Button`, toast | Checkbox |

Mobile card list for W2/W3 should be the same pattern the IA cleanup (U5, U11)
needs; worth building once.

## 10. Decisions (owner, 2026-12-04)

These replace the open questions of the draft.

1. **Accounts.** No login accounts are created on import. Logins come later
   through the existing per-person flow. No bulk "create logins" step.
2. **Email.** Optional on import. Placeholder addresses are never shown or
   emailed.
3. **Required fields.** First name, last name, department, position, employee
   number and hire date. Everything else is optional and validated if present.
4. **Commit model.** All-or-nothing by default; the opt-in "skip rows with
   errors" imports only the valid rows. Always one database transaction: a
   failure leaves no partial data. The dry-run fingerprint replaces the
   30-minute token (§3, ADR-0012).
5. **Leave import.** Not in scope; removed from this spec.
6. **Export scope.** Employees, departments, positions and leave, as CSV and
   JSON. No appraisals or notices. Each import commit and each export is
   audited; audit entries never contain the leave reason (the HR-only export
   itself may).
7. **Limits.** 5 MB and 5,000 rows.
