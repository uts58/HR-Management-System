import "server-only";

import type { Actor, LeaveRequestId } from "@/contracts/common";
import type { LeaveDecision } from "@/contracts/leave";
import { recordAudit } from "../audit/record";
import type { Tx } from "../db";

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
