import "server-only";

import { Role } from "@/contracts/auth";
import {
  AUDIT_LIST_LIMIT,
  AUDIT_SYSTEM_ACTOR,
  type AuditChange,
  type AuditEntry,
  type AuditService,
  type AuditTargetType,
  type AuditValue,
} from "@/contracts/audit";
import type { Prisma } from "@/generated/prisma/client";
import { addDaysIso, isoDateToUtcDate, toIsoInstant } from "@/lib/dates";
import { auditFilterSchema } from "@/lib/validation/audit";
import { db } from "../db";
import { assertRole, fullName } from "../shared";

const actorSelect = {
  id: true,
  name: true,
  username: true,
} as const satisfies Prisma.UserSelect;

function toChanges(raw: Prisma.JsonValue): AuditChange[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  return Object.entries(raw).map(([field, value]) => {
    const v = (value ?? {}) as { before?: AuditValue; after?: AuditValue };
    return { field, before: v.before ?? null, after: v.after ?? null };
  });
}

function numericIds(ids: string[]): number[] {
  return ids.filter((id) => /^\d+$/.test(id)).map(Number);
}

async function targetLabels(
  rows: { targetType: AuditTargetType; targetId: string }[],
): Promise<Map<string, string>> {
  const idsOf = (type: AuditTargetType) => [
    ...new Set(
      rows.filter((r) => r.targetType === type).map((r) => r.targetId),
    ),
  ];
  const [employees, users, leaves] = await Promise.all([
    db.employee.findMany({
      where: { id: { in: numericIds(idsOf("EMPLOYEE")) } },
      select: { id: true, firstName: true, middleName: true, lastName: true },
    }),
    db.user.findMany({
      where: { id: { in: idsOf("ACCOUNT") } },
      select: { id: true, username: true },
    }),
    db.leaveRequest.findMany({
      where: { id: { in: numericIds(idsOf("LEAVE_REQUEST")) } },
      select: {
        id: true,
        employee: {
          select: { firstName: true, middleName: true, lastName: true },
        },
      },
    }),
  ]);
  const labels = new Map<string, string>();
  for (const e of employees) labels.set(`EMPLOYEE:${e.id}`, fullName(e));
  for (const u of users) labels.set(`ACCOUNT:${u.id}`, u.username);
  for (const l of leaves) {
    labels.set(`LEAVE_REQUEST:${l.id}`, fullName(l.employee));
  }
  return labels;
}

export const auditService: AuditService = {
  async listAuditEntries(actor, filter) {
    assertRole(actor, Role.HR_ADMIN);
    const f = auditFilterSchema.parse(filter ?? {});
    const where: Prisma.AuditLogWhereInput = {
      ...(f.actor
        ? { actorUserId: f.actor === AUDIT_SYSTEM_ACTOR ? null : f.actor }
        : {}),
      ...(f.action ? { action: f.action } : {}),
      ...(f.targetType ? { targetType: f.targetType } : {}),
      ...(f.targetId ? { targetId: f.targetId } : {}),
      ...(f.from || f.to
        ? {
            createdAt: {
              ...(f.from ? { gte: isoDateToUtcDate(f.from) } : {}),
              ...(f.to ? { lt: isoDateToUtcDate(addDaysIso(f.to, 1)) } : {}),
            },
          }
        : {}),
    };
    const rows = await db.auditLog.findMany({
      where,
      select: {
        id: true,
        createdAt: true,
        action: true,
        source: true,
        targetType: true,
        targetId: true,
        changes: true,
        actor: { select: actorSelect },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: AUDIT_LIST_LIMIT,
    });
    const labels = await targetLabels(rows);
    return rows.map((r): AuditEntry => ({
      id: r.id,
      createdAt: toIsoInstant(r.createdAt),
      actor: r.actor
        ? {
            userId: r.actor.id,
            name: r.actor.name,
            username: r.actor.username,
          }
        : null,
      action: r.action,
      source: r.source,
      target: {
        type: r.targetType,
        id: r.targetId,
        label: labels.get(`${r.targetType}:${r.targetId}`) ?? null,
      },
      changes: toChanges(r.changes),
    }));
  },

  async listAuditActorOptions(actor) {
    assertRole(actor, Role.HR_ADMIN);
    const users = await db.user.findMany({
      where: { auditEntries: { some: {} } },
      select: actorSelect,
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    return users.map((u) => ({
      userId: u.id,
      name: u.name,
      username: u.username,
    }));
  },
};
