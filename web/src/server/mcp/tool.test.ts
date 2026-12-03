import { describe, expect, it, vi } from "vitest";
import type { Actor, LeaveRequestId } from "@/contracts/common";
import type { EmployeeDetail } from "@/contracts/employee";
import type { LeaveRequest } from "@/contracts/leave";
import {
  MCP_AUDIT_MAX_TARGET_IDS,
  MCP_TOOL_POLICY,
  type McpTokenGrant,
  type McpToolAuditEntry,
} from "@/contracts/mcp";
import type { Notice } from "@/contracts/notice";
import {
  getEmployeeToolSchema,
  listAllLeaveToolSchema,
  listNoticesToolSchema,
} from "@/lib/validation/mcp";
import { conflictError, notFoundError } from "../errors-core";
import {
  createDefineTool,
  fromTokenSession,
  isToolAllowed,
  toCallToolResult,
} from "./tool";

const hr: Actor = { userId: "u-hr", employeeId: 1, role: "HR_ADMIN" };
const emp: Actor = { userId: "u-emp", employeeId: 2, role: "EMPLOYEE" };
const READ: McpTokenGrant = { access: "read", pii: false };
const READ_PII: McpTokenGrant = { access: "read", pii: true };
const ctx = (grant: McpTokenGrant = READ) => ({ tokenId: "tok12345", grant });

const detail: EmployeeDetail = {
  id: 7,
  firstName: "Ann",
  middleName: null,
  lastName: "Lee",
  fullName: "Ann Lee",
  department: null,
  position: null,
  employmentType: "FULL_TIME",
  hireDate: null,
  employeeNumber: null,
  country: null,
  homeTown: null,
  contactNo: "555",
  email: "ann@example.com",
  emailIsPlaceholder: false,
  gender: "FEMALE",
  maritalStatus: "SINGLE",
  dateOfBirth: "1990-01-01",
  username: "ann",
  status: "ACTIVE",
  terminatedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
} as EmployeeDetail;

function setup() {
  const audit = vi.fn(async (entry: McpToolAuditEntry) => {
    void entry;
  });
  const log = vi.fn();
  const callLog = vi.fn();
  const defineTool = createDefineTool({ audit, log, callLog });
  return { audit, log, callLog, defineTool };
}

function employeeTool(
  defineTool: ReturnType<typeof setup>["defineTool"],
  handler = vi.fn(async () => detail),
) {
  return {
    handler,
    tool: defineTool({
      name: "get_employee",
      description: "test",
      schema: getEmployeeToolSchema,
      handler,
      inputTargetIds: ({ id }) => [id],
    }),
  };
}

