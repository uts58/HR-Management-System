import { describe, expect, it } from "vitest";
import {
  EMPLOYEE_CSV_HEADERS,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_ROWS,
} from "@/contracts/data";
import { toCsv } from "./csv";
import {
  analyzeFile,
  checkRows,
  errorReportCsv,
  FILE_MESSAGES,
  loadImportFile,
  resolveMapping,
  ROW_MESSAGES,
  suggestMapping,
} from "./import-rows";

const enc = (s: string) => new TextEncoder().encode(s);

function fileErrors(bytes: Uint8Array | null): string[] | undefined {
  try {
    loadImportFile(bytes);
  } catch (e) {
    return (e as { fieldErrors?: { file?: string[] } }).fieldErrors?.file;
  }
  throw new Error("expected loadImportFile to throw");
}

const HEADER = [...EMPLOYEE_CSV_HEADERS];
const goodRow = [
  "E001",
  "Ayesha",
  "",
  "Rahman",
  "Ayesha@Example.com",
  "+880 1711 000000",
  "1990-05-01",
  "female",
  "Married",
  "bangladesh",
  "Dhaka",
  "Finance",
  "Analyst",
  "2024-02-01",
  "Part-time",
  "Active",
];

function load(rows: string[][], header = HEADER) {
  return loadImportFile(enc(toCsv([header, ...rows])));
}

