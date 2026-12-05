import { z } from "zod";
import type { IsoDate } from "@/contracts/common";
import {
  EXPORT_ENTITIES,
  EXPORT_FORMATS,
  IMPORT_DATE_FORMATS,
  IMPORT_EXISTING_MODES,
  IMPORT_FIELDS,
  IMPORT_UNKNOWN_ORG_MODES,
  type ImportDateFormat,
} from "@/contracts/data";
import {
  COUNTRIES,
  EMPLOYEE_NUMBER_MAX,
  EMPLOYMENT_STATUSES,
  EMPLOYMENT_STATUS_LABELS,
  EMPLOYMENT_TYPES,
  EMPLOYMENT_TYPE_LABELS,
  GENDERS,
  GENDER_LABELS,
  MARITAL_STATUSES,
  MARITAL_STATUS_LABELS,
} from "@/contracts/employee";
import { isBeforeTodayLenient, isIsoDate } from "@/lib/dates";
import {
  MAX_INPUT_DATE,
  MIN_INPUT_DATE,
  optionalText,
  requiredText,
} from "./common";
import {
  CONTACT_NO_MAX,
  CONTACT_NO_RULES,
  DATE_OF_BIRTH_NOT_PAST,
  EMAIL_INVALID,
  EMAIL_MAX,
  EMAIL_TOO_LONG,
  NAME_MAX,
} from "./employee";
import { ORG_NAME_MAX } from "./org";

// ---------------------------------------------------------------------------
// CSV import (ADR-0012). One row is validated with the same limits and
// messages as the employee form, but only the owner's required fields (Q3)
// are required; everything else is checked only when the cell has a value.
// Blank cells come out as null, so "update existing" never erases data.
// ---------------------------------------------------------------------------

/** A file wider than this is not an employee sheet. */
export const IMPORT_MAX_COLUMNS = 200;

const isBlank = (v: unknown): boolean =>
  v == null || (typeof v === "string" && v.trim() === "");

/** Lower-case letters and digits only: "Full-time" = "FULL_TIME" = "full time". */
export const normaliseToken = (s: string): string =>
  s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Accepts the code or the label, case and punctuation ignored. */
function enumCell<const T extends readonly [string, ...string[]]>(
  values: T,
  labels: Readonly<Record<T[number], string>>,
  label: string,
  aliases: Readonly<Record<string, T[number]>> = {},
) {
  const lookup = new Map<string, T[number]>();
  for (const code of values as readonly T[number][]) {
    lookup.set(normaliseToken(code), code);
    lookup.set(normaliseToken(labels[code]), code);
  }
  for (const [alias, code] of Object.entries(aliases)) {
    lookup.set(normaliseToken(alias), code);
  }
  const message = `${label} must be one of: ${values
    .map((v) => labels[v as T[number]])
    .join(", ")}`;
  return z
    .preprocess(
      (v) =>
        isBlank(v)
          ? null
          : typeof v === "string"
            ? (lookup.get(normaliseToken(v)) ?? v)
            : v,
      z.enum(values, { error: message }).nullable(),
    )
    .optional()
    .transform((v) => v ?? null);
}

const COUNTRY_LABELS = Object.fromEntries(COUNTRIES.map((c) => [c, c])) as {
  [K in (typeof COUNTRIES)[number]]: string;
};

const DMY_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

