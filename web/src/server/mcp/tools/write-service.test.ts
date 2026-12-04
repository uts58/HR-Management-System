import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/contracts/common";
import type { McpTokenGrant } from "@/contracts/mcp";

// The write tools run against the real leave service with a fake database, so
// the self-decision rule, the PENDING-only rule and the domain audit entry
// (with source MCP) are the service's own, unchanged.

const m = vi.hoisted(() => {
  const tx = {
    leaveRequest: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
      create: vi.fn(),
    },
    user: { count: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
    auditLog: { create: vi.fn(async () => ({ id: 1 })) },
    $executeRaw: vi.fn(async () => 0),
  };
  return {
    toolAudit: vi.fn(async () => {}),
    tx,
    db: {
      ...tx,
      $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    },
  };
});

vi.mock("../audit", () => ({ writeMcpToolAudit: m.toolAudit }));
vi.mock("../../db", () => ({ db: m.db }));

const { requestLeave, decideLeave } = await import("./write");
const { setMailerForTesting } = await import("../../notify/mailer");
const { flushNotifications } = await import("../../notify/leave");

const hr: Actor = { userId: "u-hr", employeeId: 1, role: "HR_ADMIN" };
const emp: Actor = { userId: "u-emp", employeeId: 2, role: "EMPLOYEE" };
const RW: McpTokenGrant = { access: "read_write", pii: false };
const ctx = { tokenId: "tok12345", grant: RW };

function row(id: number, employeeId: number, status = "PENDING") {
  return {
    id,
    leaveType: "SICK",
    startDate: new Date("2026-12-10T00:00:00Z"),
    endDate: new Date("2026-12-11T00:00:00Z"),
    reason: "hospital appointment",
    status,
    seenByEmployee: status === "PENDING",
    createdAt: new Date("2026-12-01T00:00:00Z"),
    decidedAt: status === "PENDING" ? null : new Date("2026-12-02T00:00:00Z"),
    selfApproved: false,
    employee: {
      id: employeeId,
      firstName: "Ann",
      middleName: null,
      lastName: "Lee",
      employmentStatus: "ACTIVE",
    },
  };
}

