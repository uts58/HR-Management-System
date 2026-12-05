import { inflateRawSync } from "node:zlib";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Session } from "@/contracts/auth";
import type { ActionResult, Actor } from "@/contracts/common";
import {
  DATA_ROUTES,
  EMPLOYEE_CSV_HEADERS,
  type CommitImportResult,
  type DataExport,
  type ImportAnalysis,
  type ImportReport,
} from "@/contracts/data";
import { auditService } from "@/server/audit/service";
import { createDataRouteHandlers } from "@/server/data/http";
import { IMPORT_MESSAGES } from "@/server/data/import";
import { createDataService, dataService } from "@/server/data/service";
import {
  db,
  makeDepartment,
  makePerson,
  makePosition,
  makeUser,
  recordingAccountAdmin,
  rejection,
  resetDatabase,
} from "./helpers";

// CSV import and data export (issue #32, ADR-0012) through the real route
// handlers, service and Postgres. Only the cookie session is faked.

beforeEach(resetDatabase);
afterAll(() => db.$disconnect());

const ORIGIN = "http://localhost:3000";

class FakeAuthError extends Error {
  override readonly name = "AuthError";
  constructor(readonly code: "UNAUTHENTICATED" | "FORBIDDEN") {
    super(code);
  }
}

function routes(actor: Actor | null, service = dataService) {
  return createDataRouteHandlers({
    auth: {
      async requireRole(role) {
        if (!actor) throw new FakeAuthError("UNAUTHENTICATED");
        const roles: readonly string[] = Array.isArray(role) ? role : [role];
        if (!roles.includes(actor.role)) throw new FakeAuthError("FORBIDDEN");
        return {
          user: {
            userId: actor.userId,
            employeeId: actor.employeeId,
            username: "x",
            displayName: "x",
            role: actor.role,
            mustChangePassword: false,
          },
          expires: new Date(Date.now() + 60_000).toISOString(),
        } satisfies Session;
      },
    },
    service,
    allowedOrigin: () => ORIGIN,
    revalidate: () => {},
  });
}

/** A multipart upload, serialised up front like a browser body. */
async function upload(
  path: string,
  csv: string | Uint8Array,
  options?: unknown,
  headers: Record<string, string> = { origin: ORIGIN },
): Promise<Request> {
  const form = new FormData();
  form.set(
    "file",
    new Blob([csv as BlobPart], { type: "text/csv" }),
    "staff.csv",
  );
  if (options !== undefined) form.set("options", JSON.stringify(options));
  const encoded = new Response(form);
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    body: await encoded.arrayBuffer(),
    headers: {
      ...headers,
      "content-type": encoded.headers.get("content-type")!,
    },
  });
}

/** Body text with the BOM kept (Response.text() drops it). */
async function textOf(res: Response): Promise<string> {
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(
    await res.arrayBuffer(),
  );
}

