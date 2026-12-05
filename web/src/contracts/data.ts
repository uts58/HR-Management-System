import type { Actor, EmployeeId, IsoDate, UtcTimestamp } from "./common";
import type {
  EmploymentStatus,
  EmploymentType,
  Gender,
  MaritalStatus,
} from "./employee";
import type { LeaveStatus, LeaveType } from "./leave";

// ---------------------------------------------------------------------------
// CSV import of employees and full data export (issue #32, ADR-0012).
// HR_ADMIN only. Spec: docs/design/csv-import.md.
//
// Transport: plain route handlers, not server actions, so the 5 MB upload cap
// applies to these routes only (ADR-0012 §3).
//
//   POST DATA_ROUTES.analyzeImport  multipart: file           -> ImportAnalysis
//   POST DATA_ROUTES.dryRunImport   multipart: file, options  -> ImportReport
//   POST DATA_ROUTES.commitImport   multipart: file, options  -> CommitImportResult
//   GET  DATA_ROUTES.export?format=&entity=&includeTerminated= -> file download
//   GET  DATA_ROUTES.template                                -> employees CSV
//
// The three POSTs always answer with an `ActionResult<T>` JSON body (same
// shape as server actions) and a matching status: 200 ok, 400 VALIDATION,
// 401 UNAUTHENTICATED, 403 FORBIDDEN (also a cross-origin POST), 409 CONFLICT,
// 413 file too large, 500 INTERNAL. `options` is a JSON string
// (ImportOptions, or CommitImportOptions for commit). A file problem comes
// back as VALIDATION with `fieldErrors.file`; a bad mapping as
// `fieldErrors.mapping`.
// The GETs answer with the file on success and the same JSON error body
// otherwise.
// ---------------------------------------------------------------------------

export const DATA_ROUTES = {
  analyzeImport: "/api/data/import/analyze",
  dryRunImport: "/api/data/import/dry-run",
  commitImport: "/api/data/import/commit",
  export: "/api/data/export",
  template: "/api/data/template",
} as const;

/** Multipart field names for the import POSTs. */
export const IMPORT_FORM_FIELDS = { file: "file", options: "options" } as const;

/** Owner decision Q7 (2026-12-04). */
export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 5_000;

/**
 * Importable employee fields, in template (and employee CSV export) column
 * order. There is no username: import never creates logins (Q1).
 */