/** Request `id` belongs to `ownerId`; `others` other active HR admins exist. */
function arrange(ownerId: number, others: number, decided = false) {
  m.tx.leaveRequest.findUnique.mockImplementation(
    async ({ select }: { select: Record<string, unknown> }) =>
      "employee" in select
        ? row(11, ownerId, decided ? "REJECTED" : "APPROVED")
        : { employeeId: ownerId },
  );
  m.tx.leaveRequest.updateMany.mockResolvedValue({ count: decided ? 0 : 1 });
  m.tx.user.count.mockResolvedValue(others);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("decide_leave through leaveService.decideLeaveRequest", () => {
  it("writes the domain DECIDE audit entry with source MCP, plus the tool-call entry", async () => {
    arrange(3, 1);
    const r = await decideLeave.call(hr, { id: 11, decision: "APPROVED" }, ctx);
    expect(r.ok).toBe(true);
    expect(m.tx.auditLog.create).toHaveBeenCalledTimes(1);
    expect(m.tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          actorUserId: "u-hr",
          action: "DECIDE",
          source: "MCP",
          targetType: "LEAVE_REQUEST",
          targetId: "11",
        }),
      }),
    );
    expect(m.toolAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: "decide_leave",
        outcome: "OK",
        targetIds: [11],
      }),
    );
  });

  it("blocks deciding your own request while another HR admin is active", async () => {
    arrange(1, 1);
    const r = await decideLeave.call(hr, { id: 11, decision: "APPROVED" }, ctx);
    expect(r).toEqual({
      ok: false,
      error: {
        code: "FORBIDDEN",
        message:
          "You can't decide your own leave request. Another HR admin must decide it.",
      },
    });
    expect(m.tx.$executeRaw).toHaveBeenCalled();
    expect(m.tx.leaveRequest.updateMany).not.toHaveBeenCalled();
    expect(m.tx.auditLog.create).not.toHaveBeenCalled();
    expect(m.toolAudit).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "FORBIDDEN", targetIds: [11] }),
    );
  });

  it("lets the sole active HR admin decide their own request (selfApproved)", async () => {
    arrange(1, 0);
    const r = await decideLeave.call(hr, { id: 11, decision: "APPROVED" }, ctx);
    expect(r.ok).toBe(true);
    expect(m.tx.leaveRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 11, status: "PENDING" },
        data: expect.objectContaining({ selfApproved: true }),
      }),
    );
    expect(m.tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ source: "MCP" }),
      }),
    );
  });

  it("an already-decided request is CONFLICT and writes no domain audit", async () => {
    arrange(3, 1, true);
    const r = await decideLeave.call(hr, { id: 11, decision: "APPROVED" }, ctx);
    expect(r).toEqual({
      ok: false,
      error: {
        code: "CONFLICT",
        message: "This leave request has already been decided.",
      },
    });
    expect(m.tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("an unknown id is NOT_FOUND", async () => {
    m.tx.leaveRequest.findUnique.mockResolvedValue(null);
    const r = await decideLeave.call(hr, { id: 99, decision: "APPROVED" }, ctx);
    expect(r.ok ? null : r.error.code).toBe("NOT_FOUND");
  });
});

describe("request_leave through leaveService.applyForLeave", () => {
  it("always files for the token's own employee", async () => {
    m.db.leaveRequest.create.mockResolvedValue(row(20, 2));
    const r = await requestLeave.call(
      emp,
      { leaveType: "SICK", startDate: "2026-12-10", endDate: "2026-12-11" },
      ctx,
    );
    expect(r.ok && r.data.id).toBe(20);
    expect(m.db.leaveRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ employeeId: 2, status: "PENDING" }),
      }),
    );
  });

  it("writes the domain CREATE audit entry with source MCP and the token, without the reason", async () => {
    m.tx.leaveRequest.create.mockResolvedValue(row(20, 2));
    // The route builds the MCP actor with the token id (ADR-0010 §8).
    const r = await requestLeave.call(
      { ...emp, source: "MCP", tokenId: "tok12345" },
      {
        leaveType: "SICK",
        startDate: "2026-12-10",
        endDate: "2026-12-11",
        reason: "hospital appointment",
      },
      ctx,
    );
    expect(r.ok).toBe(true);
    expect(m.db.$transaction).toHaveBeenCalledTimes(1);
    expect(m.tx.auditLog.create).toHaveBeenCalledTimes(1);
    expect(m.tx.auditLog.create).toHaveBeenCalledWith({
      data: {
        actorUserId: "u-emp",
        action: "CREATE",
        source: "MCP",
        targetType: "LEAVE_REQUEST",
        targetId: "20",
        tokenId: "tok12345",
        changes: {
          employeeId: { before: null, after: 2 },
          leaveType: { before: null, after: "SICK" },
          startDate: { before: null, after: "2026-12-10" },
          endDate: { before: null, after: "2026-12-11" },
          status: { before: null, after: "PENDING" },
        },
      },
      select: { id: true },
    });
    expect(m.toolAudit).toHaveBeenCalledWith(
      expect.objectContaining({ tool: "request_leave", outcome: "OK" }),
    );
  });

  it("an invalid request writes no domain audit entry", async () => {
    const r = await requestLeave.call(
      emp,
      { leaveType: "SICK", startDate: "2026-12-11", endDate: "2026-12-10" },
      ctx,
    );
    expect(r.ok ? null : r.error.code).toBe("VALIDATION");
    expect(m.tx.leaveRequest.create).not.toHaveBeenCalled();
    expect(m.tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("an account without an employee record is FORBIDDEN", async () => {
    const r = await requestLeave.call(
      { ...hr, employeeId: null },
      { leaveType: "SICK", startDate: "2026-12-10", endDate: "2026-12-11" },
      ctx,
    );
    expect(r).toEqual({
      ok: false,
      error: {
        code: "FORBIDDEN",
        message: "Your account is not linked to an employee record.",
      },
    });
    expect(m.db.leaveRequest.create).not.toHaveBeenCalled();
    expect(m.tx.auditLog.create).not.toHaveBeenCalled();
  });
});

describe("email notifications from the MCP write tools (ADR-0011)", () => {
  const recipient = (id: string, email: string) => ({
    id,
    email,
    emailIsPlaceholder: false,
    disabledAt: null,
    employee: { employmentStatus: "ACTIVE" },
  });

  beforeEach(() => vi.stubEnv("BETTER_AUTH_URL", "https://hr.example.com"));
  afterEach(() => {
    setMailerForTesting(undefined);
    vi.unstubAllEnvs();
  });

  it("request_leave emails HR admins; decide_leave emails the employee", async () => {
    const send = vi.fn(async () => {});
    setMailerForTesting({ send });
    m.tx.leaveRequest.create.mockResolvedValue(row(20, 2));
    m.tx.user.findMany.mockResolvedValue([recipient("u-hr", "hr@example.com")]);
    const req = await requestLeave.call(
      emp,
      { leaveType: "SICK", startDate: "2026-12-10", endDate: "2026-12-11" },
      ctx,
    );
    expect(req.ok).toBe(true);
    await flushNotifications();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ to: "hr@example.com" }),
    );

    send.mockClear();
    arrange(2, 1);
    m.tx.user.findUnique.mockResolvedValue(
      recipient("u-emp", "ann@example.com"),
    );
    const dec = await decideLeave.call(
      hr,
      { id: 11, decision: "APPROVED" },
      ctx,
    );
    expect(dec.ok).toBe(true);
    await flushNotifications();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ to: "ann@example.com" }),
    );
  });

  it("a mailer that throws does not affect the tool result", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    setMailerForTesting({
      send: vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      }),
    });
    arrange(2, 1);
    m.tx.user.findUnique.mockResolvedValue(
      recipient("u-emp", "ann@example.com"),
    );
    const r = await decideLeave.call(hr, { id: 11, decision: "REJECTED" }, ctx);
    expect(r.ok).toBe(true);
    await flushNotifications();
    expect(errors).toHaveBeenCalledTimes(1);
    errors.mockRestore();
  });
});
