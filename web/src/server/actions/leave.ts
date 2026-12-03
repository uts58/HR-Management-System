"use server";

import { Role } from "@/contracts/auth";
import { noInputSchema } from "@/lib/validation/common";
import {
  applyForLeaveSchema,
  decideLeaveRequestSchema,
} from "@/lib/validation/leave";
import { defineAction } from "@/server/action";
import { revalidateApp } from "@/server/revalidate";
import { leaveService } from "@/server/leave/service";

export const applyForLeave = defineAction({
  role: [Role.EMPLOYEE, Role.HR_ADMIN],
  schema: applyForLeaveSchema,
  handler: async (actor, input) => {
    const request = await leaveService.applyForLeave(actor, input);
    revalidateApp();
    return request;
  },
});

export const decideLeaveRequest = defineAction({
  role: Role.HR_ADMIN,
  schema: decideLeaveRequestSchema,
  handler: async (actor, { id, decision }) => {
    const request = await leaveService.decideLeaveRequest(actor, id, decision);
    revalidateApp();
    return request;
  },
});

// Deliberately no revalidation: revalidating any path from an action makes
// Next re-render the current page in the action response, which would drop
// the "New" badges on /leave/history moments after they appear. The only
// other place showing the unseen count is the dynamic dashboard, which is
// rendered fresh on the next navigation anyway.
export const markMyLeaveDecisionsSeen = defineAction({
  role: [Role.EMPLOYEE, Role.HR_ADMIN],
  schema: noInputSchema,
  handler: (actor) => leaveService.markMyLeaveDecisionsSeen(actor),
});