function get(path: string, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}${path}`, { headers });
}

async function ok<T>(res: Response): Promise<T> {
  const body = (await res.json()) as ActionResult<T>;
  if (!body.ok) throw new Error(`${res.status} ${JSON.stringify(body.error)}`);
  expect(res.status).toBe(200);
  return body.data;
}

async function failure(res: Response) {
  const body = (await res.json()) as ActionResult<unknown>;
  if (body.ok) throw new Error("expected a failure");
  return { status: res.status, ...body.error };
}

const HEADER = EMPLOYEE_CSV_HEADERS.join(",");

/** A template row; `over` replaces columns by header. */
function row(n: number, over: Partial<Record<string, string>> = {}): string {
  const base: Record<string, string> = {
    "Employee number": `E${String(n).padStart(4, "0")}`,
    "First name": `First${n}`,
    "Middle name": "",
    "Last name": `Last${n}`,
    Email: `person${n}@example.com`,
    "Contact number": "",
    "Date of birth": "",
    Gender: "",
    "Marital status": "",
    Country: "",
    "Home town": "",
    Department: "Finance",
    Position: "Analyst",
    "Hire date": "2024-02-01",
    "Employment type": "",
    Status: "",
  };
  const merged = { ...base, ...over };
  return EMPLOYEE_CSV_HEADERS.map((h) => {
    const v = merged[h] ?? "";
    return /[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
  }).join(",");
}

const csvOf = (...rows: string[]) => [HEADER, ...rows].join("\n") + "\n";

async function hrAdmin() {
  // An admin without an employee record, so exports hold only test data.
  const user = await makeUser(null, "HR_ADMIN", "hradmin");
  const actor: Actor = { userId: user.id, employeeId: null, role: "HR_ADMIN" };
  return { user, actor };
}

async function tableCounts() {
  const [employees, departments, positions, audit, users] = await Promise.all([
    db.employee.count(),
    db.department.count(),
    db.position.count(),
    db.auditLog.count(),
    db.user.count(),
  ]);
  return { employees, departments, positions, audit, users };
}

async function dryRun(actor: Actor, csv: string, options: object = {}) {
  return ok<ImportReport>(
    await routes(actor).dryRunImport(
      await upload(DATA_ROUTES.dryRunImport, csv, options),
    ),
  );
}

async function commit(actor: Actor, csv: string, options: object = {}) {
  const report = await dryRun(actor, csv, options);
  const res = await routes(actor).commitImport(
    await upload(DATA_ROUTES.commitImport, csv, {
      ...options,
      expectedFingerprint: report.fingerprint,
    }),
  );
  return { report, res };
}

describe("authorization (HR_ADMIN only)", () => {
  it("answers 401 without a session and 403 for an employee on every route", async () => {
    const emp = await makePerson("EMPLOYEE");
    const csv = csvOf(row(1));
    const calls = (r: ReturnType<typeof routes>) => [
      async () => r.analyzeImport(await upload(DATA_ROUTES.analyzeImport, csv)),
      async () =>
        r.dryRunImport(await upload(DATA_ROUTES.dryRunImport, csv, {})),
      async () =>
        r.commitImport(
          await upload(DATA_ROUTES.commitImport, csv, {
            expectedFingerprint: "0".repeat(64),
          }),
        ),
      () => r.exportData(get(`${DATA_ROUTES.export}?format=csv&entity=all`)),
      () => r.template(),
    ];
    for (const call of calls(routes(null))) {
      expect(await failure(await call())).toMatchObject({
        status: 401,
        code: "UNAUTHENTICATED",
      });
    }
    for (const call of calls(routes(emp.actor))) {
      expect(await failure(await call())).toMatchObject({
        status: 403,
        code: "FORBIDDEN",
      });
    }
    expect(await tableCounts()).toMatchObject({ employees: 1, audit: 0 });
  });

  it("refuses an employee at the service too", async () => {
    const emp = await makePerson("EMPLOYEE");
    const file = { bytes: new TextEncoder().encode(csvOf(row(1))) };
    for (const p of [
      dataService.analyzeImport(emp.actor, file),
      dataService.dryRunImport(emp.actor, file, {}),
      dataService.commitImport(emp.actor, file, {
        expectedFingerprint: "0".repeat(64),
      }),
      dataService.exportData(emp.actor, { format: "csv" }),
      dataService.importTemplate(emp.actor),
    ]) {
      expect((await rejection(p)).code).toBe("FORBIDDEN");
    }
  });

  it("refuses a cross-origin import POST and a cross-site export", async () => {
    const { actor } = await hrAdmin();
    const r = routes(actor);
    const csv = csvOf(row(1));
    const badHeaders: Record<string, string>[] = [
      { origin: "https://evil.example" },
      {},
    ];
    for (const headers of badHeaders) {
      const res = await r.dryRunImport(
        await upload(DATA_ROUTES.dryRunImport, csv, {}, headers),
      );
      expect(await failure(res)).toMatchObject({
        status: 403,
        code: "FORBIDDEN",
      });
    }
    const res = await r.exportData(
      get(`${DATA_ROUTES.export}?format=json`, {
        "sec-fetch-site": "cross-site",
      }),
    );
    expect(res.status).toBe(403);
    expect(await db.auditLog.count()).toBe(0);
  });
});

describe("import", () => {
  it("analyzes headers, samples, the suggested mapping and the delimiter", async () => {
    const { actor } = await hrAdmin();
    const csv =
      "Emp No;Given name;Surname;Dept;Job title;Start\nE1;Ayesha;Rahman;Finance;Analyst;2024-02-01\n";
    const a = await ok<ImportAnalysis>(
      await routes(actor).analyzeImport(
        await upload(DATA_ROUTES.analyzeImport, csv),
      ),
    );
    expect(a.delimiter).toBe(";");
    expect(a.rowCount).toBe(1);
    expect(a.suggestedMapping).toEqual({
      employeeNumber: 0,
      firstName: 1,
      lastName: 2,
      department: 3,
      position: 4,
      hireDate: 5,
    });
    expect(a.unmappedRequired).toEqual([]);
    expect(a.columns[1]).toEqual({
      index: 1,
      header: "Given name",
      samples: ["Ayesha"],
      suggestedField: "firstName",
    });
  });

  it("returns file errors as VALIDATION on `file`, and 413 over the size cap", async () => {
    const { actor } = await hrAdmin();
    const r = routes(actor);
    const empty = await failure(
      await r.analyzeImport(
        await upload(DATA_ROUTES.analyzeImport, HEADER + "\n"),
      ),
    );
    expect(empty).toMatchObject({
      status: 400,
      code: "VALIDATION",
      fieldErrors: { file: ["We found the column headers but no data rows."] },
    });

    const big = new Uint8Array(5 * 1024 * 1024 + 70 * 1024).fill(0x61);
    const tooBig = await failure(
      await r.analyzeImport(await upload(DATA_ROUTES.analyzeImport, big)),
    );
    expect(tooBig).toMatchObject({ status: 413, code: "VALIDATION" });
  });

  it("dry run reports outcomes and writes nothing", async () => {
    const { actor } = await hrAdmin();
    await makeDepartment("finance");
    const before = await tableCounts();
    const report = await dryRun(
      actor,
      csvOf(
        row(1),
        row(2, { Position: "Driver" }),
        row(3, { "First name": "" }),
      ),
    );
    expect(report.counts).toEqual({
      create: 2,
      update: 0,
      skipExisting: 0,
      error: 1,
      warning: 0,
    });
    expect(report.newDepartments).toEqual([]); // "Finance" matches "finance"
    expect(report.newPositions).toEqual(["Analyst", "Driver"]);
    expect(report.rows[2]).toMatchObject({
      row: 4,
      outcome: "error",
      problems: [
        {
          column: "First name",
          field: "firstName",
          message: "First name is required",
        },
      ],
    });
    expect(report.errorReportCsv).toContain(
      "First name: First name is required",
    );
    expect(report.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(await tableCounts()).toEqual(before);
  });

  it("commits employees and new org units with per-employee CREATE and one IMPORT entry, no logins", async () => {
    const { actor, user } = await hrAdmin();
    const { res } = await commit(
      actor,
      csvOf(
        row(1, {
          "Employment type": "Contractor",
          Gender: "F",
          Country: "germany",
        }),
        row(2, { Department: "Legal", Status: "Terminated", Email: "" }),
      ),
    );
    const result = await ok<CommitImportResult>(res);
    expect(result).toEqual({
      status: "committed",
      counts: { created: 2, updated: 0, skipped: 0 },
      createdDepartments: ["Finance", "Legal"],
      createdPositions: ["Analyst"],
    });
    const employees = await db.employee.findMany({
      orderBy: { id: "asc" },
      include: { department: true, position: true, user: true },
    });
    expect(employees).toHaveLength(2);
    expect(employees[0]).toMatchObject({
      employeeNumber: "E0001",
      employmentType: "CONTRACTOR",
      gender: "FEMALE",
      country: "Germany",
      employmentStatus: "ACTIVE",
      terminatedAt: null,
      user: null,
      department: { name: "Finance" },
    });
    expect(employees[1]).toMatchObject({
      email: null,
      employmentStatus: "TERMINATED",
      department: { name: "Legal" },
    });
    expect(employees[1]!.terminatedAt).toBeInstanceOf(Date);
    expect(await db.user.count()).toBe(1);

    const audit = await db.auditLog.findMany({ orderBy: { id: "asc" } });
    expect(audit.map((a) => [a.action, a.targetType])).toEqual([
      ["CREATE", "EMPLOYEE"],
      ["CREATE", "EMPLOYEE"],
      ["IMPORT", "DATASET"],
    ]);
    expect(
      audit.every((a) => a.actorUserId === user.id && a.source === "WEB"),
    ).toBe(true);
    expect(audit[0]!.changes).toMatchObject({
      employeeNumber: { before: null, after: "E0001" },
    });
    expect(audit[2]).toMatchObject({
      targetId: "employees",
      changes: {},
      details: {
        rows: 2,
        created: 2,
        updated: 0,
        skipped: 0,
        errorRowsSkipped: 0,
        createdDepartments: 2,
        createdPositions: 1,
        existing: "skip",
        unknownOrg: "create",
      },
    });
    const listed = await auditService.listAuditEntries(actor);
    expect(listed[0]!.target).toEqual({
      type: "DATASET",
      id: "employees",
      label: "Employee import: 2 created, 0 updated, 0 skipped",
    });
  });

  it("refuses to commit while errors remain, and imports only valid rows when asked", async () => {
    const { actor } = await hrAdmin();
    const csv = csvOf(row(1), row(2, { "Hire date": "yesterday" }), row(3));
    const refused = await commit(actor, csv);
    expect(await failure(refused.res)).toMatchObject({
      status: 409,
      code: "CONFLICT",
      message: IMPORT_MESSAGES.errorsRemain,
    });
    expect(await tableCounts()).toMatchObject({
      employees: 0,
      departments: 0,
      audit: 0,
    });

    const { res } = await commit(actor, csv, { skipInvalidRows: true });
    expect(await ok<CommitImportResult>(res)).toMatchObject({
      status: "committed",
      counts: { created: 2, updated: 0, skipped: 1 },
    });
    expect(
      (await db.employee.findMany({ select: { employeeNumber: true } }))
        .map((e) => e.employeeNumber)
        .sort(),
    ).toEqual(["E0001", "E0003"]);
    const entry = await db.auditLog.findFirstOrThrow({
      where: { action: "IMPORT" },
    });
    expect(entry.details).toMatchObject({ errorRowsSkipped: 1, skipped: 1 });
  });

  it("answers stale with a fresh report when data changed since the dry run, writing nothing", async () => {
    const { actor } = await hrAdmin();
    const csv = csvOf(row(1), row(2));
    const report = await dryRun(actor, csv);
    await db.employee.create({
      data: { firstName: "Other", lastName: "Person", employeeNumber: "E0002" },
    });
    const res = await routes(actor).commitImport(
      await upload(DATA_ROUTES.commitImport, csv, {
        expectedFingerprint: report.fingerprint,
      }),
    );
    const result = await ok<CommitImportResult>(res);
    expect(result.status).toBe("stale");
    if (result.status !== "stale") return;
    expect(result.report.counts).toMatchObject({ create: 1, skipExisting: 1 });
    expect(result.report.fingerprint).not.toBe(report.fingerprint);
    expect(await tableCounts()).toMatchObject({
      employees: 1,
      departments: 0,
      audit: 0,
    });
  });

  it("rolls everything back when a write fails mid-commit", async () => {
    const { actor } = await hrAdmin();
    const dept = await makeDepartment("Finance");
    const pos = await makePosition("Analyst");
    const linked = await makePerson("EMPLOYEE", {
      employeeNumber: "E0001",
      departmentId: dept.id,
      positionId: pos.id,
    });
    const failing = createDataService(
      recordingAccountAdmin("updateDisplayName").api,
    );
    const csv = csvOf(
      row(1, { "First name": "Renamed" }),
      row(2, { Department: "Legal" }),
    );
    const options = { existing: "update" as const };
    const file = { bytes: new TextEncoder().encode(csv) };
    const report = await failing.dryRunImport(actor, file, options);
    expect(report.counts).toMatchObject({ create: 1, update: 1 });
    const before = await tableCounts();
    await expect(
      failing.commitImport(actor, file, {
        ...options,
        expectedFingerprint: report.fingerprint,
      }),
    ).rejects.toThrow("forced updateDisplayName failure");
    expect(await tableCounts()).toEqual(before);
    const unchanged = await db.employee.findUniqueOrThrow({
      where: { id: linked.employee.id },
    });
    expect(unchanged.firstName).toBe("Test");
    expect(
      await db.department.findFirst({ where: { name: "Legal" } }),
    ).toBeNull();
  });
});

describe("import against existing employees", () => {
  async function existingSetup() {
    const admin = await hrAdmin();
    const dept = await makeDepartment("Finance");
    const pos = await makePosition("Analyst");
    const base = { departmentId: dept.id, positionId: pos.id };
    const numbered = await makePerson("EMPLOYEE", {
      ...base,
      firstName: "Ann",
      lastName: "Lee",
      employeeNumber: "E0001",
      email: "ann@example.com",
      homeTown: "Berlin",
      contactNo: "+49 30 1234567",
    });
    const noNumber = await db.employee.create({
      data: {
        ...base,
        firstName: "Bo",
        lastName: "Kim",
        email: "Bo@Example.com",
      },
    });
    const terminated = await db.employee.create({
      data: {
        ...base,
        firstName: "Cy",
        lastName: "Ito",
        employeeNumber: "E0003",
        employmentStatus: "TERMINATED",
        terminatedAt: new Date(),
      },
    });
    return { ...admin, numbered, noNumber, terminated };
  }

  it("skips existing people by default, matching by number, then email without a number", async () => {
    const s = await existingSetup();
    const report = await dryRun(
      s.actor,
      csvOf(
        row(1, { "First name": "Changed" }),
        row(2, { Email: "bo@example.com" }),
        row(9, { Email: "ann@example.com" }),
        row(10, { "First name": "Ann", "Last name": "Lee", Email: "" }),
      ),
    );
    expect(report.rows.map((r) => [r.outcome, r.existingEmployeeId])).toEqual([
      ["skip", s.numbered.employee.id],
      ["skip", s.noNumber.id],
      ["error", null],
      ["create", null],
    ]);
    expect(report.rows[2]!.problems[0]!.message).toBe(
      IMPORT_MESSAGES.emailBelongsTo("ann@example.com", "Ann Lee", "E0001"),
    );
    expect(report.rows[3]!.warnings).toEqual([
      IMPORT_MESSAGES.possibleDuplicate("Ann Lee"),
    ]);
    expect(report.counts).toMatchObject({
      create: 1,
      skipExisting: 2,
      error: 1,
      warning: 1,
    });
  });

  it("updates only mapped, non-empty cells; blank cells never erase; status never changes", async () => {
    const s = await existingSetup();
    const { report, res } = await commit(
      s.actor,
      csvOf(
        row(1, {
          "First name": "Anne",
          "Last name": "Lee",
          Email: "",
          Department: "Legal",
          Status: "Terminated",
        }),
        row(2, {
          "First name": "Bo",
          "Last name": "Kim",
          Email: "bo@example.com",
          Country: "Canada",
        }),
        row(3, { "First name": "Cy", "Last name": "Ito", Email: "" }),
      ),
      { existing: "update" },
    );
    expect(report.rows.map((r) => r.outcome)).toEqual([
      "update",
      "update",
      "skip",
    ]);
    expect(report.rows[0]!.warnings).toEqual([
      IMPORT_MESSAGES.statusNotChanged,
    ]);
    expect(report.rows[2]!.warnings).toEqual([
      IMPORT_MESSAGES.terminatedNotUpdated,
    ]);
    expect(await ok<CommitImportResult>(res)).toMatchObject({
      status: "committed",
      counts: { created: 0, updated: 2, skipped: 1 },
      createdDepartments: ["Legal"],
    });

    const ann = await db.employee.findUniqueOrThrow({
      where: { id: s.numbered.employee.id },
      include: { department: true, user: true },
    });
    expect(ann).toMatchObject({
      firstName: "Anne",
      email: "ann@example.com",
      homeTown: "Berlin",
      contactNo: "+49 30 1234567",
      employmentStatus: "ACTIVE",
      department: { name: "Legal" },
    });
    expect(ann.hireDate?.toISOString()).toBe("2024-02-01T00:00:00.000Z");
    expect(ann.user?.name).toBe("Anne Lee"); // the login's display name follows
    const bo = await db.employee.findUniqueOrThrow({
      where: { id: s.noNumber.id },
    });
    expect(bo).toMatchObject({ employeeNumber: "E0002", country: "Canada" });

    const updates = await db.auditLog.findMany({
      where: { action: "UPDATE", targetType: "EMPLOYEE" },
      orderBy: { id: "asc" },
    });
    expect(updates).toHaveLength(2);
    expect(updates[0]!.changes).toMatchObject({
      firstName: { before: "Ann", after: "Anne" },
    });
    expect(updates[0]!.changes).not.toHaveProperty("email");
    expect(await db.auditLog.count({ where: { targetType: "ACCOUNT" } })).toBe(
      1,
    );
  });

  it("treats unknown org names as row errors when asked", async () => {
    const s = await existingSetup();
    const report = await dryRun(
      s.actor,
      csvOf(row(5, { Department: "FINANCE " }), row(6, { Position: "Pilot" })),
      {
        unknownOrg: "error",
      },
    );
    expect(report.rows[0]!.outcome).toBe("create");
    expect(report.rows[1]!.problems).toEqual([
      {
        column: "Position",
        field: "position",
        message: IMPORT_MESSAGES.unknownPosition("Pilot"),
      },
    ]);
    expect(report.newPositions).toEqual([]);
  });
});

describe("export", () => {
  async function seed() {
    const admin = await hrAdmin();
    const dept = await makeDepartment("R&D, Labs");
    const pos = await makePosition("Engineer");
    const base = {
      departmentId: dept.id,
      positionId: pos.id,
      hireDate: new Date("2020-01-15"),
    };
    const zoe = await db.employee.create({
      data: {
        ...base,
        employeeNumber: "E-01",
        firstName: "Zoë",
        middleName: 'Ann "Jo"',
        lastName: "O'Neil",
        email: "zoe@example.com",
        contactNo: "+49 30 1234567",
        dateOfBirth: new Date("1990-05-01"),
        gender: "NON_BINARY",
        maritalStatus: "SINGLE",
        country: "Germany",
        homeTown: '=HYPERLINK("x")',
        employmentType: "PART_TIME",
      },
    });
    await db.employee.create({
      data: {
        ...base,
        employeeNumber: "E-02",
        firstName: "Max",
        lastName: "Mustermann",
        homeTown: "Line one\nline two",
        employmentStatus: "TERMINATED",
        terminatedAt: new Date("2025-06-01T12:00:00Z"),
      },
    });
    await db.leaveRequest.create({
      data: {
        employeeId: zoe.id,
        leaveType: "SICK",
        startDate: new Date("2026-11-20"),
        endDate: new Date("2026-11-21"),
        reason: "Private medical detail",
      },
    });
    return admin;
  }

  const exportOf = async (actor: Actor, query: string) =>
    routes(actor).exportData(get(`${DATA_ROUTES.export}?${query}`));

  it("serves each entity as CSV with download headers, guarding formulas", async () => {
    const { actor } = await seed();
    const res = await exportOf(actor, "format=csv&entity=employees");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-disposition")).toMatch(
      /^attachment; filename="hr-employees-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    const text = await textOf(res);
    expect(text.startsWith("﻿" + HEADER + "\r\n")).toBe(true);
    expect(text).toContain(`'=HYPERLINK(""x"")`);
    expect(text).toContain("'+49 30 1234567");
    expect(text).toContain("Non-binary");

    for (const entity of ["departments", "positions", "leave"]) {
      const r = await exportOf(actor, `format=csv&entity=${entity}`);
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    }
    const leave = await textOf(
      await exportOf(actor, "format=csv&entity=leave"),
    );
    expect(leave).toContain("Private medical detail");
  });

  it("serves all entities as a ZIP and as JSON, and audits each export without leave reasons", async () => {
    const { actor, user } = await seed();
    const zipRes = await exportOf(actor, "format=csv&entity=all");
    expect(zipRes.headers.get("content-type")).toBe("application/zip");
    const names = unzipNames(new Uint8Array(await zipRes.arrayBuffer()));
    expect([...names.keys()]).toEqual([
      "employees.csv",
      "departments.csv",
      "positions.csv",
      "leave.csv",
    ]);
    expect(names.get("departments.csv")).toBe('﻿Name\r\n"R&D, Labs"\r\n');

    const jsonRes = await exportOf(actor, "format=json");
    expect(jsonRes.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    const body = (await jsonRes.json()) as DataExport;
    expect(body.formatVersion).toBe(1);
    expect(body.employees?.map((e) => [e.employeeNumber, e.status])).toEqual([
      ["E-01", "ACTIVE"],
      ["E-02", "TERMINATED"],
    ]);
    expect(body.employees?.[0]).toMatchObject({
      gender: "NON_BINARY",
      homeTown: '=HYPERLINK("x")',
      username: null,
    });
    expect(body.leaveRequests?.[0]).toMatchObject({
      reason: "Private medical detail",
      employeeNumber: "E-01",
    });

    const active = (await (
      await exportOf(
        actor,
        "format=json&entity=employees&includeTerminated=false",
      )
    ).json()) as DataExport;
    expect(active.employees?.map((e) => e.employeeNumber)).toEqual(["E-01"]);
    expect(active.leaveRequests).toBeUndefined();

    const entries = await db.auditLog.findMany({
      where: { action: "EXPORT" },
      orderBy: { id: "asc" },
    });
    expect(
      entries.map((e) => [e.targetType, e.targetId, e.actorUserId]),
    ).toEqual([
      ["DATASET", "all", user.id],
      ["DATASET", "all", user.id],
      ["DATASET", "employees", user.id],
    ]);
    expect(entries[0]!.details).toEqual({
      format: "csv",
      includeTerminated: true,
      counts: { employees: 2, departments: 1, positions: 1, leaveRequests: 1 },
    });
    expect(JSON.stringify(entries)).not.toContain("Private medical detail");
    const listed = await auditService.listAuditEntries(actor);
    expect(listed[0]!.target.label).toBe("Export: employees (JSON)");
  });

  it("rejects a bad query with VALIDATION and writes no entry", async () => {
    const { actor } = await hrAdmin();
    const res = await exportOf(actor, "format=xml");
    expect(await failure(res)).toMatchObject({
      status: 400,
      code: "VALIDATION",
    });
    expect(await db.auditLog.count()).toBe(0);
  });

  it("serves the template with exactly the employee export columns", async () => {
    const { actor } = await hrAdmin();
    const res = await routes(actor).template();
    expect(res.headers.get("content-disposition")).toBe(
      'attachment; filename="hr-employee-import-template.csv"',
    );
    expect(await textOf(res)).toBe("﻿" + HEADER + "\r\n");
  });

  it("round-trips: employee CSV export imported into an empty database gives the same records", async () => {
    const { actor } = await seed();
    const snapshot = () =>
      db.employee.findMany({
        orderBy: { employeeNumber: "asc" },
        select: {
          employeeNumber: true,
          firstName: true,
          middleName: true,
          lastName: true,
          email: true,
          contactNo: true,
          dateOfBirth: true,
          gender: true,
          maritalStatus: true,
          country: true,
          homeTown: true,
          hireDate: true,
          employmentType: true,
          employmentStatus: true,
          department: { select: { name: true } },
          position: { select: { name: true } },
        },
      });
    const original = await snapshot();
    const csv = await textOf(
      await exportOf(actor, "format=csv&entity=employees"),
    );

    await resetDatabase();
    const fresh = await hrAdmin();
    const { report, res } = await commit(fresh.actor, csv);
    expect(report.counts).toMatchObject({ create: 2, error: 0 });
    expect(await ok<CommitImportResult>(res)).toMatchObject({
      status: "committed",
    });
    expect(await snapshot()).toEqual(original);
    const max = await db.employee.findFirstOrThrow({
      where: { employeeNumber: "E-02" },
    });
    expect(max.terminatedAt).toBeInstanceOf(Date); // the commit time, not the original date
  });
});

