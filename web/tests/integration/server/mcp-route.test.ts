import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { accessTokens, requireBearer } from "@/auth";
import {
  FixedWindowRateLimiter,
  LoginFailureLimiter,
} from "@/auth/login-limiter";
import type { CreateAccessTokenInput } from "@/contracts/mcp";
import { createMcpRouteHandlers } from "@/server/mcp/http";
import { allTools } from "@/server/mcp/registry";
import { createMcpAccessService } from "@/server/mcp-access/service";
import { db, makePerson, resetDatabase } from "./helpers";

// /api/mcp end to end: real token resolution, real switch, real services and
// the real TOOL_CALL audit write against Postgres.

beforeEach(resetDatabase);
afterAll(() => db.$disconnect());

function route(envEnabled: boolean) {
  const access = createMcpAccessService({
    envEnabled: () => envEnabled,
    tokens: accessTokens,
  });
  const handlers = createMcpRouteHandlers({
    isActive: access.isMcpActive,
    requireBearer,
    tools: allTools,
    limiters: {
      requests: new FixedWindowRateLimiter(60, 60_000),
      writes: new FixedWindowRateLimiter(10, 60_000),
      bearerFailures: new LoginFailureLimiter(20, 60_000),
    },
    allowedOrigin: () => "http://localhost:3000",
  });
  return { ...handlers, access: access.service };
}

