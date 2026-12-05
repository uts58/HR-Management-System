import { describe, expect, it } from "vitest";

import type {
  ImportAnalysis,
  ImportReport,
  ImportRowReport,
} from "@/contracts/data";

import {
  canConfirm,
  checkFile,
  chooseField,
  columnName,
  confirmSummary,
  defaultFilter,
  exportUrl,
  fileNameFrom,
  filterCounts,
  filterRows,
  initialMapping,
  mappedCount,
  readRouteResult,
  requiredUnmappedMessage,
  stepTitle,
  toImportMapping,
  unmappedRequired,
  FILE_TOO_BIG,
} from "./import-state";

const analysis = (
  headers: string[],
  suggested: ImportAnalysis["suggestedMapping"],
): ImportAnalysis => ({
  delimiter: ",",
  rowCount: 3,
  columns: headers.map((header, index) => ({
    index,
    header,
    samples: [],
    suggestedField:
      (Object.entries(suggested).find(([, i]) => i === index)?.[0] as never) ??
      null,
  })),
  suggestedMapping: suggested,
  unmappedRequired: [],
});

const row = (
  n: number,
  outcome: ImportRowReport["outcome"],
  warnings: string[] = [],
): ImportRowReport => ({
  row: n,
  name: `Person ${n}`,
  employeeNumber: `E${n}`,
  outcome,
  existingEmployeeId: null,
  problems:
    outcome === "error"
      ? [{ column: "Email", field: "email", message: "Email: bad" }]
      : [],
  warnings,
});

function report(
  rows: ImportRowReport[],
  extra: Partial<ImportReport> = {},
): ImportReport {
  const count = (o: ImportRowReport["outcome"]) =>
    rows.filter((r) => r.outcome === o).length;
  return {
    fingerprint: "f".repeat(64),
    totalRows: rows.length,
    counts: {
      create: count("create"),
      update: count("update"),
      skipExisting: count("skip"),
      error: count("error"),
      warning: rows.filter((r) => r.warnings.length > 0).length,
    },
    newDepartments: [],
    newPositions: [],
    rows,
    errorReportCsv: null,
    ...extra,
  };
}

describe("mapping state", () => {
  const a = analysis(["Emp no", "Given name", "Surname", "Notes"], {
    employeeNumber: 0,
    firstName: 1,
    lastName: 2,
  });

  it("starts from the suggested mapping, one entry per column", () => {
    expect(initialMapping(a)).toEqual([
      "employeeNumber",
      "firstName",
      "lastName",
      null,
    ]);
    expect(mappedCount(initialMapping(a))).toBe(3);
  });

  it("uses each field once: choosing it elsewhere clears the old column", () => {
    const next = chooseField(initialMapping(a), 3, "firstName");
    expect(next).toEqual(["employeeNumber", null, "lastName", "firstName"]);
    expect(toImportMapping(next)).toEqual({
      employeeNumber: 0,
      lastName: 2,
      firstName: 3,
    });
  });

  it("'Don't import' and 'Choose a field' map nothing", () => {
    let s = chooseField(initialMapping(a), 3, "skip");
    s = chooseField(s, 1, null);
    expect(toImportMapping(s)).toEqual({ employeeNumber: 0, lastName: 2 });
    expect(chooseField(s, 2, "skip")).toEqual([
      "employeeNumber",
      null,
      "skip",
      "skip",
    ]);
  });

  it("lists required fields that are not mapped, in contract order", () => {
    const missing = unmappedRequired(initialMapping(a));
    expect(missing).toEqual(["department", "position", "hireDate"]);
    expect(requiredUnmappedMessage(missing)).toBe(
      "Required field not mapped: Department, Position, Hire date",
    );
  });

  it("names a blank header by its position", () => {
    expect(columnName("", 2)).toBe("Column 3");
    expect(columnName("Dept", 0)).toBe("Dept");
  });
});

