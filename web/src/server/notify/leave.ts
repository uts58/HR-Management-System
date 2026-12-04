import "server-only";

import { Role } from "@/contracts/auth";
import type { Actor, LeaveRequestId } from "@/contracts/common";
import type { LeaveDecision, LeaveRequest } from "@/contracts/leave";
import type { Prisma } from "@/generated/prisma/client";
import { env } from "@/env";
import { db } from "../db";
import {
  LINK_PATHS,
  leaveDecidedEmail,
  leaveSubmittedEmail,
  type EmailContent,
  type LeaveEmailFacts,
} from "./copy";
import { getMailer, type Mailer } from "./mailer";

/**
 * Leave notification emails (ADR-0011). Call these only after the leave
 * transaction has committed. They return at once: the lookup and the send run
 * in the background, and every failure is logged and swallowed, so mail can
 * never fail, delay or roll back a leave action. With SMTP unset they do
 * nothing, not even a query.
 */

// Same domain as PLACEHOLDER_EMAIL_DOMAIN in src/auth/account-admin.ts.
const PLACEHOLDER_EMAIL_SUFFIX = "@users.invalid";

export const recipientSelect = {
  id: true,
  email: true,
  emailIsPlaceholder: true,
  disabledAt: true,
  employee: { select: { employmentStatus: true } },
} as const satisfies Prisma.UserSelect;

export type RecipientRow = Prisma.UserGetPayload<{
  select: typeof recipientSelect;
}>;

/**
 * A login we may email: enabled, not a placeholder address, and not linked
 * to a terminated employee.
 */
export function isDeliverable(u: RecipientRow): boolean {
  const email = u.email.trim().toLowerCase();
  return (
    !u.emailIsPlaceholder &&
    email.includes("@") &&
    !email.endsWith(PLACEHOLDER_EMAIL_SUFFIX) &&
    u.disabledAt === null &&
    (u.employee === null || u.employee.employmentStatus === "ACTIVE")
  );
}

// ---- background runner -----------------------------------------------------

const pending = new Set<Promise<void>>();

type NotifyEvent = "leave.submitted" | "leave.decided";

function describe(err: unknown): Record<string, unknown> {
  // Name and codes only: SMTP error messages can echo recipient addresses.
  if (!(err instanceof Error)) return { thrown: typeof err };
  const e = err as Error & { code?: unknown; responseCode?: unknown };
  return {
    name: e.name,
    ...(typeof e.code === "string" ? { code: e.code } : {}),
    ...(typeof e.responseCode === "number"
      ? { responseCode: e.responseCode }
      : {}),
  };
}

function logFailure(
  event: NotifyEvent,
  leaveRequestId: LeaveRequestId,
  err: unknown,
  extra: Record<string, unknown> = {},
): void {
  console.error(
    JSON.stringify({
      level: "error",
      msg: "Leave notification email failed",
      event,
      leaveRequestId,
      ...extra,
      error: describe(err),
    }),
  );
}

function inBackground(
  event: NotifyEvent,
  leaveRequestId: LeaveRequestId,
  task: () => Promise<void>,
): void {
  const p: Promise<void> = Promise.resolve()
    .then(task)
    .catch((err: unknown) => logFailure(event, leaveRequestId, err))
    .finally(() => pending.delete(p));
  pending.add(p);
}

/** Waits for every queued notification. For tests and graceful shutdown. */
export async function flushNotifications(): Promise<void> {
  while (pending.size > 0) await Promise.allSettled([...pending]);
}

function mailerOrNull(event: NotifyEvent, id: LeaveRequestId): Mailer | null {
  try {
    return getMailer();
  } catch (err) {
    logFailure(event, id, err);
    return null;
  }
}

async function sendToAll(
  mailer: Mailer,
  to: string[],
  content: EmailContent,
  event: NotifyEvent,
  id: LeaveRequestId,
): Promise<void> {
  const results = await Promise.allSettled(
    to.map((address) => mailer.send({ to: address, ...content })),
  );
  const failed = results.filter((r) => r.status === "rejected");
  if (failed.length > 0) {
    logFailure(event, id, failed[0]?.reason, {
      failed: failed.length,
      recipients: to.length,
    });
  }
}

function appLink(path: string): string {
  return new URL(path, env.BETTER_AUTH_URL).toString();
}

function facts(r: LeaveRequest): LeaveEmailFacts {
  return {
    employeeName: r.employee.name,
    leaveType: r.leaveType,
    startDate: r.startDate,
    endDate: r.endDate,
  };
}

// ---- notifications -----------------------------------------------------------

/** New request: every deliverable HR admin except the requester. */
export function notifyLeaveSubmitted(
  actor: Actor,
  request: LeaveRequest,
): void {
  const event = "leave.submitted";
  const mailer = mailerOrNull(event, request.id);
  if (!mailer) return;
  inBackground(event, request.id, async () => {
    const admins = await db.user.findMany({
      where: {
        role: Role.HR_ADMIN,
        disabledAt: null,
        emailIsPlaceholder: false,
        id: { not: actor.userId },
      },
      select: recipientSelect,
      orderBy: { id: "asc" },
    });
    const to = admins.filter(isDeliverable).map((u) => u.email);
    if (to.length === 0) return;
    const content = leaveSubmittedEmail(
      facts(request),
      appLink(LINK_PATHS.pendingRequests),
    );
    await sendToAll(mailer, to, content, event, request.id);
  });
}

/** Decision: the employee's own login, unless they decided it themselves. */
export function notifyLeaveDecided(actor: Actor, request: LeaveRequest): void {
  const event = "leave.decided";
  if (request.status === "PENDING") return;
  const status: LeaveDecision = request.status;
  const mailer = mailerOrNull(event, request.id);
  if (!mailer) return;
  inBackground(event, request.id, async () => {
    const user = await db.user.findUnique({
      where: { employeeId: request.employee.id },
      select: recipientSelect,
    });
    if (!user || user.id === actor.userId || !isDeliverable(user)) return;
    const content = leaveDecidedEmail(
      { ...facts(request), status },
      appLink(LINK_PATHS.myLeaveHistory),
    );
    await sendToAll(mailer, [user.email], content, event, request.id);
  });
}
