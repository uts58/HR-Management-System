import "server-only";

import {
  DEPARTMENT_CSV_HEADERS,
  EMPLOYEE_CSV_HEADERS,
  LEAVE_CSV_HEADERS,
  POSITION_CSV_HEADERS,
  type DataExport,
  type DownloadFile,
  type ExportEntity,
  type ExportFormat,
  type ExportedEmployee,
  type ExportedLeaveRequest,
  type ExportedOrgUnit,
} from "@/contracts/data";
import {
  EMPLOYMENT_STATUS_LABELS,
  EMPLOYMENT_TYPE_LABELS,
  GENDER_LABELS,
  MARITAL_STATUS_LABELS,
} from "@/contracts/employee";
import { LEAVE_STATUS_LABELS, LEAVE_TYPE_LABELS } from "@/contracts/leave";
import {
  toIsoDate,
  toIsoDateOrNull,
  toIsoInstant,
  toIsoInstantOrNull,
} from "@/lib/dates";
import { db } from "../db";
import { fullName } from "../shared";
import { toCsv } from "./csv";
import { zip } from "./zip";

// Full data export (ADR-0012 §5). Never exported: password hashes, sessions,
// tokens, placeholder login emails (written as blank, Q2).

const PLACEHOLDER_EMAIL_SUFFIX = "@users.invalid";
const realEmail = (email: string | null) =>
  email && !email.toLowerCase().endsWith(PLACEHOLDER_EMAIL_SUFFIX)
    ? email
    : null;

const CSV_TYPE = "text/csv; charset=utf-8";
const JSON_TYPE = "application/json; charset=utf-8";
const ZIP_TYPE = "application/zip";

const encoder = new TextEncoder();

async function loadEmployees(
  includeTerminated: boolean,
): Promise<ExportedEmployee[]> {
  const rows = await db.employee.findMany({
    where: includeTerminated ? {} : { employmentStatus: "ACTIVE" },
    select: {
      id: true,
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
      terminatedAt: true,
      createdAt: true,
      department: { select: { name: true } },
      position: { select: { name: true } },
      user: { select: { username: true } },
    },
    orderBy: { id: "asc" },
  });
  return rows.map((r) => ({
    id: r.id,
    employeeNumber: r.employeeNumber,
    firstName: r.firstName,
    middleName: r.middleName,
    lastName: r.lastName,
    email: realEmail(r.email),
    contactNo: r.contactNo,
    dateOfBirth: toIsoDateOrNull(r.dateOfBirth),
    gender: r.gender,
    maritalStatus: r.maritalStatus,
    country: r.country,
    homeTown: r.homeTown,
    department: r.department?.name ?? null,
    position: r.position?.name ?? null,
    hireDate: toIsoDateOrNull(r.hireDate),
    employmentType: r.employmentType,
    status: r.employmentStatus,
    terminatedAt: toIsoInstantOrNull(r.terminatedAt),
    username: r.user?.username ?? null,
    createdAt: toIsoInstant(r.createdAt),
  }));
}

async function loadOrg(
  kind: "department" | "position",
): Promise<ExportedOrgUnit[]> {
  const args = {
    select: { id: true, name: true },
    orderBy: [{ name: "asc" as const }, { id: "asc" as const }],
  };
  return kind === "department"
    ? db.department.findMany(args)
    : db.position.findMany(args);
}

async function loadLeave(
  includeTerminated: boolean,
): Promise<ExportedLeaveRequest[]> {
  const rows = await db.leaveRequest.findMany({
    where: includeTerminated
      ? {}
      : { employee: { employmentStatus: "ACTIVE" } },
    select: {
      id: true,
      employeeId: true,
      leaveType: true,
      startDate: true,
      endDate: true,
      reason: true,
      status: true,
      createdAt: true,
      decidedAt: true,
      selfApproved: true,
      decidedBy: { select: { name: true } },
      employee: {
        select: {
          employeeNumber: true,
          firstName: true,
          middleName: true,
          lastName: true,
        },
      },
    },
    orderBy: { id: "asc" },
  });
  return rows.map((r) => ({
    id: r.id,
    employeeId: r.employeeId,
    employeeNumber: r.employee.employeeNumber,
    employeeName: fullName(r.employee),
    leaveType: r.leaveType,
    startDate: toIsoDateOrNull(r.startDate),
    endDate: toIsoDateOrNull(r.endDate),
    reason: r.reason,
    status: r.status,
    createdAt: toIsoInstant(r.createdAt),
    decidedAt: toIsoInstantOrNull(r.decidedAt),
    decidedBy: r.decidedBy?.name ?? null,
    selfApproved: r.selfApproved,
  }));
}