let nextId = 1;
function call(token: string, name: string, args: Record<string, unknown>) {
  return new Request("http://localhost:3000/api/mcp", {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
}

const tokenInput = (
  access: CreateAccessTokenInput["access"],
): CreateAccessTokenInput => ({
  name: "Assistant",
  access,
  pii: false,
  expiresInDays: 30,
});

async function setup() {
  const hr = await makePerson("HR_ADMIN", { firstName: "Hr", lastName: "A" });
  const emp = await makePerson("EMPLOYEE", { firstName: "Em", lastName: "B" });
  const on = route(true);
  await on.access.setMcpEnabled(hr.actor, true);
  const empToken = await on.access.createMyAccessToken(
    emp.actor,
    tokenInput("read_write"),
  );
  return { hr, emp, on, empToken };
}

async function result(res: Response) {
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    result: { structuredContent?: Record<string, unknown>; isError?: true };
  };
  return body.result;
}

describe("/api/mcp", () => {
  it("is 404 with the env gate off and with the in-app switch off", async () => {
    const { hr, on, empToken } = await setup();
    const req = () => call(empToken.secret, "get_my_profile", {});
    expect((await route(false).POST(req())).status).toBe(404);

    await on.access.setMcpEnabled(hr.actor, false);
    expect((await on.POST(req())).status).toBe(404);

    // Switching back on: the token was kept and works again.
    await on.access.setMcpEnabled(hr.actor, true);
    expect((await on.POST(req())).status).toBe(200);
  });

  it("is 401 for unknown and revoked tokens, 403 when a password change is due", async () => {
    const { emp, on, empToken } = await setup();
    const unknown = await on.POST(
      call("hrm_pat_aaaaaaaa_" + "x".repeat(43), "get_my_profile", {}),
    );
    expect(unknown.status).toBe(401);

    await db.user.update({
      where: { id: emp.user.id },
      data: { mustChangePassword: true },
    });
    const pending = await on.POST(call(empToken.secret, "get_my_profile", {}));
    expect(pending.status).toBe(403);
    expect(((await pending.json()) as { error: string }).error).toBe(
      "password_change_required",
    );

    await on.access.revokeMyAccessToken(emp.actor, empToken.token.id);
    const revoked = await on.POST(call(empToken.secret, "get_my_profile", {}));
    expect(revoked.status).toBe(401);
  });

  it("OPTIONS is 404 while off and 405 while on", async () => {
    const { hr, on } = await setup();
    expect((await on.OPTIONS()).status).toBe(405);
    await on.access.setMcpEnabled(hr.actor, false);
    expect((await on.OPTIONS()).status).toBe(404);
    expect((await route(false).OPTIONS()).status).toBe(404);
  });

  it("a JSON-RPC batch is rejected: no tool runs and nothing is audited", async () => {
    const { on, empToken } = await setup();
    const one = await call(empToken.secret, "get_my_profile", {}).json();
    const res = await on.POST(
      new Request("http://localhost:3000/api/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          authorization: `Bearer ${empToken.secret}`,
        },
        body: JSON.stringify([one, { ...(one as object), id: 999 }]),
      }),
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: number } }).error.code).toBe(
      -32600,
    );
    expect(await db.auditLog.count({ where: { action: "TOOL_CALL" } })).toBe(0);
  });

  it("a read call returns redacted data and writes the TOOL_CALL entry", async () => {
    const { emp, on, empToken } = await setup();
    const r = await result(
      await on.POST(call(empToken.secret, "get_my_profile", {})),
    );
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toMatchObject({
      id: emp.employee.id,
      pii: null,
    });

    const rows = await db.auditLog.findMany({
      where: { action: "TOOL_CALL" },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorUserId: emp.user.id,
      source: "MCP",
      tokenId: empToken.token.id,
      targetType: "MCP_TOOL",
      targetId: "get_my_profile",
      details: {
        outcome: "OK",
        targetType: "Employee",
        targetIds: [emp.employee.id],
        targetIdsTruncated: false,
      },
    });
  });

  it("write calls: an employee files leave, HR decides it; every step audited with the token", async () => {
    const { hr, emp, on, empToken } = await setup();
    const r = await result(
      await on.POST(
        call(empToken.secret, "request_leave", {
          leaveType: "SICK",
          startDate: "2026-12-20",
          endDate: "2026-12-21",
          reason: "Flu",
        }),
      ),
    );
    expect(r.structuredContent).toMatchObject({
      status: "PENDING",
      employee: { id: emp.employee.id },
      pii: null,
    });
    const id = r.structuredContent!.id as number;
    expect(await db.leaveRequest.count()).toBe(1);

    const hrToken = await on.access.createMyAccessToken(
      hr.actor,
      tokenInput("read_write"),
    );
    const decided = await result(
      await on.POST(
        call(hrToken.secret, "decide_leave", { id, decision: "APPROVED" }),
      ),
    );
    expect(decided.structuredContent).toMatchObject({ id, status: "APPROVED" });

    const entries = await db.auditLog.findMany({
      where: { source: "MCP" },
      orderBy: { id: "asc" },
    });
    // The leave service's CREATE and DECIDE entries and both TOOL_CALL
    // entries name the token that made the call.
    expect(
      entries.map((e) => [e.action, e.actorUserId, e.tokenId, e.targetId]),
    ).toEqual([
      ["CREATE", emp.user.id, empToken.token.id, String(id)],
      ["TOOL_CALL", emp.user.id, empToken.token.id, "request_leave"],
      ["DECIDE", hr.user.id, hrToken.token.id, String(id)],
      ["TOOL_CALL", hr.user.id, hrToken.token.id, "decide_leave"],
    ]);
    expect(entries[1]?.details).toMatchObject({
      outcome: "OK",
      targetIds: [id],
    });
    // The reason stays out of the audit log.
    expect(JSON.stringify(entries)).not.toContain("Flu");
  });

  it("a read-only token can't write; the refusal is audited", async () => {
    const { emp, on } = await setup();
    const readOnly = await on.access.createMyAccessToken(
      emp.actor,
      tokenInput("read"),
    );
    const r = await result(
      await on.POST(
        call(readOnly.secret, "request_leave", {
          leaveType: "SICK",
          startDate: "2026-12-20",
          endDate: "2026-12-21",
        }),
      ),
    );
    expect(r.isError).toBe(true);
    expect(await db.leaveRequest.count()).toBe(0);
    const row = await db.auditLog.findFirstOrThrow({
      where: { action: "TOOL_CALL" },
    });
    expect(row.details).toMatchObject({ outcome: "FORBIDDEN" });
    expect(
      await db.auditLog.count({ where: { targetType: "LEAVE_REQUEST" } }),
    ).toBe(0);
  });
});
