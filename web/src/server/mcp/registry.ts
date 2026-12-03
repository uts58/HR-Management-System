import "server-only";

import type { Actor } from "@/contracts/common";
import type { McpReadToolName, McpTokenGrant } from "@/contracts/mcp";
import type { McpTool } from "./tool";
import * as readTools from "./tools/read";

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

/** The tools to register for this token (ADR-0010 section 5, registration). */
export function toolsFor(
  actor: Pick<Actor, "role">,
  grant: McpTokenGrant,
): McpTool[] {
  return (Object.values(MCP_READ_TOOL_DEFS) as McpTool[]).filter((t) =>
    t.isAllowed(actor, grant),
  );
}
