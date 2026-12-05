import "server-only";

import { createHash } from "node:crypto";
import {
  IMPORT_FIELD_HEADERS,
  IMPORT_FIELDS,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_ROWS,
  IMPORT_REQUIRED_FIELDS,
  type ImportAnalysis,
  type ImportColumn,
  type ImportDateFormat,
  type ImportDelimiter,
  type ImportField,
  type ImportMapping,
  type ImportProblem,
} from "@/contracts/data";
import {
  IMPORT_MAX_COLUMNS,
  importRowSchema,
  normaliseToken,
  type ImportRowValues,
} from "@/lib/validation/data";
import { validationError } from "../errors";
import { fullName } from "../shared";
import {
  CsvFormatError,
  decodeCsvBytes,
  detectDelimiter,
  parseCsv,
  restoreFormula,
  toCsv,
} from "./csv";

// The database-free half of the import (ADR-0012): read the file, suggest and
// check the column mapping, validate each row, find duplicates within the file.

export const FILE_MESSAGES = {
  noFile: "Choose a CSV file to import.",
  notCsv:
    "This file isn't a CSV. In your spreadsheet, use Save as > CSV UTF-8.",
  empty: "This file has no rows. Add data under the header row and try again.",
  headerOnly: "We found the column headers but no data rows.",
  encoding:
    "Some characters couldn't be read. Save the file as CSV UTF-8 and upload it again.",
  tooBig: "This file is over 5 MB or 5,000 rows. Split it into smaller files.",
  unclosedQuote:
    "A quoted value in this file never ends. Check the quotes and upload it again.",
  tooManyColumns: `This file has more than ${IMPORT_MAX_COLUMNS} columns. Check it is the right file.`,
  duplicateHeader: (name: string) =>
    `Two columns are called "${name}". Rename one in your file.`,
} as const;

export const MAPPING_MESSAGES = {
  noSuchColumn: (index: number) =>
    `Column ${index + 1} doesn't exist in this file.`,
  columnUsedTwice: (header: string) =>
    `The column "${header}" is mapped to more than one field.`,
  requiredUnmapped: (fields: readonly ImportField[]) =>
    `Required field not mapped: ${fields
      .map((f) => IMPORT_FIELD_HEADERS[f])
      .join(", ")}`,
} as const;

export const ROW_MESSAGES = {
  extraCells: "This row has more cells than the header row.",
  sameNumberAs: (row: number) => `Same employee number as row ${row}.`,
  sameEmailAs: (row: number) => `Same email as row ${row}.`,
} as const;

export interface FileRow {
  /** Record number; the header is 1. */
  row: number;
  cells: string[];
}

export interface LoadedFile {
  delimiter: ImportDelimiter;
  header: string[];
  rows: FileRow[];
  /** SHA-256 of the uploaded bytes, part of the plan fingerprint. */
  fileHash: string;
}

const fileError = (message: string) => validationError({ file: [message] });

const isBlankRecord = (cells: readonly string[]) =>
  cells.every((c) => c.trim() === "");

/** Decodes, parses and checks a file. Throws VALIDATION on `file`. */
export function loadImportFile(bytes: Uint8Array | null): LoadedFile {
  if (!bytes || bytes.length === 0) {
    throw fileError(bytes ? FILE_MESSAGES.empty : FILE_MESSAGES.noFile);
  }
  if (bytes.length > IMPORT_MAX_BYTES) throw fileError(FILE_MESSAGES.tooBig);

  let records: string[][];
  let delimiter: ImportDelimiter;
  try {
    const text = decodeCsvBytes(bytes);
    if (text.includes("�")) throw fileError(FILE_MESSAGES.encoding);
    delimiter = detectDelimiter(text);
    records = parseCsv(text, delimiter);
  } catch (e) {
    if (e instanceof CsvFormatError) {
      throw fileError(
        e.kind === "not-csv"
          ? FILE_MESSAGES.notCsv
          : e.kind === "encoding"
            ? FILE_MESSAGES.encoding
            : FILE_MESSAGES.unclosedQuote,
      );
    }
    throw e;
  }

  const headerIndex = records.findIndex((r) => !isBlankRecord(r));
  if (headerIndex === -1) throw fileError(FILE_MESSAGES.empty);
  const header = records[headerIndex]!.map((h) => restoreFormula(h).trim());
  if (header.length > IMPORT_MAX_COLUMNS) {
    throw fileError(FILE_MESSAGES.tooManyColumns);
  }
  const seen = new Set<string>();
  for (const h of header) {
    const key = h.toLowerCase();
    if (key === "") continue;
    if (seen.has(key)) throw fileError(FILE_MESSAGES.duplicateHeader(h));
    seen.add(key);
  }

  const rows: FileRow[] = [];
  for (let i = headerIndex + 1; i < records.length; i++) {
    const cells = records[i]!;
    if (isBlankRecord(cells)) continue;
    rows.push({ row: i + 1, cells });
  }
  if (rows.length === 0) throw fileError(FILE_MESSAGES.headerOnly);
  if (rows.length > IMPORT_MAX_ROWS) throw fileError(FILE_MESSAGES.tooBig);

  return {
    delimiter,
    header,
    rows,
    fileHash: createHash("sha256").update(bytes).digest("hex"),
  };
}

