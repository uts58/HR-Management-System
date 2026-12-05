import "server-only";

import { createHash } from "node:crypto";
import type { AccountAdminApi } from "@/contracts/auth";
import type { Actor } from "@/contracts/common";
import type {
  CommitImportResult,
  ImportField,
  ImportMapping,
  ImportProblem,
  ImportReport,
  ImportRowOutcome,
  ImportRowReport,
} from "@/contracts/data";
import { IMPORT_FIELDS } from "@/contracts/data";
import { DEFAULT_EMPLOYMENT_TYPE } from "@/contracts/employee";
import type { Prisma } from "@/generated/prisma/client";
import { isoDateToUtcDate, toIsoDateOrNull } from "@/lib/dates";
import type { ParsedImportOptions } from "@/lib/validation/data";
import type { ImportRowValues } from "@/lib/validation/data";
import {
  recordAuditMany,
  recordDatasetEvent,
  type AuditEvent,
} from "../audit/record";
import { db, type Tx } from "../db";
import { employeeAuditSelect, employeeSnapshot } from "../employee/audit";
import { conflictError, getUniqueViolation } from "../errors";
import { fullName } from "../shared";
import {
  checkRows,
  errorReportCsv,
  resolveMapping,
  type CheckedRow,
  type LoadedFile,
} from "./import-rows";

// Matching rows to the database, the plan, and the one-transaction commit
// (ADR-0012 §2).

export const IMPORT_MESSAGES = {
  emailBelongsTo: (email: string, name: string, number: string | null) =>
    `Email ${email} belongs to ${name}${
      number ? ` (employee number ${number})` : ""
    }. Check the employee number.`,
  emailMatchesMany: (email: string) =>
    `Email ${email} matches more than one existing employee.`,
  unknownDepartment: (name: string) => `Department "${name}" doesn't exist.`,
  unknownPosition: (name: string) => `Position "${name}" doesn't exist.`,
  possibleDuplicate: (name: string) =>
    `Same name as an existing employee (${name}). Check this isn't the same person.`,
  terminatedNotUpdated:
    "This employee is terminated, so the import leaves them unchanged.",
  statusNotChanged:
    "The import doesn't change an existing employee's status. Use the employee page to terminate someone.",
  errorsRemain:
    "Some rows have errors. Fix them, or choose to skip rows with errors.",
  changedDuringImport:
    "The data changed while importing, so nothing was saved. Check the file again.",
} as const;

/** One lock for every import commit: two admins never import at once. */
const IMPORT_LOCK_KEY = 72_032;

/** Prisma's interactive default is 5 s; 5,000 rows with audit needs more. */
export const IMPORT_TX_TIMEOUT_MS = 120_000;
const IMPORT_TX_MAX_WAIT_MS = 10_000;

/** Rows per INSERT; 17 columns stays well under Postgres' bind limit. */
const EMPLOYEE_BATCH_SIZE = 1_000;

const orgKey = (name: string) => name.trim().toLowerCase();

const existingSelect = {
  id: true,
  updatedAt: true,
  ...employeeAuditSelect,
  department: { select: { name: true } },
  position: { select: { name: true } },
  user: { select: { id: true } },
} as const satisfies Prisma.EmployeeSelect;

type ExistingRow = Prisma.EmployeeGetPayload<{ select: typeof existingSelect }>;

/** Employee columns an import may set, mapped from the row values. */
type UpdatableField = Exclude<
  ImportField,
  "status" | "department" | "position"
>;

function columnValue(field: UpdatableField, v: ImportRowValues): string | null {
  switch (field) {
    case "dateOfBirth":
      return v.dateOfBirth;
    case "hireDate":
      return v.hireDate;
    default:
      return v[field];
  }
}

function existingValue(field: UpdatableField, e: ExistingRow): string | null {
  switch (field) {
    case "dateOfBirth":
      return toIsoDateOrNull(e.dateOfBirth);
    case "hireDate":
      return toIsoDateOrNull(e.hireDate);
    default:
      return e[field];
  }
}

const UPDATABLE_FIELDS = IMPORT_FIELDS.filter(
  (f): f is UpdatableField =>
    f !== "status" && f !== "department" && f !== "position",
);

