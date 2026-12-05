import type { ActionResult, AppError } from "@/contracts/common";
import {
  DATA_ROUTES,
  IMPORT_FIELD_HEADERS,
  IMPORT_FIELDS,
  IMPORT_MAX_BYTES,
  IMPORT_REQUIRED_FIELDS,
  type ExportEntity,
  type ExportFormat,
  type ImportAnalysis,
  type ImportField,
  type ImportMapping,
  type ImportReport,
  type ImportRowReport,
} from "@/contracts/data";

// Pure state helpers for the CSV import wizard (spec docs/design/csv-import.md).
// No React here so they can be unit tested.

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

export const IMPORT_STEPS = [
  "Upload",
  "Map columns",
  "Check data",
  "Confirm",
  "Result",
] as const;
export type ImportStepNumber = 1 | 2 | 3 | 4 | 5;

export function stepTitle(step: ImportStepNumber): string {
  return `Step ${step} of ${IMPORT_STEPS.length}: ${IMPORT_STEPS[step - 1]}`;
}

// ---------------------------------------------------------------------------
// Column mapping (W2)
// ---------------------------------------------------------------------------

/** Per column: a field, "skip" ("Don't import"), or null (no choice yet). */
export type ColumnChoice = ImportField | "skip" | null;
export type MappingState = ColumnChoice[];

/** One entry per column, from the server's suggestion. */
export function initialMapping(analysis: ImportAnalysis): MappingState {
  const state: MappingState = analysis.columns.map(() => null);
  for (const field of IMPORT_FIELDS) {
    const index = analysis.suggestedMapping[field];
    if (index !== undefined && index >= 0 && index < state.length) {
      state[index] = field;
    }
  }
  return state;
}

/** Each field can be used once: choosing it elsewhere clears the old column. */
export function chooseField(
  state: MappingState,
  column: number,
  choice: ColumnChoice,
): MappingState {
  return state.map((current, i) => {
    if (i === column) return choice;
    if (choice !== null && choice !== "skip" && current === choice) return null;
    return current;
  });
}

export function toImportMapping(state: MappingState): ImportMapping {
  const mapping: ImportMapping = {};
  state.forEach((choice, index) => {
    if (choice && choice !== "skip") mapping[choice] = index;
  });
  return mapping;
}

/** Column index that uses `field`, or -1. */
export function columnUsing(state: MappingState, field: ImportField): number {
  return state.indexOf(field);
}

export function unmappedRequired(state: MappingState): ImportField[] {
  return IMPORT_REQUIRED_FIELDS.filter((f) => !state.includes(f));
}

export function mappedCount(state: MappingState): number {
  return state.filter((c) => c !== null && c !== "skip").length;
}

/** Display name of a column: its header, or "Column N" for a blank header. */
export function columnName(header: string, index: number): string {
  return header.trim() === "" ? `Column ${index + 1}` : header;
}

export function requiredUnmappedMessage(fields: readonly ImportField[]) {
  return `Required field not mapped: ${fields
    .map((f) => IMPORT_FIELD_HEADERS[f])
    .join(", ")}`;
}

// ---------------------------------------------------------------------------
// Review (W3)
// ---------------------------------------------------------------------------

export const REVIEW_FILTERS = [
  "error",
  "warning",
  "new",
  "existing",
  "all",
] as const;
export type ReviewFilter = (typeof REVIEW_FILTERS)[number];

export const REVIEW_FILTER_LABELS: Record<ReviewFilter, string> = {
  error: "Errors",
  warning: "Warnings",
  new: "New",
  existing: "Existing",
  all: "All",
};

export const REVIEW_PAGE_SIZE = 25;

export function matchesFilter(
  row: ImportRowReport,
  filter: ReviewFilter,
): boolean {
  switch (filter) {
    case "error":
      return row.outcome === "error";
    case "warning":
      return row.warnings.length > 0;
    case "new":
      return row.outcome === "create";
    case "existing":
      return row.outcome === "update" || row.outcome === "skip";
    case "all":
      return true;
  }
}

export function filterCounts(
  report: ImportReport,
): Record<ReviewFilter, number> {
  return {
    error: report.counts.error,
    warning: report.counts.warning,
    new: report.counts.create,
    existing: report.counts.update + report.counts.skipExisting,
    all: report.totalRows,
  };
}

/** W3 shows errors first; with none, the new rows (W3a); else everything. */
export function defaultFilter(report: ImportReport): ReviewFilter {
  if (report.counts.error > 0) return "error";
  if (report.counts.create > 0) return "new";
  return "all";
}

export interface ReviewPage {
  rows: ImportRowReport[];
  page: number;
  pageCount: number;
  total: number;
  /** 1-based, inclusive; 0 when there are no rows. */
  from: number;
  to: number;
}

