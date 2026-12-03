import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/contracts/common";
import type { LeaveRequest } from "@/contracts/leave";
import {
  MCP_TOOL_POLICY,
  MCP_WRITE_TOOLS,
  type McpTokenGrant,
  type McpWriteToolName,
} from "@/contracts/mcp";

const mocks = vi.hoisted(() => ({
  audit: vi.fn(async () => {}),
  leave: {
    applyForLeave: vi.fn(),
    decideLeaveRequest: vi.fn(),
  },
}));

vi.mock("../audit", () => ({ writeMcpToolAudit: mocks.audit }));
vi.mock("../../leave/service", () => ({ leaveService: mocks.leave }));

const { MCP_WRITE_TOOL_DEFS, toolsFor } = await import("../registry");

const hr: Actor = { userId: "u-hr", employeeId: 1, role: "HR_ADMIN" };
const emp: Actor = { userId: "u-emp", employeeId: 2, role: "EMPLOYEE" };
const actors = { HR_ADMIN: hr, EMPLOYEE: emp } as const;

const grants: Record<string, McpTokenGrant> = {
  read: { access: "read", pii: false },
  "read+pii": { access: "read", pii: true },
  read_write: { access: "read_write", pii: false },
  "read_write+pii": { access: "read_write", pii: true },
};
const RW = grants.read_write!;
const RW_PII = grants["read_write+pii"]!;
const ctx = (grant: McpTokenGrant) => ({ tokenId: "tok12345", grant });

function leave(id: number, employeeId: number, status = "PENDING") {
  return {
    id,
    employee: { id: employeeId, name: "Ann Lee", status: "ACTIVE" },
    leaveType: "SICK",
    startDate: "2026-12-10",
    endDate: "2026-12-11",
    reason: "hospital appointment",
    status,
    seenByEmployee: true,
    createdAt: "2026-12-01T00:00:00.000Z",
    decidedAt: null,
    selfApproved: false,
  } as LeaveRequest;
}

const validArgs: Record<McpWriteToolName, unknown> = {
  request_leave: {
    leaveType: "SICK",
    startDate: "2026-12-10",
    endDate: "2026-12-11",
    reason: "hospital appointment",
  },
  decide_leave: { id: 11, decision: "APPROVED" },
};

const serviceFor = {
  request_leave: mocks.leave.applyForLeave,
  decide_leave: mocks.leave.decideLeaveRequest,
};

const FORBIDDEN = {
  ok: false,
  error: {
    code: "FORBIDDEN",
    message: "You do not have permission to do that.",
  },
};
const READ_ONLY = {
  ok: false,
  error: { code: "FORBIDDEN", message: "This token is read-only." },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.leave.applyForLeave.mockImplementation(async (a: Actor) =>
    leave(20, a.employeeId!),
  );
  mocks.leave.decideLeaveRequest.mockImplementation(
    async (_a: Actor, id: number, decision: string) => leave(id, 3, decision),
  );
});

describe("write tool registry", () => {
  it("defines both write tools, not read-only, requiring read_write", () => {
    expect(Object.keys(MCP_WRITE_TOOL_DEFS).sort()).toEqual(
      [...MCP_WRITE_TOOLS].sort(),
    );
    for (const tool of Object.values(MCP_WRITE_TOOL_DEFS)) {
      expect(tool.annotations.readOnlyHint).toBe(false);
      expect(tool.policy.access).toBe("read_write");
    }
  });

  it("registers write tools only for read_write tokens and the right role", () => {
    const writes = (a: Actor, g: McpTokenGrant) =>
      toolsFor(a, g)
        .map((t) => t.name)
        .filter((n) => (MCP_WRITE_TOOLS as readonly string[]).includes(n))
        .sort();
    expect(writes(emp, grants.read!)).toEqual([]);
    expect(writes(hr, grants["read+pii"]!)).toEqual([]);
    expect(writes(emp, RW)).toEqual(["request_leave"]);
    expect(writes(hr, RW)).toEqual(["decide_leave", "request_leave"]);
  });
});

describe("write authorization matrix (role x scope x tool)", () => {
  const cases = MCP_WRITE_TOOLS.flatMap((tool) =>
    (["EMPLOYEE", "HR_ADMIN"] as const).flatMap((role) =>
      Object.keys(grants).map((g) => [tool, role, g] as const),
    ),
  );

  it.each(cases)("%s as %s with %s", async (tool, role, g) => {
    const grant = grants[g]!;
    const roleOk = (MCP_TOOL_POLICY[tool].roles as readonly string[]).includes(
      role,
    );
    const result = await MCP_WRITE_TOOL_DEFS[tool].call(
      actors[role],
      validArgs[tool],
      ctx(grant),
    );
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ tool, tokenId: "tok12345" }),
    );
    if (!roleOk) {
      expect(result).toEqual(FORBIDDEN);
      expect(serviceFor[tool]).not.toHaveBeenCalled();
    } else if (grant.access !== "read_write") {
      expect(result).toEqual(READ_ONLY);
      expect(serviceFor[tool]).not.toHaveBeenCalled();
    } else {
      expect(result.ok).toBe(true);
      expect(serviceFor[tool]).toHaveBeenCalledTimes(1);
      expect(serviceFor[tool].mock.calls[0]![0]).toEqual({
        ...actors[role],
        source: "MCP",
      });
    }
  });
});

