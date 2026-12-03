import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { toIsoDateOrNull } from "@/lib/dates";
import type { AuditSnapshot } from "../audit/record";

export const employeeAuditSelect = {
  firstName: true,
  middleName: true,
  lastName: true,
  email: true,
  contactNo: true,
  country: true,
  homeTown: true,
  gender: true,
  maritalStatus: true,
  dateOfBirth: true,
  departmentId: true,
  positionId: true,
  employmentType: true,
  hireDate: true,
  employeeNumber: true,
  employmentStatus: true,
  terminatedAt: true,
} as const satisfies Prisma.EmployeeSelect;

type EmployeeAuditRow = Prisma.EmployeeGetPayload<{
  select: typeof employeeAuditSelect;
}>;

export function employeeSnapshot(r: EmployeeAuditRow): AuditSnapshot {
  return {
    firstName: r.firstName,
    middleName: r.middleName,
    lastName: r.lastName,
    email: r.email,
    contactNo: r.contactNo,
    country: r.country,
    homeTown: r.homeTown,
    gender: r.gender,
    maritalStatus: r.maritalStatus,
    dateOfBirth: toIsoDateOrNull(r.dateOfBirth),
    departmentId: r.departmentId,
    positionId: r.positionId,
    employmentType: r.employmentType,
    hireDate: toIsoDateOrNull(r.hireDate),
    employeeNumber: r.employeeNumber,
    employmentStatus: r.employmentStatus,
    terminatedAt: r.terminatedAt,
  };
}