describe("defineTool", () => {
  it("throws at definition time for an unknown tool name", () => {
    const { defineTool } = setup();
    expect(() =>
      defineTool({
        name: "drop_tables" as never,
        description: "x",
        schema: getEmployeeToolSchema as never,
        handler: async () => detail as never,
      }),
    ).toThrow(/unknown tool/);
  });

  it("takes role and scope from MCP_TOOL_POLICY and marks reads read-only", () => {
    const { defineTool } = setup();
    const { tool } = employeeTool(defineTool);
    expect(tool.policy).toBe(MCP_TOOL_POLICY.get_employee);
    expect(tool.annotations).toEqual({ readOnlyHint: true });
    expect(tool.isAllowed(hr, READ)).toBe(true);
    expect(tool.isAllowed(emp, READ)).toBe(false);
  });

  it("calls the handler with an MCP-sourced actor, parsed input and context", async () => {
    const { defineTool } = setup();
    const { tool, handler } = employeeTool(defineTool);
    const result = await tool.call(hr, { id: "7" }, ctx());
    expect(result.ok).toBe(true);
    expect(handler).toHaveBeenCalledWith(
      { ...hr, source: "MCP" },
      { id: 7 },
      ctx(),
    );
  });

  it("role failure is FORBIDDEN, skips the handler, and is audited", async () => {
    const { defineTool, audit } = setup();
    const { tool, handler } = employeeTool(defineTool);
    const result = await tool.call(emp, { id: 7 }, ctx());
    expect(result).toEqual({
      ok: false,
      error: {
        code: "FORBIDDEN",
        message: "You do not have permission to do that.",
      },
    });
    expect(handler).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: "u-emp",
        tokenId: "tok12345",
        tool: "get_employee",
        outcome: "FORBIDDEN",
        targetIds: [],
      }),
    );
  });

  it("isToolAllowed: read_write satisfies read, read does not satisfy read_write", () => {
    const write = {
      roles: ["HR_ADMIN"] as const,
      access: "read_write" as const,
    };
    const read = { roles: ["HR_ADMIN"] as const, access: "read" as const };
    const rw: McpTokenGrant = { access: "read_write", pii: false };
    expect(isToolAllowed(write, hr, READ)).toBe(false);
    expect(isToolAllowed(write, hr, rw)).toBe(true);
    expect(isToolAllowed(read, hr, rw)).toBe(true);
    expect(isToolAllowed(read, emp, rw)).toBe(false);
  });

  it("validation failure is VALIDATION with field errors, handler not called", async () => {
    const { defineTool, audit } = setup();
    const { tool, handler } = employeeTool(defineTool);
    const result = await tool.call(hr, { id: "abc" }, ctx());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("VALIDATION");
    expect(result.error.fieldErrors?.id).toBeDefined();
    expect(handler).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "VALIDATION" }),
    );
  });

  it("rejects unknown arguments (strict input)", async () => {
    const { defineTool } = setup();
    const { tool } = employeeTool(defineTool);
    const result = await tool.call(hr, { id: 7, extra: 1 }, ctx());
    expect(result.ok ? null : result.error.code).toBe("VALIDATION");
  });

  it("treats missing arguments as {}", async () => {
    const { defineTool } = setup();
    const handler = vi.fn(async (): Promise<Notice[]> => []);
    const tool = defineTool({
      name: "list_notices",
      description: "x",
      schema: listNoticesToolSchema,
      handler,
    });
    const result = await tool.call(emp, undefined, ctx());
    expect(result).toEqual({ ok: true, data: { items: [] } });
    expect(handler).toHaveBeenCalledWith(
      expect.anything(),
      { limit: 5 },
      expect.anything(),
    );
  });

  it("maps service errors to their code and message, audited with input ids", async () => {
    const { defineTool, audit } = setup();
    const { tool } = employeeTool(
      defineTool,
      vi.fn(async () => {
        throw notFoundError();
      }),
    );
    const result = await tool.call(hr, { id: 9 }, ctx());
    expect(result).toEqual({
      ok: false,
      error: {
        code: "NOT_FOUND",
        message: "The requested record was not found.",
      },
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: "NOT_FOUND",
        targetType: "Employee",
        targetIds: [9],
      }),
    );

    const { tool: conflictTool } = employeeTool(
      defineTool,
      vi.fn(async () => {
        throw conflictError("Already decided", "id");
      }),
    );
    const c = await conflictTool.call(hr, { id: 9 }, ctx());
    expect(c.ok ? null : c.error).toEqual({
      code: "CONFLICT",
      message: "Already decided",
      fieldErrors: { id: ["Already decided"] },
    });
  });

  it("unexpected errors become INTERNAL with no details and are logged", async () => {
    const { defineTool, log } = setup();
    const { tool } = employeeTool(
      defineTool,
      vi.fn(async () => {
        throw new Error("db password is hunter2");
      }),
    );
    const result = await tool.call(hr, { id: 7 }, ctx());
    expect(result).toEqual({
      ok: false,
      error: {
        code: "INTERNAL",
        message: "Something went wrong. Please try again.",
      },
    });
    expect(log).toHaveBeenCalled();
  });

  it("writes exactly one audit entry with ids only, never inputs or outputs", async () => {
    const { defineTool, audit } = setup();
    const { tool } = employeeTool(defineTool);
    await tool.call(hr, { id: 7 }, ctx(READ_PII));
    expect(audit).toHaveBeenCalledTimes(1);
    const entry = audit.mock.calls[0]![0];
    expect(entry).toEqual({
      actorUserId: "u-hr",
      tokenId: "tok12345",
      tool: "get_employee",
      outcome: "OK",
      targetType: "Employee",
      targetIds: [7],
      targetIdsTruncated: false,
      at: expect.stringMatching(/Z$/),
    });
    expect(JSON.stringify(entry)).not.toContain("555");
  });

  it("caps audited target ids and flags truncation", async () => {
    const { defineTool, audit } = setup();
    const rows = Array.from(
      { length: MCP_AUDIT_MAX_TARGET_IDS + 3 },
      (_, i) =>
        ({ id: (i + 1) as LeaveRequestId, reason: "x" }) as LeaveRequest,
    );
    const tool = defineTool({
      name: "list_all_leave",
      description: "x",
      schema: listAllLeaveToolSchema,
      handler: async () => rows,
    });
    await tool.call(hr, {}, ctx());
    const entry = audit.mock.calls[0]![0];
    expect(entry.targetIds).toHaveLength(MCP_AUDIT_MAX_TARGET_IDS);
    expect(entry.targetIdsTruncated).toBe(true);
  });

  it("fails closed when the audit write fails: INTERNAL and no data", async () => {
    const { defineTool, audit, log } = setup();
    audit.mockRejectedValueOnce(new Error("audit down"));
    const { tool, handler } = employeeTool(defineTool);
    const result = await tool.call(hr, { id: 7 }, ctx(READ_PII));
    expect(handler).toHaveBeenCalled();
    expect(result).toEqual({
      ok: false,
      error: {
        code: "INTERNAL",
        message: "Something went wrong. Please try again.",
      },
    });
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ msg: "MCP tool-call audit write failed" }),
    );
  });

  it("logs one line per call without arguments, outputs or the token", async () => {
    const { defineTool, callLog } = setup();
    const { tool } = employeeTool(defineTool);
    await tool.call(hr, { id: 7 }, ctx(READ_PII));
    expect(callLog).toHaveBeenCalledTimes(1);
    const line = callLog.mock.calls[0]![0] as Record<string, unknown>;
    expect(Object.keys(line).sort()).toEqual(
      [
        "durationMs",
        "level",
        "msg",
        "outcome",
        "requestId",
        "time",
        "tokenId",
        "tool",
        "userId",
      ].sort(),
    );
    expect(line).toMatchObject({ tool: "get_employee", outcome: "OK" });
  });

  it("redacts in the output step, not in the handler", async () => {
    const { defineTool } = setup();
    const { tool } = employeeTool(defineTool);
    const plain = await tool.call(hr, { id: 7 }, ctx(READ));
    expect(plain.ok && plain.data.pii).toBeNull();
    const withPii = await tool.call(hr, { id: 7 }, ctx(READ_PII));
    expect(withPii.ok && withPii.data.pii).toEqual({
      dateOfBirth: "1990-01-01",
      contactNo: "555",
      gender: "FEMALE",
      maritalStatus: "SINGLE",
    });
  });
});

describe("fromTokenSession", () => {
  it("builds an MCP-sourced actor and the token context", () => {
    const { actor, context } = fromTokenSession({
      session: {
        user: {
          userId: "u-emp",
          employeeId: 2,
          username: "e",
          displayName: "E",
          role: "EMPLOYEE",
          mustChangePassword: false,
        },
        expires: "2026-12-31T00:00:00.000Z",
      },
      tokenId: "abcd1234",
      grant: READ,
    });
    expect(actor).toEqual({ ...emp, source: "MCP", tokenId: "abcd1234" });
    expect(context).toEqual({ tokenId: "abcd1234", grant: READ });
  });
});

describe("toCallToolResult", () => {
  it("returns structured content plus the same JSON as text", () => {
    const data = { items: [] };
    expect(toCallToolResult({ ok: true, data } as never)).toEqual({
      content: [{ type: "text", text: JSON.stringify(data) }],
      structuredContent: data,
    });
  });

  it("returns errors as an isError tool result", () => {
    const error = { code: "FORBIDDEN" as const, message: "no" };
    expect(toCallToolResult({ ok: false, error })).toEqual({
      content: [{ type: "text", text: JSON.stringify(error) }],
      isError: true,
    });
  });
});
