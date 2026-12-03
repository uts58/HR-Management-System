import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/contracts/common";
import type { EmployeeDetail, EmployeeListItem } from "@/contracts/employee";
import type { LeaveRequest } from "@/contracts/leave";
import {
  MCP_LEAVE_PII_FIELDS,
  MCP_PII_FIELDS,
  MCP_READ_TOOLS,
  MCP_TOOL_POLICY,
  type McpReadToolName,
  type McpTokenGrant,
} from "@/contracts/mcp";

const mocks = vi.hoisted(() => ({
  audit: vi.fn(async () => {}),
  employee: {
    getMyProfile: vi.fn(),
    getEmployee: vi.fn(),
    listEmployees: vi.fn(),
  },
  leave: {
    listMyLeaveRequests: vi.fn(),
    listPendingLeaveRequests: vi.fn(),
    listAllLeaveRequests: vi.fn(),
    markMyLeaveDecisionsSeen: vi.fn(),
  },
  notice: { listRecentNotices: vi.fn() },
  org: { listDepartments: vi.fn(), listPositions: vi.fn() },
}));

vi.mock("../audit", () => ({ writeMcpToolAudit: mocks.audit }));
vi.mock("../../employee/service", () => ({ employeeService: mocks.employee }));
vi.mock("../../leave/service", () => ({ leaveService: mocks.leave }));
vi.mock("../../notice/service", () => ({ noticeService: mocks.notice }));
vi.mock("../../org/service", () => ({ orgService: mocks.org }));

const { MCP_READ_TOOL_DEFS, toolsFor } = await import("../registry");

const hr: Actor = { userId: "u-hr", employeeId: 1, role: "HR_ADMIN" };
const emp: Actor = { userId: "u-emp", employeeId: 2, role: "EMPLOYEE" };
const actors = { HR_ADMIN: hr, EMPLOYEE: emp } as const;

const grants: Record<string, McpTokenGrant> = {
  read: { access: "read", pii: false },
  "read+pii": { access: "read", pii: true },
  read_write: { access: "read_write", pii: false },
  "read_write+pii": { access: "read_write", pii: true },
};
const ctx = (grant: McpTokenGrant) => ({ tokenId: "tok12345", grant });

function detail(id: number, placeholder = false): EmployeeDetail {
  return {
    id,
    firstName: "Ann",
    middleName: null,
    lastName: "Lee",
    fullName: "Ann Lee",
    department: { id: 1, label: "Ops" },
    position: { id: 2, label: "Clerk" },
    employmentType: "FULL_TIME",
    hireDate: "2020-01-01",
    employeeNumber: "E1",
    country: "Sweden",
    homeTown: "Lund",
    contactNo: "555-0100",
    email: placeholder ? "ann@users.invalid" : "ann@example.com",
    emailIsPlaceholder: placeholder,
    gender: "FEMALE",
    maritalStatus: "SINGLE",
    dateOfBirth: "1990-01-01",
    username: "ann",
    status: "ACTIVE",
    terminatedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  } as EmployeeDetail;
}

function leave(id: number, employeeId: number): LeaveRequest {
  return {
    id,
    employee: { id: employeeId, name: "Ann Lee", status: "ACTIVE" },
    leaveType: "SICK",
    startDate: "2026-12-01",
    endDate: "2026-12-02",
    reason: "hospital appointment",
    status: "PENDING",
    seenByEmployee: false,
    createdAt: "2026-11-30T00:00:00.000Z",
    decidedAt: null,
    selfApproved: false,
  } as LeaveRequest;
}

const listItem = { id: 3, fullName: "Bo" } as EmployeeListItem;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.employee.getMyProfile.mockImplementation(async (a: Actor) =>
    detail(a.employeeId!),
  );
  mocks.employee.getEmployee.mockImplementation(async (_a, id: number) =>
    detail(id),
  );
  mocks.employee.listEmployees.mockResolvedValue([listItem]);
  mocks.leave.listMyLeaveRequests.mockImplementation(async (a: Actor) => [
    leave(10, a.employeeId!),
  ]);
  mocks.leave.listPendingLeaveRequests.mockResolvedValue([leave(11, 3)]);
  mocks.leave.listAllLeaveRequests.mockResolvedValue([
    leave(11, 3),
    leave(12, 4),
  ]);
  mocks.notice.listRecentNotices.mockResolvedValue([
    { id: 1, title: "t", body: "b", type: "GENERAL", createdAt: "x" },
  ]);
  mocks.org.listDepartments.mockResolvedValue([{ id: 1, name: "Ops" }]);
  mocks.org.listPositions.mockResolvedValue([{ id: 2, name: "Clerk" }]);
});

