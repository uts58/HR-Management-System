import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { accessTokens } from "@/auth";
import type { CreateAccessTokenInput } from "@/contracts/mcp";
import { recordMcpToolCall } from "@/server/audit/record";
import {
  createMcpAccessService,
  MCP_OFF_MESSAGE,
  MCP_UNAVAILABLE_MESSAGE,
} from "@/server/mcp-access/service";
import { db, makePerson, rejection, resetDatabase } from "./helpers";

beforeEach(resetDatabase);
afterAll(() => db.$disconnect());

const input: CreateAccessTokenInput = {
  name: "Laptop",
  access: "read",
  pii: false,
  expiresInDays: 30,
};

function service(envEnabled: boolean) {
  return createMcpAccessService({
    envEnabled: () => envEnabled,
    tokens: accessTokens,
  });
}

async function people() {
  const hr = await makePerson("HR_ADMIN", { firstName: "Hr", lastName: "A" });
  const emp = await makePerson("EMPLOYEE", { firstName: "Em", lastName: "B" });
  return { hr: hr.actor, emp: emp.actor };
}

describe("two-level switch", () => {
  it("env off: unavailable, switch can't be turned on, no tokens", async () => {
    const { hr, emp } = await people();
    const off = service(false);
    expect(await off.service.getMcpStatus(emp)).toEqual({
      available: false,
      enabled: false,
      active: false,
    });
    expect(await rejection(off.service.setMcpEnabled(hr, true))).toMatchObject({
      code: "FORBIDDEN",
      message: MCP_UNAVAILABLE_MESSAGE,
    });
    expect(
      (await rejection(off.service.createMyAccessToken(emp, input))).code,
    ).toBe("FORBIDDEN");

    // Even with the switch on in the database, the env gate wins.
    await service(true).service.setMcpEnabled(hr, true);
    expect(await off.isMcpActive()).toBe(false);
    expect((await off.service.getMcpStatus(hr)).active).toBe(false);
  });

  it("env on: default off; HR toggles; active only with both", async () => {
    const { hr, emp } = await people();
    const on = service(true);
    expect(await on.service.getMcpStatus(emp)).toEqual({
      available: true,
      enabled: false,
      active: false,
    });
    expect(await on.isMcpActive()).toBe(false);
    expect(
      await rejection(on.service.createMyAccessToken(emp, input)),
    ).toMatchObject({ code: "FORBIDDEN", message: MCP_OFF_MESSAGE });

    expect(await on.service.setMcpEnabled(hr, true)).toEqual({
      available: true,
      enabled: true,
      active: true,
    });
    expect(await on.isMcpActive()).toBe(true);
    const created = await on.service.createMyAccessToken(emp, input);
    expect(created.secret).toMatch(/^hrm_pat_/);

    // Off again: tokens are kept, not revoked; creation is refused.
    await on.service.setMcpEnabled(hr, false);
    expect(await on.isMcpActive()).toBe(false);
    expect(
      (await rejection(on.service.createMyAccessToken(emp, input))).code,
    ).toBe("FORBIDDEN");
    const [listed] = await on.service.listMyAccessTokens(emp);
    expect(listed?.revokedAt).toBeNull();
    // List and revoke keep working while switched off.
    await on.service.revokeMyAccessToken(emp, created.token.id);
  });

  it("only HR admins can toggle; every change is audited, no-ops are not", async () => {
    const { hr, emp } = await people();
    const on = service(true);
    expect((await rejection(on.service.setMcpEnabled(emp, true))).code).toBe(
      "FORBIDDEN",
    );
    await on.service.setMcpEnabled(hr, true);
    await on.service.setMcpEnabled(hr, true);
    await on.service.setMcpEnabled(hr, false);
    const rows = await db.auditLog.findMany({
      where: { targetType: "ORG_SETTINGS" },
      orderBy: { id: "asc" },
    });
    expect(rows.map((r) => [r.actorUserId, r.action, r.changes])).toEqual([
      [hr.userId, "UPDATE", { mcpEnabled: { before: false, after: true } }],
      [hr.userId, "UPDATE", { mcpEnabled: { before: true, after: false } }],
    ]);
    const settings = await db.orgSettings.findUniqueOrThrow({
      where: { id: 1 },
    });
    expect(settings).toMatchObject({
      mcpEnabled: false,
      updatedById: hr.userId,
    });
  });
});