export const IMPORT_FIELDS = [
  "employeeNumber",
  "firstName",
  "middleName",
  "lastName",
  "email",
  "contactNo",
  "dateOfBirth",
  "gender",
  "maritalStatus",
  "country",
  "homeTown",
  "department",
  "position",
  "hireDate",
  "employmentType",
  "status",
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

/** Column header per field: the template and employee CSV export use these. */
export const IMPORT_FIELD_HEADERS: Readonly<Record<ImportField, string>> = {
  employeeNumber: "Employee number",
  firstName: "First name",
  middleName: "Middle name",
  lastName: "Last name",
  email: "Email",
  contactNo: "Contact number",
  dateOfBirth: "Date of birth",
  gender: "Gender",
  maritalStatus: "Marital status",
  country: "Country",
  homeTown: "Home town",
  department: "Department",
  position: "Position",
  hireDate: "Hire date",
  employmentType: "Employment type",
  status: "Status",
};

/** Owner decision Q3: everything else is optional, validated if present. */
export const IMPORT_REQUIRED_FIELDS = [
  "employeeNumber",
  "firstName",
  "lastName",
  "department",
  "position",
  "hireDate",
] as const satisfies readonly ImportField[];

/** `03/04/2026` is ambiguous, so HR picks the format; export always writes ISO. */
export const IMPORT_DATE_FORMATS = ["YYYY-MM-DD", "DD/MM/YYYY"] as const;
export type ImportDateFormat = (typeof IMPORT_DATE_FORMATS)[number];

/** People already in the system: leave them alone (default) or update them. */
export const IMPORT_EXISTING_MODES = ["skip", "update"] as const;
export type ImportExistingMode = (typeof IMPORT_EXISTING_MODES)[number];

/** Department or position names not in the system. */
export const IMPORT_UNKNOWN_ORG_MODES = ["create", "error"] as const;
export type ImportUnknownOrgMode = (typeof IMPORT_UNKNOWN_ORG_MODES)[number];

export type ImportDelimiter = "," | ";";

/** Field -> 0-based column index in the file. Unlisted fields are not imported. */
export type ImportMapping = Partial<Record<ImportField, number>>;

export interface ImportOptions {
  /** Omitted or null: the suggested mapping from analysis. */
  mapping?: ImportMapping | null;
  /** Default "YYYY-MM-DD". */
  dateFormat?: ImportDateFormat;
  /** Default "skip": existing people are never overwritten by accident. */
  existing?: ImportExistingMode;
  /** Default "create". */
  unknownOrg?: ImportUnknownOrgMode;
  /**
   * Default false: commit refuses (CONFLICT) while any row has an error.
   * True imports the valid rows and skips the rest. Doesn't change the report.
   */
  skipInvalidRows?: boolean;
}

export interface CommitImportOptions extends ImportOptions {
  /** `ImportReport.fingerprint` from the dry run the user confirmed. */
  expectedFingerprint: string;
}

export interface ImportColumn {
  /** 0-based; the value used in ImportMapping. */
  index: number;
  /** As in the file (trimmed); "" for a blank header cell. */
  header: string;
  /** Up to 3 non-empty values from the first rows. */
  samples: string[];
  suggestedField: ImportField | null;
}

export interface ImportAnalysis {
  delimiter: ImportDelimiter;
  /** Data rows (blank lines not counted). */
  rowCount: number;
  columns: ImportColumn[];
  suggestedMapping: ImportMapping;
  /** Required fields the suggested mapping leaves out. */
  unmappedRequired: ImportField[];
}

export type ImportRowOutcome = "create" | "update" | "skip" | "error";

export interface ImportProblem {
  /** Header of the file column, or null for a row-level problem. */
  column: string | null;
  field: ImportField | null;
  message: string;
}

export interface ImportRowReport {
  /** Record number in the file; the header is row 1. */
  row: number;
  /** Full name from the file, or null when both name cells are blank. */
  name: string | null;
  employeeNumber: string | null;
  outcome: ImportRowOutcome;
  /** The matching employee for update/skip (and some errors). */
  existingEmployeeId: EmployeeId | null;
  /** Every problem on the row; non-empty exactly when outcome is "error". */
  problems: ImportProblem[];
  /** E.g. possible duplicate by name; never blocks the import. */
  warnings: string[];
}

export interface ImportReport {
  /**
   * Hash of the plan (file, options, matched records). Pass it to commit as
   * `expectedFingerprint`; commit re-plans and answers "stale" if it differs.
   */
  fingerprint: string;
  totalRows: number;
  counts: {
    create: number;
    update: number;
    /** Rows matching an existing employee that will be left as they are. */
    skipExisting: number;
    error: number;
    /** Rows with at least one warning. */
    warning: number;
  };
  /** Names that will be created (unknownOrg "create"), first spelling seen. */
  newDepartments: string[];
  newPositions: string[];
  /** One per data row, in file order. */
  rows: ImportRowReport[];
  /**
   * The rows with errors as they were in the file plus an "Error" column,
   * ready to fix and re-import (UTF-8 with BOM). Null when there are none.
   */
  errorReportCsv: string | null;
}

export type CommitImportResult =
  | {
      status: "committed";
      counts: { created: number; updated: number; skipped: number };
      createdDepartments: string[];
      createdPositions: string[];
    }
  | {
      /** Data changed since the dry run; nothing was written. Show this report. */
      status: "stale";
      report: ImportReport;
    };

export const EXPORT_FORMATS = ["csv", "json"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** "all" as CSV is a ZIP with one CSV per entity. */
export const EXPORT_ENTITIES = [
  "all",
  "employees",
  "departments",
  "positions",
  "leave",
] as const;
export type ExportEntity = (typeof EXPORT_ENTITIES)[number];

export interface ExportQuery {
  format: ExportFormat;
  /** Default "all". */
  entity?: ExportEntity;
  /** Default true. False also leaves out terminated employees' leave. */
  includeTerminated?: boolean;
}

/** Employee CSV columns = template columns = IMPORT_FIELDS order. */
export const EMPLOYEE_CSV_HEADERS: readonly string[] = IMPORT_FIELDS.map(
  (f) => IMPORT_FIELD_HEADERS[f],
);
export const DEPARTMENT_CSV_HEADERS = ["Name"] as const;
export const POSITION_CSV_HEADERS = ["Name"] as const;
export const LEAVE_CSV_HEADERS = [
  "Employee number",
  "Employee name",
  "Leave type",
  "Start date",
  "End date",
  "Reason",
  "Status",
  "Requested at",
  "Decided at",
  "Decided by",
  "Self approved",
] as const;

/** JSON export (codes, not labels; instants in UTC ISO 8601). */
export interface ExportedEmployee {
  id: EmployeeId;
  employeeNumber: string | null;
  firstName: string;
  middleName: string | null;
  lastName: string;
  email: string | null;
  contactNo: string | null;
  dateOfBirth: IsoDate | null;
  gender: Gender | null;
  maritalStatus: MaritalStatus | null;
  country: string | null;
  homeTown: string | null;
  department: string | null;
  position: string | null;
  hireDate: IsoDate | null;
  employmentType: EmploymentType;
  status: EmploymentStatus;
  terminatedAt: UtcTimestamp | null;
  /** Login username, if the employee has a login. JSON only. */
  username: string | null;
  createdAt: UtcTimestamp;
}

export interface ExportedOrgUnit {
  id: number;
  name: string;
}

export interface ExportedLeaveRequest {
  id: number;
  employeeId: EmployeeId;
  employeeNumber: string | null;
  employeeName: string;
  leaveType: LeaveType;
  startDate: IsoDate | null;
  endDate: IsoDate | null;
  reason: string | null;
  status: LeaveStatus;
  createdAt: UtcTimestamp;
  decidedAt: UtcTimestamp | null;
  /** Display name of the deciding login. */
  decidedBy: string | null;
  selfApproved: boolean;
}

export interface DataExport {
  /** Bumped on a breaking change to this shape. */
  formatVersion: 1;
  exportedAt: UtcTimestamp;
  /** Only the requested entity is present unless entity is "all". */
  employees?: ExportedEmployee[];
  departments?: ExportedOrgUnit[];
  positions?: ExportedOrgUnit[];
  leaveRequests?: ExportedLeaveRequest[];
}

export interface ImportFileInput {
  bytes: Uint8Array;
}

export interface DownloadFile {
  fileName: string;
  contentType: string;
  body: Uint8Array;
}

export interface DataService {
  analyzeImport(actor: Actor, file: ImportFileInput): Promise<ImportAnalysis>;

  /** Writes nothing. */
  dryRunImport(
    actor: Actor,
    file: ImportFileInput,
    options: ImportOptions,
  ): Promise<ImportReport>;

  /**
   * One transaction: all of it or none of it. CONFLICT while errors remain
   * and skipInvalidRows is off.
   */
  commitImport(
    actor: Actor,
    file: ImportFileInput,
    options: CommitImportOptions,
  ): Promise<CommitImportResult>;

  /** Writes one EXPORT audit entry. */
  exportData(actor: Actor, query: ExportQuery): Promise<DownloadFile>;

  importTemplate(actor: Actor): Promise<DownloadFile>;
}