describe("review filtering", () => {
  const rows = [
    row(2, "create"),
    row(3, "error"),
    row(4, "update", ["Same name as an existing employee (Ann Lee)."]),
    row(5, "skip"),
    row(6, "create", ["Possible duplicate"]),
  ];
  const r = report(rows);

  it("counts each filter", () => {
    expect(filterCounts(r)).toEqual({
      error: 1,
      warning: 2,
      new: 2,
      existing: 2,
      all: 5,
    });
  });

  it("filters rows by outcome or warning", () => {
    const ids = (f: Parameters<typeof filterRows>[1]) =>
      filterRows(rows, f, 1).rows.map((x) => x.row);
    expect(ids("error")).toEqual([3]);
    expect(ids("warning")).toEqual([4, 6]);
    expect(ids("new")).toEqual([2, 6]);
    expect(ids("existing")).toEqual([4, 5]);
    expect(ids("all")).toEqual([2, 3, 4, 5, 6]);
  });

  it("paginates and clamps the page", () => {
    const many = Array.from({ length: 30 }, (_, i) => row(i + 2, "create"));
    const p2 = filterRows(many, "new", 2, 25);
    expect(p2).toMatchObject({
      page: 2,
      pageCount: 2,
      total: 30,
      from: 26,
      to: 30,
    });
    expect(filterRows(many, "new", 9, 25).page).toBe(2);
    expect(filterRows([], "error", 1)).toMatchObject({
      page: 1,
      pageCount: 1,
      total: 0,
      from: 0,
      to: 0,
    });
  });

  it("defaults to errors, then new rows, then everything", () => {
    expect(defaultFilter(r)).toBe("error");
    expect(defaultFilter(report([row(2, "create")]))).toBe("new");
    expect(defaultFilter(report([row(2, "skip")]))).toBe("all");
  });

  it("confirms only with something to import and no blocking errors", () => {
    expect(canConfirm(r, false)).toBe(false);
    expect(canConfirm(r, true)).toBe(true);
    expect(canConfirm(report([row(2, "skip")]), true)).toBe(false);
    expect(canConfirm(report([row(2, "create")]), false)).toBe(true);
  });

  it("summarises the commit for the confirm dialog", () => {
    const withOrg = report(rows, {
      newDepartments: ["Legal"],
      newPositions: ["Driver", "Paralegal"],
    });
    expect(confirmSummary(withOrg, true)).toEqual([
      "add 2 employees",
      "update 1 existing employee",
      "create 1 department and 2 positions",
      "leave 1 existing employee unchanged",
      "skip 1 row with errors",
    ]);
    expect(confirmSummary(withOrg, false)).not.toContain(
      "skip 1 row with errors",
    );
  });
});

describe("files and server answers", () => {
  it("checks size and extension before upload", () => {
    expect(checkFile({ name: "staff.csv", size: 10 })).toBeNull();
    expect(checkFile({ name: "staff.CSV", size: 10 })).toBeNull();
    expect(checkFile({ name: "staff.xlsx", size: 10 })).toMatch(/isn't a CSV/);
    expect(checkFile({ name: "big.csv", size: 6 * 1024 * 1024 })).toBe(
      FILE_TOO_BIG,
    );
  });

  it("turns 413 into the file error", async () => {
    const res = await readRouteResult(new Response("", { status: 413 }));
    expect(res).toMatchObject({
      ok: false,
      error: { code: "VALIDATION", fieldErrors: { file: [FILE_TOO_BIG] } },
    });
  });

  it("passes ok and validation bodies through", async () => {
    const ok = await readRouteResult(Response.json({ ok: true, data: 1 }));
    expect(ok).toEqual({ ok: true, data: 1 });
    const bad = await readRouteResult(
      Response.json(
        {
          ok: false,
          error: {
            code: "VALIDATION",
            message: "Bad",
            fieldErrors: { file: ["No rows"] },
          },
        },
        { status: 400 },
      ),
    );
    expect(bad).toMatchObject({
      ok: false,
      error: { message: "Bad", fieldErrors: { file: ["No rows"] } },
    });
  });

  it("replaces forbidden and non-JSON answers with friendly copy", async () => {
    const forbidden = await readRouteResult(
      Response.json(
        { ok: false, error: { code: "FORBIDDEN", message: "x" } },
        { status: 403 },
      ),
    );
    expect(forbidden.ok || forbidden.error.message).toMatch(/permission/);
    const html = await readRouteResult(new Response("<html>", { status: 502 }));
    expect(html).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
  });

  it("reads the download file name", () => {
    expect(
      fileNameFrom('attachment; filename="hr-export-2026-12-04.zip"', "x"),
    ).toBe("hr-export-2026-12-04.zip");
    expect(fileNameFrom(null, "fallback.csv")).toBe("fallback.csv");
  });

  it("builds the export URL", () => {
    expect(exportUrl("json", "leave", false)).toBe(
      "/api/data/export?format=json&entity=leave&includeTerminated=false",
    );
  });

  it("titles the step", () => {
    expect(stepTitle(2)).toBe("Step 2 of 5: Map columns");
  });
});