function toDbValue(field: UpdatableField, value: string | null) {
  if ((field === "dateOfBirth" || field === "hireDate") && value) {
    return isoDateToUtcDate(value as never);
  }
  return value;
}

interface PlannedCreate {
  values: ImportRowValues;
  departmentKey: string;
  positionKey: string;
}

interface PlannedUpdate {
  existing: ExistingRow;
  data: Prisma.EmployeeUncheckedUpdateInput;
  departmentKey: string | null;
  positionKey: string | null;
}

export interface ImportPlan {
  report: ImportReport;
  creates: PlannedCreate[];
  updates: PlannedUpdate[];
  /** Rows not written: matched-and-skipped plus error rows. */
  skipped: number;
}

interface PlanContext {
  file: LoadedFile;
  options: ParsedImportOptions;
}

/** Locks the employee rows a commit could match, so their "before" holds. */
async function lockCandidates(tx: Tx, rows: readonly CheckedRow[]) {
  const numbers = rows.flatMap((r) =>
    r.employeeNumber ? [r.employeeNumber] : [],
  );
  const emails = rows.flatMap((r) => (r.email ? [r.email] : []));
  await tx.$queryRaw`
    SELECT id FROM employees
     WHERE employee_number = ANY(${numbers}::text[])
        OR lower(email) = ANY(${emails}::text[])
       FOR UPDATE`;
}

async function loadExisting(client: Tx, rows: readonly CheckedRow[]) {
  const numbers = rows.flatMap((r) =>
    r.employeeNumber ? [r.employeeNumber] : [],
  );
  const emails = rows.flatMap((r) => (r.email ? [r.email] : []));
  const ids = await client.$queryRaw<{ id: number }[]>`
    SELECT id FROM employees
     WHERE employee_number = ANY(${numbers}::text[])
        OR lower(email) = ANY(${emails}::text[])`;
  const [matches, names, departments, positions] = await Promise.all([
    client.employee.findMany({
      where: { id: { in: ids.map((r) => r.id) } },
      select: existingSelect,
      orderBy: { id: "asc" },
    }),
    client.employee.findMany({
      select: { firstName: true, middleName: true, lastName: true },
      orderBy: { id: "asc" },
    }),
    client.department.findMany({ select: { id: true, name: true } }),
    client.position.findMany({ select: { id: true, name: true } }),
  ]);
  const byNumber = new Map<string, ExistingRow>();
  const byEmail = new Map<string, ExistingRow[]>();
  for (const e of matches) {
    if (e.employeeNumber) byNumber.set(e.employeeNumber, e);
    if (e.email) {
      const key = e.email.toLowerCase();
      byEmail.set(key, [...(byEmail.get(key) ?? []), e]);
    }
  }
  const byName = new Map<string, string>();
  for (const n of names) {
    const key = `${orgKey(n.firstName)}|${orgKey(n.lastName)}`;
    if (!byName.has(key)) byName.set(key, fullName(n));
  }
  return {
    byNumber,
    byEmail,
    byName,
    departments: new Map(departments.map((d) => [orgKey(d.name), d.id])),
    positions: new Map(positions.map((p) => [orgKey(p.name), p.id])),
  };
}

type Existing = Awaited<ReturnType<typeof loadExisting>>;

/** The existing employee a valid row refers to, or a problem. */
function matchRow(
  r: CheckedRow,
  existing: Existing,
): { match: ExistingRow | null; problem: string | null } {
  const byNumber = r.employeeNumber
    ? existing.byNumber.get(r.employeeNumber)
    : undefined;
  if (byNumber) return { match: byNumber, problem: null };
  if (!r.email) return { match: null, problem: null };
  const sameEmail = existing.byEmail.get(r.email) ?? [];
  const numbered = sameEmail.find((e) => e.employeeNumber);
  if (numbered) {
    return {
      match: null,
      problem: IMPORT_MESSAGES.emailBelongsTo(
        r.email,
        fullName(numbered),
        numbered.employeeNumber,
      ),
    };
  }
  if (sameEmail.length > 1) {
    return { match: null, problem: IMPORT_MESSAGES.emailMatchesMany(r.email) };
  }
  // An existing employee with this email and no employee number is this person.
  return { match: sameEmail[0] ?? null, problem: null };
}