const validArgs: Record<McpReadToolName, unknown> = {
  get_my_profile: {},
  list_my_leave: {},
  list_notices: {},
  list_departments: {},
  list_positions: {},
  list_employees: {},
  get_employee: { id: 3 },
  list_pending_leave: {},
  list_all_leave: {},
};

const serviceFor: Record<McpReadToolName, ReturnType<typeof vi.fn>> = {
  get_my_profile: mocks.employee.getMyProfile,
  list_my_leave: mocks.leave.listMyLeaveRequests,
  list_notices: mocks.notice.listRecentNotices,
  list_departments: mocks.org.listDepartments,
  list_positions: mocks.org.listPositions,
  list_employees: mocks.employee.listEmployees,
  get_employee: mocks.employee.getEmployee,
  list_pending_leave: mocks.leave.listPendingLeaveRequests,
  list_all_leave: mocks.leave.listAllLeaveRequests,
};

describe("read tool registry", () => {
  it("defines every v1 read tool, read-only", () => {
    expect(Object.keys(MCP_READ_TOOL_DEFS).sort()).toEqual(
      [...MCP_READ_TOOLS].sort(),
    );
    for (const tool of Object.values(MCP_READ_TOOL_DEFS)) {
      expect(tool.annotations.readOnlyHint).toBe(true);
    }
  });

  it("lists only what the role may call", () => {
    const names = (a: Actor) =>
      toolsFor(a, grants.read!)
        .map((t) => t.name)
        .sort();
    expect(names(emp)).toEqual(
      ["get_my_profile", "list_my_leave", "list_notices"].sort(),
    );
    expect(names(hr)).toEqual([...MCP_READ_TOOLS].sort());
  });
});

describe("authorization matrix (role x scope x tool)", () => {
  const cases = MCP_READ_TOOLS.flatMap((tool) =>
    (["EMPLOYEE", "HR_ADMIN"] as const).flatMap((role) =>
      Object.keys(grants).map((g) => [tool, role, g] as const),
    ),
  );

  it.each(cases)("%s as %s with %s", async (tool, role, g) => {
    const allowed = (MCP_TOOL_POLICY[tool].roles as readonly string[]).includes(
      role,
    );
    const result = await MCP_READ_TOOL_DEFS[tool].call(
      actors[role],
      validArgs[tool],
      ctx(grants[g]!),
    );
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    if (allowed) {
      expect(result.ok).toBe(true);
      expect(serviceFor[tool]).toHaveBeenCalledTimes(1);
      expect(serviceFor[tool].mock.calls[0]![0]).toEqual({
        ...actors[role],
        source: "MCP",
      });
    } else {
      expect(result).toEqual({
        ok: false,
        error: {
          code: "FORBIDDEN",
          message: "You do not have permission to do that.",
        },
      });
      expect(serviceFor[tool]).not.toHaveBeenCalled();
    }
  });
});

describe("own vs others", () => {
  it("get_my_profile and list_my_leave take no id: ownership comes from the token", async () => {
    for (const tool of ["get_my_profile", "list_my_leave"] as const) {
      const r = await MCP_READ_TOOL_DEFS[tool].call(
        emp,
        { id: 3 },
        ctx(grants["read+pii"]!),
      );
      expect(r.ok ? null : r.error.code).toBe("VALIDATION");
    }
    expect(mocks.employee.getMyProfile).not.toHaveBeenCalled();
    expect(mocks.leave.listMyLeaveRequests).not.toHaveBeenCalled();
  });

  it("an employee cannot read another employee or all leave", async () => {
    for (const tool of [
      "get_employee",
      "list_employees",
      "list_pending_leave",
      "list_all_leave",
    ] as const) {
      const r = await MCP_READ_TOOL_DEFS[tool].call(
        emp,
        validArgs[tool],
        ctx(grants["read_write+pii"]!),
      );
      expect(r.ok ? null : r.error.code).toBe("FORBIDDEN");
    }
  });

  it("list_my_leave does not mark decisions seen", async () => {
    await MCP_READ_TOOL_DEFS.list_my_leave.call(emp, {}, ctx(grants.read!));
    expect(mocks.leave.markMyLeaveDecisionsSeen).not.toHaveBeenCalled();
  });

  it("passes tool arguments to the service", async () => {
    await MCP_READ_TOOL_DEFS.get_employee.call(
      hr,
      { id: 9 },
      ctx(grants.read!),
    );
    expect(mocks.employee.getEmployee).toHaveBeenCalledWith(
      expect.anything(),
      9,
    );
    await MCP_READ_TOOL_DEFS.list_employees.call(
      hr,
      { status: "ALL" },
      ctx(grants.read!),
    );
    expect(mocks.employee.listEmployees).toHaveBeenCalledWith(
      expect.anything(),
      { status: "ALL" },
    );
    await MCP_READ_TOOL_DEFS.list_notices.call(
      emp,
      { limit: 20 },
      ctx(grants.read!),
    );
    expect(mocks.notice.listRecentNotices).toHaveBeenCalledWith(
      expect.anything(),
      20,
    );
    const tooMany = await MCP_READ_TOOL_DEFS.list_notices.call(
      emp,
      { limit: 51 },
      ctx(grants.read!),
    );
    expect(tooMany.ok ? null : tooMany.error.code).toBe("VALIDATION");
  });
});