/** Header spellings per field, compared with normaliseToken. */
const HEADER_ALIASES: Readonly<Record<ImportField, readonly string[]>> = {
  employeeNumber: [
    "employeenumber",
    "employeeno",
    "employeenum",
    "empno",
    "employeeid",
    "empid",
    "staffnumber",
    "staffno",
    "staffid",
    "personnelnumber",
  ],
  firstName: ["firstname", "givenname", "forename", "first"],
  middleName: ["middlename", "middlenames", "middle"],
  lastName: ["lastname", "surname", "familyname", "last"],
  email: ["email", "emailaddress", "workemail", "mail"],
  contactNo: [
    "contactnumber",
    "contactno",
    "phone",
    "phonenumber",
    "mobile",
    "mobilenumber",
    "telephone",
    "tel",
  ],
  dateOfBirth: ["dateofbirth", "dob", "birthdate", "birthday"],
  gender: ["gender", "sex"],
  maritalStatus: ["maritalstatus", "marital"],
  country: ["country"],
  homeTown: ["hometown", "town", "city"],
  department: ["department", "dept", "departmentname"],
  position: ["position", "jobtitle", "title", "designation", "role"],
  hireDate: [
    "hiredate",
    "startdate",
    "start",
    "dateofhire",
    "joiningdate",
    "joindate",
    "datejoined",
    "dateofjoining",
  ],
  employmentType: ["employmenttype", "contracttype"],
  status: ["status", "employmentstatus"],
};

/** Field per header by name and common aliases; each field used once. */
export function suggestMapping(header: readonly string[]): ImportMapping {
  const mapping: ImportMapping = {};
  const used = new Set<number>();
  for (const field of IMPORT_FIELDS) {
    const aliases = HEADER_ALIASES[field];
    const index = header.findIndex(
      (h, i) => !used.has(i) && aliases.includes(normaliseToken(h)),
    );
    if (index !== -1) {
      mapping[field] = index;
      used.add(index);
    }
  }
  return mapping;
}

function unmappedRequired(mapping: ImportMapping): ImportField[] {
  return IMPORT_REQUIRED_FIELDS.filter((f) => mapping[f] === undefined);
}

export function analyzeFile(file: LoadedFile): ImportAnalysis {
  const suggested = suggestMapping(file.header);
  const fieldByIndex = new Map(
    Object.entries(suggested).map(([f, i]) => [i, f as ImportField]),
  );
  const columns: ImportColumn[] = file.header.map((header, index) => {
    const samples: string[] = [];
    for (const r of file.rows) {
      const v = restoreFormula(r.cells[index] ?? "").trim();
      if (v !== "") samples.push(v);
      if (samples.length === 3) break;
    }
    return {
      index,
      header,
      samples,
      suggestedField: fieldByIndex.get(index) ?? null,
    };
  });
  return {
    delimiter: file.delimiter,
    rowCount: file.rows.length,
    columns,
    suggestedMapping: suggested,
    unmappedRequired: unmappedRequired(suggested),
  };
}

/** The mapping to use (given or suggested), checked. Throws VALIDATION on `mapping`. */
export function resolveMapping(
  file: LoadedFile,
  given: ImportMapping | null | undefined,
): ImportMapping {
  const mapping = given ?? suggestMapping(file.header);
  const errors: string[] = [];
  const byColumn = new Map<number, ImportField>();
  for (const field of IMPORT_FIELDS) {
    const index = mapping[field];
    if (index === undefined) continue;
    if (index >= file.header.length) {
      errors.push(MAPPING_MESSAGES.noSuchColumn(index));
    } else if (byColumn.has(index)) {
      errors.push(
        MAPPING_MESSAGES.columnUsedTwice(
          file.header[index] || `Column ${index + 1}`,
        ),
      );
    }
    byColumn.set(index, field);
  }
  const missing = unmappedRequired(mapping);
  if (missing.length > 0)
    errors.push(MAPPING_MESSAGES.requiredUnmapped(missing));
  if (errors.length > 0) throw validationError({ mapping: errors });
  return mapping;
}

