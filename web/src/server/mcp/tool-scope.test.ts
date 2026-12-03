import { describe, expect, it, vi } from "vitest";
import type { Actor } from "@/contracts/common";
import {
  decideLeaveToolSchema,
  getEmployeeToolSchema,
} from "@/lib/validation/mcp";
import { createDefineTool } from "./tool";

// No v1 read tool needs read_write, so pretend get_employee does to exercise
// the call-time scope check (the write tools reuse it).
vi.mock("@/contracts/mcp", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/contracts/mcp")>();
  return {
    ...actual,
    MCP_TOOL_POLICY: {
      ...actual.MCP_TOOL_POLICY,
      get_employee: { roles: ["HR_ADMIN"], access: "read_write" },
      // A contract mistake that would open a write tool to read tokens.
      decide_leave: { roles: ["HR_ADMIN"], access: "read" },
    },
  };
});

const hr: Actor = { userId: "u-hr", employeeId: 1, role: "HR_ADMIN" };

describe("defineTool scope check", () => {
  it("a read token calling a read_write tool is FORBIDDEN 'read-only', audited", async () => {
    const audit = vi.fn(async () => {});
    const handler = vi.fn();
    const tool = createDefineTool({ audit, callLog: vi.fn() })({
      name: "get_employee",
      description: "x",
      schema: getEmployeeToolSchema,
      handler,
    });
    expect(tool.annotations.readOnlyHint).toBe(false);

    const result = await tool.call(
      hr,
      { id: 7 },
      { tokenId: "t", grant: { access: "read", pii: true } },
    );
    expect(result).toEqual({
      ok: false,
      error: { code: "FORBIDDEN", message: "This token is read-only." },
    });
    expect(handler).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "FORBIDDEN", tool: "get_employee" }),
    );
  });
});

describe("defineTool write-tool guard", () => {
  it("refuses to define a write tool whose policy does not require read_write", () => {
    expect(() =>
      createDefineTool({ audit: vi.fn(), callLog: vi.fn() })({
        name: "decide_leave",
        description: "x",
        schema: decideLeaveToolSchema,
        handler: vi.fn(),
      }),
    ).toThrow(/must require read_write/);
  });
});
