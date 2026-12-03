import "server-only";

import type { Actor } from "@/contracts/common";
import type {
  McpReadToolName,
  McpTokenGrant,
  McpWriteToolName,
} from "@/contracts/mcp";
import type { McpTool } from "./tool";
import * as readTools from "./tools/read";
import * as writeTools from "./tools/write";

/** Every v1 read tool, keyed by name. */
export const MCP_READ_TOOL_DEFS: { [N in McpReadToolName]: McpTool<N> } = {
  get_my_profile: readTools.getMyProfile,
  list_my_leave: readTools.listMyLeave,
  list_notices: readTools.listNotices,
  list_departments: readTools.listDepartments,
  list_positions: readTools.listPositions,
  list_employees: readTools.listEmployees,
  get_employee: readTools.getEmployee,
  list_pending_leave: readTools.listPendingLeave,
  list_all_leave: readTools.listAllLeave,
};

/** Every v1 write tool, keyed by name. */
export const MCP_WRITE_TOOL_DEFS: { [N in McpWriteToolName]: McpTool<N> } = {
  request_leave: writeTools.requestLeave,
  decide_leave: writeTools.decideLeave,
};

/** The tools to register for this token (ADR-0010 section 5, registration). */
export function toolsFor(
  actor: Pick<Actor, "role">,
  grant: McpTokenGrant,
): McpTool[] {
  return allTools().filter((t) => t.isAllowed(actor, grant));
}

/** Every v1 tool, for call dispatch (the tool itself re-checks role and scope). */
export function allTools(): McpTool[] {
  return [
    ...Object.values(MCP_READ_TOOL_DEFS),
    ...Object.values(MCP_WRITE_TOOL_DEFS),
  ] as McpTool[];
}
