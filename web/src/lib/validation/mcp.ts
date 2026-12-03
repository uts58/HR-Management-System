import { z } from "zod";
import {
  EMPLOYMENT_STATUSES,
  type EmployeeStatusFilter,
} from "@/contracts/employee";
import {
  MCP_NOTICE_LIMIT_DEFAULT,
  MCP_NOTICE_LIMIT_MAX,
  type McpToolInputs,
  type McpToolName,
} from "@/contracts/mcp";
import { entityIdSchema } from "./common";
import { applyForLeaveSchema, decideLeaveRequestSchema } from "./leave";

// Tool inputs for the MCP server (ADR-0010 section 5). Every schema is strict:
// an argument the tool does not know is a VALIDATION error, so a model cannot
// pass e.g. an employee id to a "my" tool and believe it was honoured.

// A missing `arguments` is treated as {} by defineTool, so schemas stay plain
// objects the SDK can turn into JSON Schema.

const noInput = z.strictObject({}) satisfies z.ZodType<
  McpToolInputs["get_my_profile"]
>;

export const getMyProfileToolSchema = noInput;
export const listMyLeaveToolSchema = noInput;
export const listDepartmentsToolSchema = noInput;
export const listPositionsToolSchema = noInput;
export const listPendingLeaveToolSchema = noInput;
export const listAllLeaveToolSchema = noInput;

export const listNoticesToolSchema = z.strictObject({
  limit: z
    .number({ error: "Limit must be a whole number" })
    .int({ error: "Limit must be a whole number" })
    .min(1, { error: "Limit must be at least 1" })
    .max(MCP_NOTICE_LIMIT_MAX, {
      error: `Limit must be at most ${MCP_NOTICE_LIMIT_MAX}`,
    })
    .default(MCP_NOTICE_LIMIT_DEFAULT),
}) satisfies z.ZodType<McpToolInputs["list_notices"]>;

export const listEmployeesToolSchema = z.strictObject({
  status: z
    .enum(
      [
        ...EMPLOYMENT_STATUSES,
        "ALL",
      ] as const satisfies readonly EmployeeStatusFilter[],
      { error: "Status must be ACTIVE, TERMINATED or ALL" },
    )
    .optional(),
}) satisfies z.ZodType<McpToolInputs["list_employees"]>;

export const getEmployeeToolSchema = z.strictObject({
  id: entityIdSchema,
}) satisfies z.ZodType<McpToolInputs["get_employee"]>;

// Write tools reuse the UI schemas as-is (ADR-0010 section 5), made strict:
// request_leave has no employee field (it always files for the caller), so a
// model passing one gets VALIDATION instead of believing it was honoured.
// decide_leave takes one id and one explicit decision; arrays, "all" or any
// other value are rejected.

export const requestLeaveToolSchema =
  applyForLeaveSchema.strict() satisfies z.ZodType<
    McpToolInputs["request_leave"]
  >;

export const decideLeaveToolSchema =
  decideLeaveRequestSchema.strict() satisfies z.ZodType<
    McpToolInputs["decide_leave"]
  >;

/** One schema per v1 tool. */
export const mcpToolSchemas = {
  get_my_profile: getMyProfileToolSchema,
  list_my_leave: listMyLeaveToolSchema,
  list_notices: listNoticesToolSchema,
  list_departments: listDepartmentsToolSchema,
  list_positions: listPositionsToolSchema,
  list_employees: listEmployeesToolSchema,
  get_employee: getEmployeeToolSchema,
  list_pending_leave: listPendingLeaveToolSchema,
  list_all_leave: listAllLeaveToolSchema,
  request_leave: requestLeaveToolSchema,
  decide_leave: decideLeaveToolSchema,
} as const satisfies {
  [N in McpToolName]: z.ZodType<McpToolInputs[N]>;
};