function fingerprintOf(
  ctx: PlanContext,
  mapping: ImportMapping,
  rows: readonly ImportRowReport[],
  versions: readonly [number, string][],
  newDepartments: readonly string[],
  newPositions: readonly string[],
): string {
  const { dateFormat, existing, unknownOrg } = ctx.options;
  const payload = JSON.stringify({
    v: 1,
    file: ctx.file.fileHash,
    mapping: IMPORT_FIELDS.map((f) => mapping[f] ?? null),
    dateFormat,
    existing,
    unknownOrg,
    rows: rows.map((r) => [
      r.outcome,
      r.existingEmployeeId,
      r.problems.map((p) => p.message),
      r.warnings,
    ]),
    versions,
    newDepartments,
    newPositions,
  });
  return createHash("sha256").update(payload).digest("hex");
}

/**
 * Validates the file against the database and decides each row's outcome.
 * Reads only. `client` is the commit's transaction or, for a dry run, `db`.
 */
export async function buildPlan(
  client: Tx,
  ctx: PlanContext,
  { lock }: { lock: boolean },
): Promise<ImportPlan> {
  const { file, options } = ctx;
  const mapping = resolveMapping(file, options.mapping);
  const checked = checkRows(file, mapping, options.dateFormat);
  if (lock) await lockCandidates(client, checked);
  const existing = await loadExisting(client, checked);
  const headerOf = (field: ImportField) => {
    const i = mapping[field];
    return i === undefined ? null : file.header[i] || `Column ${i + 1}`;
  };

  const creates: PlannedCreate[] = [];
  const updates: PlannedUpdate[] = [];
  const newDepartments = new Map<string, string>();
  const newPositions = new Map<string, string>();
  const versions: [number, string][] = [];
  const reportRows: ImportRowReport[] = [];

  for (const r of checked) {
    const problems: ImportProblem[] = [...r.problems];
    const warnings: string[] = [];
    let outcome: ImportRowOutcome = "error";
    let match: ExistingRow | null = null;

    const v = r.values;
    if (v && problems.length === 0) {
      const m = matchRow(r, existing);
      match = m.match;
      if (m.problem) {
        problems.push({
          column: headerOf("email"),
          field: "email",
          message: m.problem,
        });
      }
      if (match) versions.push([match.id, match.updatedAt.toISOString()]);
    }

    let pendingDepartment: [string, string] | null = null;
    let pendingPosition: [string, string] | null = null;
    const resolveOrg = (kind: "department" | "position", name: string) => {
      const key = orgKey(name);
      const known = (
        kind === "department" ? existing.departments : existing.positions
      ).has(key);
      if (known) return;
      if (options.unknownOrg === "error") {
        problems.push({
          column: headerOf(kind),
          field: kind,
          message:
            kind === "department"
              ? IMPORT_MESSAGES.unknownDepartment(name)
              : IMPORT_MESSAGES.unknownPosition(name),
        });
      } else if (kind === "department") pendingDepartment = [key, name];
      else pendingPosition = [key, name];
    };

    if (v && problems.length === 0) {
      if (!match) {
        resolveOrg("department", v.department);
        resolveOrg("position", v.position);
        if (problems.length === 0) {
          outcome = "create";
          creates.push({
            values: v,
            departmentKey: orgKey(v.department),
            positionKey: orgKey(v.position),
          });
          const twin = existing.byName.get(
            `${orgKey(v.firstName)}|${orgKey(v.lastName)}`,
          );
          if (twin) warnings.push(IMPORT_MESSAGES.possibleDuplicate(twin));
        }
      } else if (options.existing === "skip") {
        outcome = "skip";
      } else if (match.employmentStatus === "TERMINATED") {
        outcome = "skip";
        warnings.push(IMPORT_MESSAGES.terminatedNotUpdated);
      } else {
        // Update: only mapped, non-empty cells; blank cells never erase data.
        const data: Prisma.EmployeeUncheckedUpdateInput = {};
        for (const field of UPDATABLE_FIELDS) {
          if (mapping[field] === undefined) continue;
          const next = columnValue(field, v);
          if (next == null || next === existingValue(field, match)) continue;
          (data as Record<string, unknown>)[field] = toDbValue(field, next);
        }
        let departmentKey: string | null = null;
        let positionKey: string | null = null;
        if (orgKey(v.department) !== orgKey(match.department?.name ?? "")) {
          resolveOrg("department", v.department);
          departmentKey = orgKey(v.department);
        }
        if (orgKey(v.position) !== orgKey(match.position?.name ?? "")) {
          resolveOrg("position", v.position);
          positionKey = orgKey(v.position);
        }
        if (v.status && v.status !== match.employmentStatus) {
          warnings.push(IMPORT_MESSAGES.statusNotChanged);
        }
        if (problems.length === 0) {
          const changed =
            Object.keys(data).length > 0 || departmentKey || positionKey;
          outcome = changed ? "update" : "skip";
          if (changed)
            updates.push({ existing: match, data, departmentKey, positionKey });
        }
      }
    }

    if (outcome === "create" || outcome === "update") {
      const d = pendingDepartment as [string, string] | null;
      const p = pendingPosition as [string, string] | null;
      if (d && !newDepartments.has(d[0])) newDepartments.set(d[0], d[1]);
      if (p && !newPositions.has(p[0])) newPositions.set(p[0], p[1]);
    }

    reportRows.push({
      row: r.row,
      name: r.name,
      employeeNumber: r.employeeNumber,
      outcome,
      existingEmployeeId: match?.id ?? null,
      problems,
      warnings,
    });
  }

  const count = (o: ImportRowOutcome) =>
    reportRows.filter((r) => r.outcome === o).length;
  const departments = [...newDepartments.values()];
  const positions = [...newPositions.values()];
  const report: ImportReport = {
    fingerprint: fingerprintOf(
      ctx,
      mapping,
      reportRows,
      versions,
      departments,
      positions,
    ),
    totalRows: reportRows.length,
    counts: {
      create: count("create"),
      update: count("update"),
      skipExisting: count("skip"),
      error: count("error"),
      warning: reportRows.filter((r) => r.warnings.length > 0).length,
    },
    newDepartments: departments,
    newPositions: positions,
    rows: reportRows,
    errorReportCsv: errorReportCsv(
      file,
      checked.map((c, i) => ({
        cells: c.cells,
        problems: reportRows[i]!.problems,
      })),
    ),
  };
  return {
    report,
    creates,
    updates,
    skipped: report.counts.skipExisting + report.counts.error,
  };
}