/** Same columns, order and enum labels as the import template. */
export function employeesCsv(rows: readonly ExportedEmployee[]): string {
  return toCsv([
    EMPLOYEE_CSV_HEADERS,
    ...rows.map((e) => [
      e.employeeNumber,
      e.firstName,
      e.middleName,
      e.lastName,
      e.email,
      e.contactNo,
      e.dateOfBirth,
      e.gender ? GENDER_LABELS[e.gender] : null,
      e.maritalStatus ? MARITAL_STATUS_LABELS[e.maritalStatus] : null,
      e.country,
      e.homeTown,
      e.department,
      e.position,
      e.hireDate,
      EMPLOYMENT_TYPE_LABELS[e.employmentType],
      EMPLOYMENT_STATUS_LABELS[e.status],
    ]),
  ]);
}

function orgCsv(
  headers: readonly string[],
  rows: readonly ExportedOrgUnit[],
): string {
  return toCsv([headers, ...rows.map((r) => [r.name])]);
}

function leaveCsv(rows: readonly ExportedLeaveRequest[]): string {
  return toCsv([
    LEAVE_CSV_HEADERS,
    ...rows.map((l) => [
      l.employeeNumber,
      l.employeeName,
      LEAVE_TYPE_LABELS[l.leaveType],
      l.startDate,
      l.endDate,
      l.reason,
      LEAVE_STATUS_LABELS[l.status],
      l.createdAt,
      l.decidedAt,
      l.decidedBy,
      l.selfApproved ? "Yes" : "No",
    ]),
  ]);
}

export interface BuiltExport {
  file: DownloadFile;
  /** Records per entity, for the EXPORT audit entry. */
  counts: Record<string, number>;
}

/** Builds the download for one export request. Reads only. */
export async function buildExport(
  query: {
    format: ExportFormat;
    entity: ExportEntity;
    includeTerminated: boolean;
  },
  now = new Date(),
): Promise<BuiltExport> {
  const { format, entity, includeTerminated } = query;
  const want = (e: Exclude<ExportEntity, "all">) =>
    entity === "all" || entity === e;
  const [employees, departments, positions, leaveRequests] = await Promise.all([
    want("employees") ? loadEmployees(includeTerminated) : undefined,
    want("departments") ? loadOrg("department") : undefined,
    want("positions") ? loadOrg("position") : undefined,
    want("leave") ? loadLeave(includeTerminated) : undefined,
  ]);
  const counts: Record<string, number> = {};
  if (employees) counts.employees = employees.length;
  if (departments) counts.departments = departments.length;
  if (positions) counts.positions = positions.length;
  if (leaveRequests) counts.leaveRequests = leaveRequests.length;

  const day = toIsoDate(now);
  const base = entity === "all" ? "hr-export" : `hr-${entity}`;

  if (format === "json") {
    const body: DataExport = {
      formatVersion: 1,
      exportedAt: toIsoInstant(now),
      ...(employees ? { employees } : {}),
      ...(departments ? { departments } : {}),
      ...(positions ? { positions } : {}),
      ...(leaveRequests ? { leaveRequests } : {}),
    };
    return {
      file: {
        fileName: `${base}-${day}.json`,
        contentType: JSON_TYPE,
        body: encoder.encode(JSON.stringify(body, null, 2)),
      },
      counts,
    };
  }

  const csvFiles: { name: string; text: string }[] = [];
  if (employees)
    csvFiles.push({ name: "employees.csv", text: employeesCsv(employees) });
  if (departments) {
    csvFiles.push({
      name: "departments.csv",
      text: orgCsv(DEPARTMENT_CSV_HEADERS, departments),
    });
  }
  if (positions) {
    csvFiles.push({
      name: "positions.csv",
      text: orgCsv(POSITION_CSV_HEADERS, positions),
    });
  }
  if (leaveRequests)
    csvFiles.push({ name: "leave.csv", text: leaveCsv(leaveRequests) });

  if (entity === "all") {
    return {
      file: {
        fileName: `${base}-${day}.zip`,
        contentType: ZIP_TYPE,
        body: zip(
          csvFiles.map((f) => ({ name: f.name, data: encoder.encode(f.text) })),
          now,
        ),
      },
      counts,
    };
  }
  return {
    file: {
      fileName: `${base}-${day}.csv`,
      contentType: CSV_TYPE,
      body: encoder.encode(csvFiles[0]!.text),
    },
    counts,
  };
}

export function templateFile(): DownloadFile {
  return {
    fileName: "hr-employee-import-template.csv",
    contentType: CSV_TYPE,
    body: encoder.encode(toCsv([EMPLOYEE_CSV_HEADERS])),
  };
}