describe("token permissions", () => {
  async function activeSetup() {
    const p = await people();
    const on = service(true);
    await on.service.setMcpEnabled(p.hr, true);
    return { ...p, s: on.service };
  }

  it("users manage only their own tokens", async () => {
    const { hr, emp, s } = await activeSetup();
    const mine = await s.createMyAccessToken(emp, input);
    const hrs = await s.createMyAccessToken(hr, input);
    expect((await s.listMyAccessTokens(emp)).map((t) => t.id)).toEqual([
      mine.token.id,
    ]);
    expect(
      (await rejection(s.revokeMyAccessToken(emp, hrs.token.id))).code,
    ).toBe("NOT_FOUND");
  });

  it("HR list/revoke-any is HR only; HR revocation is audited with the HR actor", async () => {
    const { hr, emp, s } = await activeSetup();
    const created = await s.createMyAccessToken(emp, input);

    expect((await rejection(s.listAllAccessTokens(emp))).code).toBe(
      "FORBIDDEN",
    );
    expect(
      (await rejection(s.revokeAnyAccessToken(emp, created.token.id))).code,
    ).toBe("FORBIDDEN");

    const all = await s.listAllAccessTokens(hr);
    expect(all.map((t) => [t.id, t.owner.userId])).toEqual([
      [created.token.id, emp.userId],
    ]);

    await s.revokeAnyAccessToken(hr, created.token.id);
    await s.revokeAnyAccessToken(hr, created.token.id);
    expect((await rejection(s.revokeAnyAccessToken(hr, "zzzzzzzz"))).code).toBe(
      "NOT_FOUND",
    );

    const revokes = await db.auditLog.findMany({
      where: { targetType: "ACCESS_TOKEN", action: "REVOKE" },
    });
    expect(revokes).toHaveLength(1);
    expect(revokes[0]).toMatchObject({
      actorUserId: hr.userId,
      targetId: created.token.id,
    });
    const row = await db.accessToken.findUniqueOrThrow({
      where: { id: created.token.id },
    });
    expect(
      (revokes[0]?.changes as { revokedAt: { after: string } }).revokedAt.after,
    ).toBe(row.revokedAt?.toISOString());
  });

  it("the cap is enforced through the service", async () => {
    const { emp, s } = await activeSetup();
    for (let i = 0; i < 10; i += 1) await s.createMyAccessToken(emp, input);
    expect((await rejection(s.createMyAccessToken(emp, input))).code).toBe(
      "CONFLICT",
    );
  });
});

describe("MCP audit entries", () => {
  it("tool calls and MCP-sourced changes carry the token id", async () => {
    const { emp } = await people();
    const { token } = await accessTokens.createAccessToken(emp.userId, input);
    await recordMcpToolCall(db, {
      actorUserId: emp.userId,
      tokenId: token.id,
      tool: "get_my_profile",
      outcome: "FORBIDDEN",
      targetType: null,
      targetIds: [],
      targetIdsTruncated: false,
      at: new Date().toISOString() as never,
    });
    const row = await db.auditLog.findFirstOrThrow({
      where: { action: "TOOL_CALL" },
    });
    expect(row).toMatchObject({
      source: "MCP",
      tokenId: token.id,
      targetType: "MCP_TOOL",
      targetId: "get_my_profile",
      details: { outcome: "FORBIDDEN", targetIds: [] },
    });

    // The database refuses a token id on a non-MCP entry.
    await expect(
      db.auditLog.create({
        data: {
          action: "UPDATE",
          source: "WEB",
          targetType: "ACCOUNT",
          targetId: emp.userId,
          changes: {},
          tokenId: token.id,
        },
      }),
    ).rejects.toThrow();
  });
});