export function dryRun(ctx: PlanContext): Promise<ImportReport> {
  return buildPlan(db, ctx, { lock: false }).then((p) => p.report);
}

async function createOrgUnits(
  tx: Tx,
  kind: "department" | "position",
  names: readonly string[],
  known: Map<string, number>,
): Promise<void> {
  if (names.length === 0) return;
  const data = names.map((name) => ({ name }));
  const rows =
    kind === "department"
      ? await tx.department.createManyAndReturn({
          data,
          select: { id: true, name: true },
        })
      : await tx.position.createManyAndReturn({
          data,
          select: { id: true, name: true },
        });
  for (const r of rows) known.set(orgKey(r.name), r.id);
}

async function orgIds(tx: Tx) {
  const [departments, positions] = await Promise.all([
    tx.department.findMany({ select: { id: true, name: true } }),
    tx.position.findMany({ select: { id: true, name: true } }),
  ]);
  return {
    departments: new Map(departments.map((d) => [orgKey(d.name), d.id])),
    positions: new Map(positions.map((p) => [orgKey(p.name), p.id])),
  };
}

function idFor(map: Map<string, number>, key: string): number {
  const id = map.get(key);
  if (id === undefined) throw new Error(`Import: no id for org unit "${key}"`);
  return id;
}

/**
 * Re-plans inside one transaction under the import lock and writes only if
 * the plan still matches the fingerprint the user confirmed.
 */