export function filterRows(
  rows: readonly ImportRowReport[],
  filter: ReviewFilter,
  page: number,
  pageSize = REVIEW_PAGE_SIZE,
): ReviewPage {
  const matching = rows.filter((r) => matchesFilter(r, filter));
  const pageCount = Math.max(1, Math.ceil(matching.length / pageSize));
  const current = Math.min(Math.max(1, page), pageCount);
  const start = (current - 1) * pageSize;
  const slice = matching.slice(start, start + pageSize);
  return {
    rows: slice,
    page: current,
    pageCount,
    total: matching.length,
    from: slice.length ? start + 1 : 0,
    to: start + slice.length,
  };
}

/** Rows the commit will write (created plus updated). */
export function importableCount(report: ImportReport): number {
  return report.counts.create + report.counts.update;
}

/** Next (confirm) is allowed only with something to import and no blocking errors. */
export function canConfirm(report: ImportReport, skipInvalid: boolean) {
  return (
    importableCount(report) > 0 && (report.counts.error === 0 || skipInvalid)
  );
}

export function outcomeText(row: ImportRowReport): string {
  switch (row.outcome) {
    case "create":
      return "Will be added";
    case "update":
      return "Will update the existing employee";
    case "skip":
      return "Already exists; will be left as it is";
    case "error":
      return "Has errors; can't be imported";
  }
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
}

/** W4 bullet list. */
export function confirmSummary(
  report: ImportReport,
  skipInvalid: boolean,
): string[] {
  const lines: string[] = [];
  const { create, update, skipExisting, error } = report.counts;
  if (create > 0) lines.push(`add ${plural(create, "employee")}`);
  if (update > 0) lines.push(`update ${plural(update, "existing employee")}`);
  const deps = report.newDepartments.length;
  const pos = report.newPositions.length;
  if (deps > 0 || pos > 0) {
    const parts = [
      deps > 0 ? plural(deps, "department") : null,
      pos > 0 ? plural(pos, "position") : null,
    ].filter(Boolean);
    lines.push(`create ${parts.join(" and ")}`);
  }
  if (skipExisting > 0) {
    lines.push(`leave ${plural(skipExisting, "existing employee")} unchanged`);
  }
  if (skipInvalid && error > 0) {
    lines.push(`skip ${plural(error, "row")} with errors`);
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Files and server answers
// ---------------------------------------------------------------------------

export const FILE_TOO_BIG =
  "This file is over 5 MB or 5,000 rows. Split it into smaller files.";
export const FILE_NOT_CSV =
  "This file isn't a CSV. In your spreadsheet, use Save as > CSV UTF-8.";
export const NETWORK_ERROR =
  "We couldn't reach the server. Check your connection and try again.";

/** Client-side check before uploading; the server re-checks everything. */
export function checkFile(file: { name: string; size: number }): string | null {
  if (file.size > IMPORT_MAX_BYTES) return FILE_TOO_BIG;
  if (!/\.(csv|txt)$/i.test(file.name)) return FILE_NOT_CSV;
  return null;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const STATUS_MESSAGES: Partial<Record<AppError["code"], string>> = {
  UNAUTHENTICATED: "Your session has ended. Sign in again to continue.",
  FORBIDDEN: "You don't have permission to import or export data.",
  INTERNAL:
    "Something went wrong on the server. No changes were saved. Try again.",
};

/**
 * The route's `ActionResult` (or a transport failure) as a result the UI can
 * show: 413 becomes the "too big" file error.
 */
export async function readRouteResult<T>(
  response: Response,
): Promise<ActionResult<T>> {
  if (response.status === 413) {
    return {
      ok: false,
      error: {
        code: "VALIDATION",
        message: FILE_TOO_BIG,
        fieldErrors: { file: [FILE_TOO_BIG] },
      },
    };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (body && typeof body === "object" && "ok" in body) {
    const result = body as ActionResult<T>;
    if (result.ok) return result;
    const message = STATUS_MESSAGES[result.error.code] ?? result.error.message;
    return { ok: false, error: { ...result.error, message } };
  }
  return {
    ok: false,
    error: {
      code: "INTERNAL",
      message: STATUS_MESSAGES.INTERNAL!,
    },
  };
}

export const networkFailure = <T>(): ActionResult<T> => ({
  ok: false,
  error: { code: "INTERNAL", message: NETWORK_ERROR },
});

/** File name from a Content-Disposition header, else the fallback. */
export function fileNameFrom(
  disposition: string | null,
  fallback: string,
): string {
  const match = disposition && /filename="?([^";]+)"?/i.exec(disposition);
  return match ? match[1]! : fallback;
}

export function exportUrl(
  format: ExportFormat,
  entity: ExportEntity,
  includeTerminated: boolean,
): string {
  const params = new URLSearchParams({
    format,
    entity,
    includeTerminated: String(includeTerminated),
  });
  return `${DATA_ROUTES.export}?${params}`;
}