describe("loadImportFile", () => {
  it("reads header and rows, numbering records from 1 and skipping blank lines", () => {
    const file = loadImportFile(enc("a,b\n1,2\n\n3,4\n"));
    expect(file.header).toEqual(["a", "b"]);
    expect(file.rows).toEqual([
      { row: 2, cells: ["1", "2"] },
      { row: 4, cells: ["3", "4"] },
    ]);
    expect(file.delimiter).toBe(",");
    expect(file.fileHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("detects a semicolon file", () => {
    const file = loadImportFile(enc("a;b\n1,5;2\n"));
    expect(file.delimiter).toBe(";");
    expect(file.rows[0]!.cells).toEqual(["1,5", "2"]);
  });

  it("reports each file problem with the spec's copy", () => {
    expect(fileErrors(null)).toEqual([FILE_MESSAGES.noFile]);
    expect(fileErrors(new Uint8Array())).toEqual([FILE_MESSAGES.empty]);
    expect(fileErrors(enc("\n\n"))).toEqual([FILE_MESSAGES.empty]);
    expect(fileErrors(enc("a,b\n"))).toEqual([FILE_MESSAGES.headerOnly]);
    expect(fileErrors(new Uint8Array([0x50, 0x4b, 3, 4]))).toEqual([
      FILE_MESSAGES.notCsv,
    ]);
    expect(fileErrors(new Uint8Array([0x61, 0x0a, 0xff, 0xfe]))).toEqual([
      FILE_MESSAGES.encoding,
    ]);
    expect(fileErrors(enc('a\n"b\n'))).toEqual([FILE_MESSAGES.unclosedQuote]);
    expect(fileErrors(enc("Name,name\nx,y\n"))).toEqual([
      FILE_MESSAGES.duplicateHeader("name"),
    ]);
  });

  it("enforces 5 MB and 5,000 rows", () => {
    expect(fileErrors(new Uint8Array(IMPORT_MAX_BYTES + 1).fill(0x61))).toEqual(
      [FILE_MESSAGES.tooBig],
    );
    const atLimit = "a\n" + "x\n".repeat(IMPORT_MAX_ROWS);
    expect(loadImportFile(enc(atLimit)).rows).toHaveLength(IMPORT_MAX_ROWS);
    expect(fileErrors(enc(atLimit + "x\n"))).toEqual([FILE_MESSAGES.tooBig]);
  });
});

describe("column mapping", () => {
  it("matches template headers exactly", () => {
    const mapping = suggestMapping(HEADER);
    expect(mapping).toMatchObject({
      employeeNumber: 0,
      firstName: 1,
      status: 15,
    });
    expect(Object.keys(mapping)).toHaveLength(16);
  });

  it("matches common aliases, case and punctuation ignored, each field once", () => {
    expect(
      suggestMapping([
        "Given name",
        "SURNAME",
        "Dept",
        "Start",
        "Emp No.",
        "Notes",
        "Last",
      ]),
    ).toEqual({
      firstName: 0,
      lastName: 1,
      department: 2,
      hireDate: 3,
      employeeNumber: 4,
    });
  });

  it("analysis lists columns, samples and missing required fields", () => {
    const file = loadImportFile(
      enc("Given name,Notes\nAyesha,=tea\nKen,\nMia,x\nZed,y\n"),
    );
    const a = analyzeFile(file);
    expect(a.rowCount).toBe(4);
    expect(a.columns).toEqual([
      {
        index: 0,
        header: "Given name",
        samples: ["Ayesha", "Ken", "Mia"],
        suggestedField: "firstName",
      },
      {
        index: 1,
        header: "Notes",
        samples: ["=tea", "x", "y"],
        suggestedField: null,
      },
    ]);
    expect(a.unmappedRequired).toEqual([
      "employeeNumber",
      "lastName",
      "department",
      "position",
      "hireDate",
    ]);
  });

  it("rejects a mapping with missing required fields, unknown or reused columns", () => {
    const file = load([goodRow]);
    const errorsOf = (m: Record<string, number>) => {
      try {
        resolveMapping(file, m);
      } catch (e) {
        return (e as { fieldErrors: { mapping: string[] } }).fieldErrors
          .mapping;
      }
      return [];
    };
    expect(errorsOf({ firstName: 1, lastName: 3 })).toEqual([
      "Required field not mapped: Employee number, Department, Position, Hire date",
    ]);
    const full = suggestMapping(HEADER);
    expect(errorsOf({ ...full, middleName: 1 })).toEqual([
      'The column "First name" is mapped to more than one field.',
    ]);
    expect(errorsOf({ ...full, middleName: 99 })).toEqual([
      "Column 100 doesn't exist in this file.",
    ]);
    expect(resolveMapping(file, null)).toEqual(full);
  });
});

describe("checkRows", () => {
  const check = (
    rows: string[][],
    dateFormat: "YYYY-MM-DD" | "DD/MM/YYYY" = "YYYY-MM-DD",
  ) => {
    const file = load(rows);
    return checkRows(file, suggestMapping(file.header), dateFormat);
  };

  it("normalises a valid row: labels or codes, lower-cased email, canonical country", () => {
    const [r] = check([goodRow]);
    expect(r!.problems).toEqual([]);
    expect(r!.name).toBe("Ayesha Rahman");
    expect(r!.values).toEqual({
      employeeNumber: "E001",
      firstName: "Ayesha",
      middleName: null,
      lastName: "Rahman",
      email: "ayesha@example.com",
      contactNo: "+880 1711 000000",
      dateOfBirth: "1990-05-01",
      gender: "FEMALE",
      maritalStatus: "MARRIED",
      country: "Bangladesh",
      homeTown: "Dhaka",
      department: "Finance",
      position: "Analyst",
      hireDate: "2024-02-01",
      employmentType: "PART_TIME",
      status: "ACTIVE",
    });
  });

  it("requires only number, names, department, position and hire date", () => {
    const minimal = HEADER.map((h, i) =>
      [
        "Employee number",
        "First name",
        "Last name",
        "Department",
        "Position",
        "Hire date",
      ].includes(h)
        ? goodRow[i]!
        : "",
    );
    const [ok] = check([minimal]);
    expect(ok!.problems).toEqual([]);
    expect(ok!.values).toMatchObject({
      email: null,
      employmentType: null,
      status: null,
    });

    // A fully blank record is skipped, so leave one stray cell.
    const [blank] = check([HEADER.map((_, i) => (i === 5 ? "12345" : ""))]);
    expect(blank!.problems.map((p) => p.message)).toEqual([
      "Employee number is required",
      "First name is required",
      "Last name is required",
      "Department is required",
      "Position is required",
      "Hire date is required",
    ]);
    expect(blank!.problems[0]).toMatchObject({
      column: "Employee number",
      field: "employeeNumber",
    });
    expect(blank!.values).toBeNull();
  });

  it("validates optional cells only when they have a value, with form messages", () => {
    const row = [...goodRow];
    row[4] = "not-an-email";
    row[5] = "12";
    row[6] = "2099-01-01";
    row[7] = "robot";
    row[9] = "Atlantis";
    row[14] = "Seasonal";
    row[15] = "Retired";
    const [r] = check([row]);
    expect(r!.problems.map((p) => [p.field, p.message])).toEqual([
      ["email", "Enter a valid email address"],
      ["contactNo", "Contact number must be at least 5 characters"],
      ["dateOfBirth", "Date of birth must be in the past"],
      [
        "gender",
        "Gender must be one of: Male, Female, Non-binary, Prefer not to say",
      ],
      [
        "country",
        expect.stringMatching(/^Country must be one of: Bangladesh,/),
      ],
      [
        "employmentType",
        "Employment type must be one of: Full-time, Part-time, Contractor",
      ],
      ["status", "Status must be one of: Active, Terminated"],
    ]);
  });

  it("reads dates in the chosen format only", () => {
    const row = [...goodRow];
    row[13] = "01/02/2024";
    row[6] = "5/1/1990";
    const [dmy] = check([row], "DD/MM/YYYY");
    expect(dmy!.values).toMatchObject({
      hireDate: "2024-02-01",
      dateOfBirth: "1990-01-05",
    });
    const [iso] = check([row]);
    expect(iso!.problems.map((p) => p.message)).toEqual([
      "Date of birth must be a valid date (YYYY-MM-DD)",
      "Hire date must be a valid date (YYYY-MM-DD)",
    ]);
    row[13] = "31/02/2024";
    const [bad] = check([row], "DD/MM/YYYY");
    expect(bad!.problems.map((p) => p.message)).toEqual([
      "Hire date must be a valid date (DD/MM/YYYY)",
    ]);
  });

  it("strips the export's formula guard before validating", () => {
    const row = [...goodRow];
    row[5] = "'+880 1711 000000";
    const [r] = check([row]);
    expect(r!.values?.contactNo).toBe("+880 1711 000000");
  });

  it("flags the later row of a repeated employee number or email (case-insensitive)", () => {
    const second = [...goodRow];
    second[4] = "AYESHA@example.COM";
    const third = [...goodRow];
    third[0] = "E003";
    third[4] = "other@example.com";
    const rows = check([goodRow, second, third, [...third]]);
    expect(rows[0]!.problems).toEqual([]);
    expect(rows[1]!.problems.map((p) => p.message)).toEqual([
      ROW_MESSAGES.sameNumberAs(2),
      ROW_MESSAGES.sameEmailAs(2),
    ]);
    expect(rows[2]!.problems).toEqual([]);
    expect(rows[3]!.problems.map((p) => p.message)).toEqual([
      ROW_MESSAGES.sameNumberAs(4),
      ROW_MESSAGES.sameEmailAs(4),
    ]);
  });

  it("flags non-empty cells beyond the header", () => {
    const [r] = check([[...goodRow, "", "surprise"]]);
    expect(r!.problems).toEqual([
      { column: null, field: null, message: ROW_MESSAGES.extraCells },
    ]);
    const [ok] = check([[...goodRow, ""]]);
    expect(ok!.problems).toEqual([]);
  });
});

describe("errorReportCsv", () => {
  it("is the error rows as uploaded plus an Error column, or null", () => {
    const file = loadImportFile(enc("a,b\n=x,1\n2,2\n"));
    const report = errorReportCsv(file, [
      {
        cells: file.rows[0]!.cells,
        problems: [{ column: "b", field: null, message: "Bad" }],
      },
      { cells: file.rows[1]!.cells, problems: [] },
    ]);
    expect(report).toBe(
      toCsv([
        ["a", "b", "Error"],
        ["=x", "1", "b: Bad"],
      ]),
    );
    expect(errorReportCsv(file, [])).toBeNull();
  });
});