/** The cell as YYYY-MM-DD in the chosen format, or null if it doesn't fit. */
export function importDateToIso(
  value: string,
  format: ImportDateFormat,
): IsoDate | null {
  if (format === "DD/MM/YYYY") {
    const m = DMY_RE.exec(value);
    if (!m) return null;
    const iso = `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
    return isIsoDate(iso) ? iso : null;
  }
  return isIsoDate(value) ? value : null;
}

function dateCell(
  label: string,
  format: ImportDateFormat,
  { required = false, past = false }: { required?: boolean; past?: boolean },
) {
  return z
    .preprocess((v) => (isBlank(v) ? null : v), z.string().trim().nullable())
    .optional()
    .transform((v, ctx): IsoDate | null => {
      if (v == null) {
        if (required) {
          ctx.addIssue({ code: "custom", message: `${label} is required` });
          return z.NEVER;
        }
        return null;
      }
      const iso = importDateToIso(v, format);
      if (!iso) {
        ctx.addIssue({
          code: "custom",
          message: `${label} must be a valid date (${format})`,
        });
        return z.NEVER;
      }
      if (iso < MIN_INPUT_DATE || iso > MAX_INPUT_DATE) {
        ctx.addIssue({
          code: "custom",
          message: `${label} must be between 1900 and 2100`,
        });
        return z.NEVER;
      }
      if (past && !isBeforeTodayLenient(iso)) {
        ctx.addIssue({ code: "custom", message: DATE_OF_BIRTH_NOT_PAST });
        return z.NEVER;
      }
      return iso;
    });
}

const optionalEmail = z
  .preprocess(
    (v) => (isBlank(v) ? null : v),
    z
      .string()
      .trim()
      .max(EMAIL_MAX, { error: EMAIL_TOO_LONG })
      .toLowerCase()
      .pipe(z.email({ error: EMAIL_INVALID }))
      .nullable(),
  )
  .optional()
  .transform((v) => v ?? null);

const optionalContactNo = optionalText(
  "Contact number",
  CONTACT_NO_MAX,
).superRefine((v, ctx) => {
  if (v == null) return;
  for (const rule of CONTACT_NO_RULES) {
    if (!rule.test(v)) ctx.addIssue({ code: "custom", message: rule.message });
  }
});

/** Validates one row's mapped cells (strings, already trimmed). */
export function importRowSchema(dateFormat: ImportDateFormat) {
  return z.object({
    employeeNumber: requiredText("Employee number", EMPLOYEE_NUMBER_MAX),
    firstName: requiredText("First name", NAME_MAX),
    middleName: optionalText("Middle name", NAME_MAX),
    lastName: requiredText("Last name", NAME_MAX),
    email: optionalEmail,
    contactNo: optionalContactNo,
    dateOfBirth: dateCell("Date of birth", dateFormat, { past: true }),
    gender: enumCell(GENDERS, GENDER_LABELS, "Gender", {
      M: "MALE",
      F: "FEMALE",
    }),
    maritalStatus: enumCell(
      MARITAL_STATUSES,
      MARITAL_STATUS_LABELS,
      "Marital status",
    ),
    country: enumCell(COUNTRIES, COUNTRY_LABELS, "Country"),
    homeTown: optionalText("Home town", NAME_MAX),
    department: requiredText("Department", ORG_NAME_MAX),
    position: requiredText("Position", ORG_NAME_MAX),
    hireDate: dateCell("Hire date", dateFormat, { required: true }),
    employmentType: enumCell(
      EMPLOYMENT_TYPES,
      EMPLOYMENT_TYPE_LABELS,
      "Employment type",
    ),
    status: enumCell(EMPLOYMENT_STATUSES, EMPLOYMENT_STATUS_LABELS, "Status"),
  });
}

export type ImportRowValues = z.output<ReturnType<typeof importRowSchema>>;

const mappingSchema = z.partialRecord(
  z.enum(IMPORT_FIELDS, { error: "Unknown field in the column mapping" }),
  z
    .number({ error: "Column mapping must use column numbers" })
    .int({ error: "Column mapping must use column numbers" })
    .min(0, { error: "Column mapping must use column numbers" })
    .max(IMPORT_MAX_COLUMNS - 1, {
      error: "Column mapping must use column numbers",
    }),
);

export const importOptionsSchema = z.object({
  mapping: mappingSchema.nullable().optional(),
  dateFormat: z
    .enum(IMPORT_DATE_FORMATS, { error: "Select a date format" })
    .default("YYYY-MM-DD"),
  existing: z
    .enum(IMPORT_EXISTING_MODES, {
      error: "Choose what to do with existing people",
    })
    .default("skip"),
  unknownOrg: z
    .enum(IMPORT_UNKNOWN_ORG_MODES, {
      error: "Choose what to do with new departments and positions",
    })
    .default("create"),
  skipInvalidRows: z.boolean({ error: "Must be true or false" }).default(false),
});

export type ParsedImportOptions = z.output<typeof importOptionsSchema>;

export const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/;

export const commitImportOptionsSchema = importOptionsSchema.extend({
  expectedFingerprint: z
    .string({ error: "Check the file before importing it" })
    .regex(FINGERPRINT_PATTERN, {
      error: "Check the file before importing it",
    }),
});

export const exportQuerySchema = z.object({
  format: z.enum(EXPORT_FORMATS, { error: "Choose CSV or JSON" }),
  entity: z
    .enum(EXPORT_ENTITIES, { error: "Choose what to export" })
    .default("all"),
  includeTerminated: z
    .preprocess(
      (v) => (v === "true" ? true : v === "false" ? false : v),
      z.boolean({ error: "includeTerminated must be true or false" }),
    )
    .default(true),
});