describe("request_leave", () => {
  const tool = () => MCP_WRITE_TOOL_DEFS.request_leave;

  it("passes the parsed input to applyForLeave and audits the new id", async () => {
    const r = await tool().call(emp, validArgs.request_leave, ctx(RW));
    expect(r.ok).toBe(true);
    expect(mocks.leave.applyForLeave).toHaveBeenCalledWith(
      { ...emp, source: "MCP" },
      validArgs.request_leave,
    );
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: "OK",
        targetType: "LeaveRequest",
        targetIds: [20],
      }),
    );
  });

  it("cannot file for someone else: an employee field is VALIDATION", async () => {
    for (const extra of [{ employeeId: 3 }, { employee: 3 }, { userId: "x" }]) {
      const r = await tool().call(
        emp,
        { ...(validArgs.request_leave as object), ...extra },
        ctx(RW),
      );
      expect(r.ok ? null : r.error.code).toBe("VALIDATION");
    }
    expect(mocks.leave.applyForLeave).not.toHaveBeenCalled();
  });

  it("maps validation errors to VALIDATION with field errors", async () => {
    const r = await tool().call(
      emp,
      {
        leaveType: "HOLIDAY",
        startDate: "2026-12-11",
        endDate: "not-a-date",
        reason: "x".repeat(1001),
      },
      ctx(RW),
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("VALIDATION");
    expect(Object.keys(r.error.fieldErrors ?? {}).sort()).toEqual(
      ["endDate", "leaveType", "reason"].sort(),
    );

    const backwards = await tool().call(
      emp,
      { leaveType: "SICK", startDate: "2026-12-11", endDate: "2026-12-10" },
      ctx(RW),
    );
    expect(backwards.ok ? null : backwards.error.fieldErrors?.endDate).toEqual([
      "End date cannot be before the start date",
    ]);
    expect(mocks.leave.applyForLeave).not.toHaveBeenCalled();
    expect(mocks.audit).toHaveBeenLastCalledWith(
      expect.objectContaining({ outcome: "VALIDATION", targetIds: [] }),
    );
  });

  it("redacts the reason without the pii scope, returns it with it", async () => {
    const plain = await tool().call(emp, validArgs.request_leave, ctx(RW));
    expect(plain.ok && plain.data.pii).toBeNull();
    expect(plain.ok && "reason" in plain.data).toBe(false);
    expect(JSON.stringify(plain)).not.toContain("hospital");

    const withPii = await tool().call(
      emp,
      validArgs.request_leave,
      ctx(RW_PII),
    );
    expect(withPii.ok && withPii.data.pii).toEqual({
      reason: "hospital appointment",
    });
  });
});

describe("decide_leave", () => {
  const tool = () => MCP_WRITE_TOOL_DEFS.decide_leave;

  it("passes one id and one explicit decision to decideLeaveRequest", async () => {
    const r = await tool().call(hr, { id: 11, decision: "REJECTED" }, ctx(RW));
    expect(r.ok && r.data.status).toBe("REJECTED");
    expect(mocks.leave.decideLeaveRequest).toHaveBeenCalledWith(
      { ...hr, source: "MCP" },
      11,
      "REJECTED",
    );
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: "decide_leave",
        outcome: "OK",
        targetType: "LeaveRequest",
        targetIds: [11],
      }),
    );
  });

  it("rejects bulk or implicit decisions (prompt-injection hardening)", async () => {
    const bad = [
      {},
      { id: 11 },
      { decision: "APPROVED" },
      { id: [11, 12], decision: "APPROVED" },
      { ids: [11, 12], decision: "APPROVED" },
      { id: "all", decision: "APPROVED" },
      { id: 11, decision: "APPROVE_ALL" },
      { id: 11, decision: "PENDING" },
      { id: 11, decision: "APPROVED", all: true },
      { id: 11, decision: "APPROVED", employeeId: 1 },
    ];
    for (const args of bad) {
      const r = await tool().call(hr, args, ctx(RW));
      expect(r.ok ? null : r.error.code, JSON.stringify(args)).toBe(
        "VALIDATION",
      );
    }
    expect(mocks.leave.decideLeaveRequest).not.toHaveBeenCalled();
  });

  it("an employee with a read_write token cannot decide leave", async () => {
    const r = await tool().call(emp, validArgs.decide_leave, ctx(RW_PII));
    expect(r).toEqual(FORBIDDEN);
    expect(mocks.leave.decideLeaveRequest).not.toHaveBeenCalled();
  });

  it("a read token cannot decide leave", async () => {
    const r = await tool().call(hr, validArgs.decide_leave, ctx(grants.read!));
    expect(r).toEqual(READ_ONLY);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "FORBIDDEN", targetIds: [] }),
    );
  });

  it("redacts the reason without the pii scope", async () => {
    const plain = await tool().call(hr, validArgs.decide_leave, ctx(RW));
    expect(plain.ok && plain.data.pii).toBeNull();
    expect(JSON.stringify(plain)).not.toContain("hospital");
    const withPii = await tool().call(hr, validArgs.decide_leave, ctx(RW_PII));
    expect(withPii.ok && withPii.data.pii).toEqual({
      reason: "hospital appointment",
    });
  });

  it("still returns the committed result when the tool-call audit write fails", async () => {
    mocks.audit.mockRejectedValueOnce(new Error("audit down"));
    const r = await tool().call(hr, validArgs.decide_leave, ctx(RW));
    expect(r.ok && r.data.id).toBe(11);
  });
});
