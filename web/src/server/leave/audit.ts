import "server-only";

import type { Actor, IsoDate, LeaveRequestId } from "@/contracts/common";
import type { LeaveDecision, LeaveType } from "@/contracts/leave";
import { recordAudit } from "../audit/record";
import type { Tx } from "../db";

/**
 * One CREATE entry for a new leave request. The reason is personal data
 * (ADR-0010 §7) and is never stored, matching the DECIDE entries; type and
 * dates are not (they are sent to MCP clients without the pii scope).
 */
export function recordLeaveRequestCreated(
  tx: Pick<Tx, "auditLog">,
  actor: Actor,
  id: LeaveRequestId,
  request: {
    employeeId: number;
    leaveType: LeaveType;
    startDate: IsoDate;
    endDate: IsoDate;
  },
): Promise<boolean> {
  return recordAudit(tx, {
    actor,
    action: "CREATE",
    target: { type: "LEAVE_REQUEST", id },
    before: null,
    after: { ...request, status: "PENDING" },
  });
}

/** One DECIDE entry for a request that moved from PENDING to a decision. */
export function recordLeaveDecision(
  tx: Pick<Tx, "auditLog">,
  actor: Actor,
  id: LeaveRequestId,
  decision: { status: LeaveDecision; decidedAt: Date; selfApproved: boolean },
): Promise<boolean> {
  return recordAudit(tx, {
    actor,
    action: "DECIDE",
    target: { type: "LEAVE_REQUEST", id },
    before: {
      status: "PENDING",
      decidedAt: null,
      decidedById: null,
      selfApproved: false,
    },
    after: { ...decision, decidedById: actor.userId },
  });
}