describe("5,000-row import", () => {
  it("commits 5,000 rows in one transaction", async () => {
    const { actor } = await hrAdmin();
    const rows = Array.from({ length: 5_000 }, (_, i) =>
      row(i + 1, {
        Department: `Dept ${i % 25}`,
        Position: `Role ${i % 40}`,
        "Contact number": "+1 555 0100",
        "Date of birth": "1990-01-01",
        Country: "Canada",
      }),
    );
    const csv = csvOf(...rows);
    const report = await dryRun(actor, csv);
    expect(report.counts.create).toBe(5_000);
    const started = performance.now();
    const res = await routes(actor).commitImport(
      await upload(DATA_ROUTES.commitImport, csv, {
        expectedFingerprint: report.fingerprint,
      }),
    );
    const ms = Math.round(performance.now() - started);
    expect(await ok<CommitImportResult>(res)).toMatchObject({
      status: "committed",
      counts: { created: 5_000 },
    });
    console.info(`[ADR-0012] 5,000-row import commit took ${ms} ms`);
    expect(await db.employee.count()).toBe(5_000);
    expect(await db.auditLog.count()).toBe(5_001);
    expect(ms).toBeLessThan(60_000);
  }, 120_000);
});

/** Entry name -> text, read from the central directory. */
function unzipNames(bytes: Uint8Array): Map<string, string> {
  const buf = Buffer.from(bytes);
  const eocd = buf.length - 22;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26);
    out.set(
      name,
      inflateRawSync(buf.subarray(start, start + csize)).toString("utf8"),
    );
    p += 46 + nameLen;
  }
  return out;
}