describe("PII minimisation", () => {
  const employeeReads = [
    [emp, "get_my_profile"],
    [hr, "get_my_profile"],
    [hr, "get_employee"],
  ] as const;

  it.each(employeeReads)(
    "%#: employee reads withhold PII without the scope, own record included",
    async (actor, tool) => {
      const r = await MCP_READ_TOOL_DEFS[tool].call(
        actor,
        validArgs[tool],
        ctx(grants.read_write!),
      );
      if (!r.ok) throw new Error(r.error.message);
      expect(r.data.pii).toBeNull();
      for (const f of [...MCP_PII_FIELDS, "emailIsPlaceholder"]) {
        expect(r.data).not.toHaveProperty(f);
      }
      expect(JSON.stringify(r.data)).not.toContain("555-0100");
      expect(JSON.stringify(r.data)).not.toContain("1990-01-01");
    },
  );

  it.each(employeeReads)(
    "%#: employee reads include PII under `pii` with the scope",
    async (actor, tool) => {
      const r = await MCP_READ_TOOL_DEFS[tool].call(
        actor,
        validArgs[tool],
        ctx(grants["read+pii"]!),
      );
      if (!r.ok) throw new Error(r.error.message);
      expect(r.data.pii).toEqual({
        dateOfBirth: "1990-01-01",
        contactNo: "555-0100",
        gender: "FEMALE",
        maritalStatus: "SINGLE",
      });
      for (const f of MCP_PII_FIELDS) expect(r.data).not.toHaveProperty(f);
    },
  );

  it("placeholder emails are null", async () => {
    mocks.employee.getMyProfile.mockResolvedValueOnce(detail(2, true));
    const r = await MCP_READ_TOOL_DEFS.get_my_profile.call(
      emp,
      {},
      ctx(grants["read+pii"]!),
    );
    expect(r.ok && r.data.email).toBeNull();
  });

  const leaveReads = [
    [emp, "list_my_leave"],
    [hr, "list_my_leave"],
    [hr, "list_pending_leave"],
    [hr, "list_all_leave"],
  ] as const;

  it.each(leaveReads)(
    "%#: leave reads withhold the reason without the scope, own requests included",
    async (actor, tool) => {
      const r = await MCP_READ_TOOL_DEFS[tool].call(
        actor,
        {},
        ctx(grants.read!),
      );
      if (!r.ok) throw new Error(r.error.message);
      expect(r.data.items.length).toBeGreaterThan(0);
      for (const item of r.data.items) {
        expect(item.pii).toBeNull();
        for (const f of MCP_LEAVE_PII_FIELDS)
          expect(item).not.toHaveProperty(f);
      }
      expect(JSON.stringify(r.data)).not.toContain("hospital");
    },
  );

  it.each(leaveReads)(
    "%#: leave reads include the reason under `pii` with the scope",
    async (actor, tool) => {
      const r = await MCP_READ_TOOL_DEFS[tool].call(
        actor,
        {},
        ctx(grants["read+pii"]!),
      );
      if (!r.ok) throw new Error(r.error.message);
      for (const item of r.data.items) {
        expect(item.pii).toEqual({ reason: "hospital appointment" });
        expect(item).not.toHaveProperty("reason");
      }
    },
  );

  it("audits returned ids with the tool's target type", async () => {
    await MCP_READ_TOOL_DEFS.list_all_leave.call(hr, {}, ctx(grants.read!));
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: "list_all_leave",
        targetType: "LeaveRequest",
        targetIds: [11, 12],
        outcome: "OK",
      }),
    );
  });
});
