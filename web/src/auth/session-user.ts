import "server-only";

// Builds a Session user from the users row. Shared by the cookie path
// (session.ts) and the bearer path (access-tokens.ts); kept free of
// next/* and better-auth imports so CLI code (create-admin) can load it.

import { Role, type SessionUser } from "@/contracts";
import type { Prisma } from "@/generated/prisma/client";

export function toRole(value: string | null | undefined): Role {
  return value === Role.HR_ADMIN ? Role.HR_ADMIN : Role.EMPLOYEE;
}

/** The user columns a Session is built from (cookie and bearer paths). */
export const sessionUserSelect = {
  id: true,
  username: true,
  name: true,
  role: true,
  mustChangePassword: true,
  employeeId: true,
  disabledAt: true,
  employee: {
    select: {
      firstName: true,
      middleName: true,
      lastName: true,
      employmentStatus: true,
    },
  },
} as const satisfies Prisma.UserSelect;

export type SessionUserRow = Prisma.UserGetPayload<{
  select: typeof sessionUserSelect;
}>;

/** Disabled logins and terminated employees have no session of any kind. */
export function isLockedOut(user: SessionUserRow): boolean {
  return (
    user.disabledAt !== null || user.employee?.employmentStatus === "TERMINATED"
  );
}

export function toSessionUser(user: SessionUserRow): SessionUser {
  const fullName = user.employee
    ? [
        user.employee.firstName,
        user.employee.middleName,
        user.employee.lastName,
      ]
        .map((p) => p?.trim())
        .filter(Boolean)
        .join(" ")
    : "";
  return {
    userId: user.id,
    employeeId: user.employeeId,
    username: user.username,
    displayName: fullName || user.name || user.username,
    role: toRole(user.role),
    mustChangePassword: user.mustChangePassword,
  };
}