export interface CheckedRow {
  row: number;
  cells: string[];
  name: string | null;
  employeeNumber: string | null;
  /** Lower-cased, or null. */
  email: string | null;
  /** Null when the row failed validation. */
  values: ImportRowValues | null;
  problems: ImportProblem[];
}

/** The cell for a field: formula guard removed, trimmed; undefined if unmapped. */
function cellOf(
  r: FileRow,
  mapping: ImportMapping,
  field: ImportField,
): string | undefined {
  const index = mapping[field];
  if (index === undefined) return undefined;
  return restoreFormula(r.cells[index] ?? "").trim();
}

/**
 * Validates every row against the import rules (same messages as the form)
 * and flags a repeated employee number or email on the later row.
 */
export function checkRows(
  file: LoadedFile,
  mapping: ImportMapping,
  dateFormat: ImportDateFormat,
): CheckedRow[] {
  const schema = importRowSchema(dateFormat);
  const columnOf = (field: ImportField | null) => {
    if (!field) return null;
    const index = mapping[field];
    return index === undefined
      ? null
      : file.header[index] || `Column ${index + 1}`;
  };
  const firstByNumber = new Map<string, number>();
  const firstByEmail = new Map<string, number>();

  return file.rows.map((r): CheckedRow => {
    const raw: Partial<Record<ImportField, string>> = {};
    for (const field of IMPORT_FIELDS) {
      const v = cellOf(r, mapping, field);
      if (v !== undefined) raw[field] = v;
    }
    const problems: ImportProblem[] = [];
    if (
      r.cells.length > file.header.length &&
      r.cells.slice(file.header.length).some((c) => c.trim() !== "")
    ) {
      problems.push({
        column: null,
        field: null,
        message: ROW_MESSAGES.extraCells,
      });
    }

    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        const field =
          typeof key === "string" &&
          (IMPORT_FIELDS as readonly string[]).includes(key)
            ? (key as ImportField)
            : null;
        problems.push({
          column: columnOf(field),
          field,
          message: issue.message,
        });
      }
    }

    const employeeNumber = raw.employeeNumber || null;
    const email = raw.email ? raw.email.toLowerCase() : null;
    if (employeeNumber) {
      const first = firstByNumber.get(employeeNumber);
      if (first === undefined) firstByNumber.set(employeeNumber, r.row);
      else {
        problems.push({
          column: columnOf("employeeNumber"),
          field: "employeeNumber",
          message: ROW_MESSAGES.sameNumberAs(first),
        });
      }
    }
    if (email) {
      const first = firstByEmail.get(email);
      if (first === undefined) firstByEmail.set(email, r.row);
      else {
        problems.push({
          column: columnOf("email"),
          field: "email",
          message: ROW_MESSAGES.sameEmailAs(first),
        });
      }
    }

    const name =
      raw.firstName || raw.lastName
        ? fullName({
            firstName: raw.firstName ?? "",
            middleName: raw.middleName,
            lastName: raw.lastName ?? "",
          })
        : null;
    return {
      row: r.row,
      cells: r.cells,
      name,
      employeeNumber,
      email,
      values: problems.length === 0 && parsed.success ? parsed.data : null,
      problems,
    };
  });
}

/** The error rows as uploaded, plus an "Error" column; null when none. */
export function errorReportCsv(
  file: LoadedFile,
  rows: readonly { cells: string[]; problems: readonly ImportProblem[] }[],
): string | null {
  const bad = rows.filter((r) => r.problems.length > 0);
  if (bad.length === 0) return null;
  const width = file.header.length;
  const pad = (cells: readonly string[]) =>
    Array.from({ length: width }, (_, i) => restoreFormula(cells[i] ?? ""));
  return toCsv([
    [...file.header, "Error"],
    ...bad.map((r) => [
      ...pad(r.cells),
      r.problems
        .map((p) => (p.column ? `${p.column}: ${p.message}` : p.message))
        .join("; "),
    ]),
  ]);
}