export async function commit(
  actor: Actor,
  ctx: PlanContext,
  expectedFingerprint: string,
  accounts: Pick<AccountAdminApi, "updateDisplayName">,
): Promise<CommitImportResult> {
  try {
    return await db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${IMPORT_LOCK_KEY}::bigint)`;
        const plan = await buildPlan(tx, ctx, { lock: true });
        const { report } = plan;
        if (report.fingerprint !== expectedFingerprint) {
          return { status: "stale", report } satisfies CommitImportResult;
        }
        if (report.counts.error > 0 && !ctx.options.skipInvalidRows) {
          throw conflictError(IMPORT_MESSAGES.errorsRemain);
        }

        const ids = await orgIds(tx);
        await createOrgUnits(
          tx,
          "department",
          report.newDepartments,
          ids.departments,
        );
        await createOrgUnits(
          tx,
          "position",
          report.newPositions,
          ids.positions,
        );

        const now = new Date();
        const events: AuditEvent[] = [];
        for (let i = 0; i < plan.creates.length; i += EMPLOYEE_BATCH_SIZE) {
          const batch = plan.creates.slice(i, i + EMPLOYEE_BATCH_SIZE);
          const created = await tx.employee.createManyAndReturn({
            data: batch.map(({ values: v, departmentKey, positionKey }) => {
              const status = v.status ?? "ACTIVE";
              return {
                employeeNumber: v.employeeNumber,
                firstName: v.firstName,
                middleName: v.middleName,
                lastName: v.lastName,
                email: v.email,
                contactNo: v.contactNo,
                dateOfBirth: v.dateOfBirth
                  ? isoDateToUtcDate(v.dateOfBirth)
                  : null,
                gender: v.gender,
                maritalStatus: v.maritalStatus,
                country: v.country,
                homeTown: v.homeTown,
                departmentId: idFor(ids.departments, departmentKey),
                positionId: idFor(ids.positions, positionKey),
                hireDate: v.hireDate ? isoDateToUtcDate(v.hireDate) : null,
                employmentType: v.employmentType ?? DEFAULT_EMPLOYMENT_TYPE,
                employmentStatus: status,
                // A terminated person imported now is terminated as of now.
                terminatedAt: status === "TERMINATED" ? now : null,
              };
            }),
            select: { id: true, ...employeeAuditSelect },
          });
          for (const e of created) {
            events.push({
              actor,
              action: "CREATE",
              target: { type: "EMPLOYEE", id: e.id },
              before: null,
              after: employeeSnapshot(e),
            });
          }
        }

        for (const u of plan.updates) {
          const data = { ...u.data };
          if (u.departmentKey)
            data.departmentId = idFor(ids.departments, u.departmentKey);
          if (u.positionKey)
            data.positionId = idFor(ids.positions, u.positionKey);
          const after = await tx.employee.update({
            where: { id: u.existing.id },
            data,
            select: employeeAuditSelect,
          });
          events.push({
            actor,
            action: "UPDATE",
            target: { type: "EMPLOYEE", id: u.existing.id },
            before: employeeSnapshot(u.existing),
            after: employeeSnapshot(after),
          });
          const newName = fullName(after);
          if (u.existing.user && newName !== fullName(u.existing)) {
            await accounts.updateDisplayName(
              tx,
              actor,
              u.existing.user.id,
              newName,
            );
          }
        }

        await recordAuditMany(tx, events);
        const counts = {
          created: plan.creates.length,
          updated: plan.updates.length,
          skipped: plan.skipped,
        };
        await recordDatasetEvent(tx, {
          actor,
          action: "IMPORT",
          dataset: "employees",
          details: {
            rows: report.totalRows,
            ...counts,
            errorRowsSkipped: report.counts.error,
            createdDepartments: report.newDepartments.length,
            createdPositions: report.newPositions.length,
            existing: ctx.options.existing,
            unknownOrg: ctx.options.unknownOrg,
          },
        });
        return {
          status: "committed",
          counts,
          createdDepartments: report.newDepartments,
          createdPositions: report.newPositions,
        } satisfies CommitImportResult;
      },
      { timeout: IMPORT_TX_TIMEOUT_MS, maxWait: IMPORT_TX_MAX_WAIT_MS },
    );
  } catch (e) {
    // A form save raced the import (same employee number or org name).
    if (getUniqueViolation(e)) {
      throw conflictError(IMPORT_MESSAGES.changedDuringImport, undefined, {
        cause: e,
      });
    }
    throw e;
  }
}
