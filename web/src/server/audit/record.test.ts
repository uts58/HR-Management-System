import { describe, expect, it, vi } from "vitest";
import { diffSnapshots, recordAudit, recordMcpToolCall } from "./record";

function fakeTx() {
  const create = vi.fn(async () => ({ id: 1 }));
  return { tx: { auditLog: { create } } as never, create };
}

describe("diffSnapshots", () => {
  it("keeps only changed fields, as before/after pairs", () => {
    expect(
      diffSnapshots(
        { firstName: "Ann", lastName: "Lee", email: null },
        { firstName: "Ann", lastName: "Smith", email: "a@x.io" },
      ),
    ).toEqual({
      lastName: { before: "Lee", after: "Smith" },
      email: { before: null, after: "a@x.io" },
    });
  });

  it("a create has a null before for every field", () => {
    expect(diffSnapshots(null, { role: "EMPLOYEE", disabledAt: null })).toEqual(
      { role: { before: null, after: "EMPLOYEE" } },
    );
  });

  it("stores instants as ISO strings and treats undefined as null", () => {
    const at = new Date("2026-12-01T10:00:00.000Z");
    expect(
      diffSnapshots({ terminatedAt: null, x: undefined }, { terminatedAt: at }),
    ).toEqual({
      terminatedAt: { before: null, after: "2026-12-01T10:00:00.000Z" },
    });
  });
});

describe("recordAudit", () => {
  const actor = { userId: "u-1" };

  it("writes exactly one entry through the given tx", async () => {
    const { tx, create } = fakeTx();
    const written = await recordAudit(tx, {
      actor,
      action: "TERMINATE",
      target: { type: "EMPLOYEE", id: 7 },
      before: { employmentStatus: "ACTIVE" },
      after: { employmentStatus: "TERMINATED" },
    });
    expect(written).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({
      data: {
        actorUserId: "u-1",
        action: "TERMINATE",
        source: "WEB",
        targetType: "EMPLOYEE",
        targetId: "7",
        changes: {
          employmentStatus: { before: "ACTIVE", after: "TERMINATED" },
        },
        tokenId: null,
      },
      select: { id: true },
    });
  });

  it("a null actor is the system", async () => {
    const { tx, create } = fakeTx();
    await recordAudit(tx, {
      actor: null,
      action: "CREATE",
      target: { type: "ACCOUNT", id: "u-2" },
      before: null,
      after: { username: "admin" },
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ actorUserId: null }),
      }),
    );
  });

  it("takes the source from the event, then the actor, then WEB", async () => {
    const { tx, create } = fakeTx();
    const base = {
      action: "CREATE" as const,
      target: { type: "EMPLOYEE" as const, id: 1 },
      before: null,
      after: { firstName: "Ann" },
    };
    await recordAudit(tx, { ...base, actor: { userId: "u", source: "MCP" } });
    await recordAudit(tx, { ...base, actor, source: "MCP" });
    await recordAudit(tx, { ...base, actor });
    expect(
      create.mock.calls.map(
        (c) => (c as unknown as [{ data: { source: string } }])[0].data.source,
      ),
    ).toEqual(["MCP", "MCP", "WEB"]);
  });

  it("an UPDATE that changed nothing writes nothing", async () => {
    const { tx, create } = fakeTx();
    const written = await recordAudit(tx, {
      actor,
      action: "UPDATE",
      target: { type: "EMPLOYEE", id: 1 },
      before: { firstName: "Ann" },
      after: { firstName: "Ann" },
    });
    expect(written).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });
});

describe("MCP entries (ADR-0010)", () => {
  it("records the token id of an MCP actor", async () => {
    const { tx, create } = fakeTx();
    await recordAudit(tx, {
      actor: { userId: "u", source: "MCP", tokenId: "abcdefgh" },
      action: "DECIDE",
      target: { type: "LEAVE_REQUEST", id: 3 },
      before: { status: "PENDING" },
      after: { status: "APPROVED" },
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ source: "MCP", tokenId: "abcdefgh" }),
      }),
    );
  });

  it("writes a TOOL_CALL entry with ids and outcome only", async () => {
    const { tx, create } = fakeTx();
    await recordMcpToolCall(tx, {
      actorUserId: "u",
      tokenId: "abcdefgh",
      tool: "list_employees",
      outcome: "OK",
      targetType: "Employee",
      targetIds: Array.from({ length: 600 }, (_, i) => i + 1),
      targetIdsTruncated: false,
      at: "2026-12-02T10:00:00.000Z" as never,
    });
    const data = (
      create.mock.calls[0] as unknown as [
        { data: Record<string, unknown> & { details: { targetIds: [] } } },
      ]
    )[0].data;
    expect(data).toMatchObject({
      actorUserId: "u",
      action: "TOOL_CALL",
      source: "MCP",
      tokenId: "abcdefgh",
      targetType: "MCP_TOOL",
      targetId: "list_employees",
      changes: {},
      details: {
        outcome: "OK",
        targetType: "Employee",
        targetIdsTruncated: true,
      },
    });
    expect(data.details.targetIds).toHaveLength(500);
  });
});
