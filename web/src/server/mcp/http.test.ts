import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  FixedWindowRateLimiter,
  LoginFailureLimiter,
} from "@/auth/login-limiter";
import type { Role } from "@/contracts/auth";
import {
  MCP_HTTP_ERRORS,
  MCP_TOOL_NAMES,
  MCP_TOOL_POLICY,
  type McpTokenGrant,
  type McpToolPolicy,
  type TokenSession,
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
    applyForLeave: vi.fn(),
    decideLeaveRequest: vi.fn(),
  },
  notice: { listRecentNotices: vi.fn() },
  org: { listDepartments: vi.fn(), listPositions: vi.fn() },
}));

vi.mock("./audit", () => ({ writeMcpToolAudit: mocks.audit }));
vi.mock("../employee/service", () => ({ employeeService: mocks.employee }));
vi.mock("../leave/service", () => ({ leaveService: mocks.leave }));
vi.mock("../notice/service", () => ({ noticeService: mocks.notice }));
vi.mock("../org/service", () => ({ orgService: mocks.org }));
vi.mock("../mcp-access/service", () => ({ isMcpActive: vi.fn() }));
vi.mock("../auth-seam", () => ({
  isAuthError: (e: unknown) =>
    typeof e === "object" &&
    e !== null &&
    (e as { name?: unknown }).name === "AuthError",
  mcpLimiters: {},
  requireBearer: vi.fn(),
}));

const { createMcpRouteHandlers } = await import("./http");
const { allTools } = await import("./registry");

class FakeAuthError extends Error {
  override readonly name = "AuthError";
  constructor(readonly code: "UNAUTHENTICATED" | "FORBIDDEN") {
    super(code);
  }
}

const ORIGIN = "https://hr.example.com";
const URL_ = `${ORIGIN}/api/mcp`;
const TOKEN = "hrm_pat_abcdefgh_secret";

function tokenSession(role: Role, grant: McpTokenGrant): TokenSession {
  return {
    session: {
      user: {
        userId: `u-${role}`,
        employeeId: role === "HR_ADMIN" ? 1 : 2,
        username: "ann",
        displayName: "Ann",
        role,
        mustChangePassword: false,
      },
      expires: "2027-01-01T00:00:00.000Z",
    },
    tokenId: "abcdefgh",
    grant,
  };
}

let active: boolean;
let resolveBearer: (headers: Headers) => Promise<TokenSession>;
let limiters: {
  requests: FixedWindowRateLimiter;
  writes: FixedWindowRateLimiter;
  bearerFailures: LoginFailureLimiter;
};

function handlers() {
  return createMcpRouteHandlers({
    isActive: async () => active,
    requireBearer: (h) => resolveBearer(h),
    tools: allTools,
    limiters,
    allowedOrigin: () => ORIGIN,
  });
}

let nextId = 1;
function rpc(
  method: string,
  params: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  return new Request(URL_, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      authorization: `Bearer ${TOKEN}`,
      "x-forwarded-for": "203.0.113.9",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  });
}

async function json(res: Response) {
  return (await res.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

const call = (name: string, args: Record<string, unknown> = {}) =>
  rpc("tools/call", { name, arguments: args });

const READ: McpTokenGrant = { access: "read", pii: false };
const RW: McpTokenGrant = { access: "read_write", pii: false };

beforeEach(() => {
  vi.clearAllMocks();
  active = true;
  resolveBearer = async () => tokenSession("EMPLOYEE", READ);
  limiters = {
    requests: new FixedWindowRateLimiter(60, 60_000),
    writes: new FixedWindowRateLimiter(10, 60_000),
    bearerFailures: new LoginFailureLimiter(20, 60_000),
  };
});

describe("gate order", () => {
  it("404 plain Not Found while MCP is not active, before any auth", async () => {
    active = false;
    const bearer = vi.fn(resolveBearer);
    resolveBearer = bearer;
    const { POST, GET, DELETE, OPTIONS } = handlers();
    for (const res of [
      await POST(rpc("tools/list")),
      await GET(),
      await DELETE(),
      await OPTIONS(),
    ]) {
      expect(res.status).toBe(404);
      expect(await res.text()).toBe("Not Found");
    }
    expect(bearer).not.toHaveBeenCalled();
  });

  it("GET, DELETE and OPTIONS are 405 when active", async () => {
    const { GET, DELETE, OPTIONS } = handlers();
    for (const res of [await GET(), await DELETE(), await OPTIONS()]) {
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
  });

  it("401 invalid_token with WWW-Authenticate for every bearer failure", async () => {
    resolveBearer = async () => {
      throw new FakeAuthError("UNAUTHENTICATED");
    };
    const res = await handlers().POST(rpc("tools/list"));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      'Bearer error="invalid_token"',
    );
    expect(await json(res)).toEqual({
      error: "invalid_token",
      error_description: MCP_HTTP_ERRORS.invalid_token,
    });
  });

  it("403 password_change_required for mustChangePassword", async () => {
    resolveBearer = async () => {
      throw new FakeAuthError("FORBIDDEN");
    };
    const res = await handlers().POST(rpc("tools/list"));
    expect(res.status).toBe(403);
    expect(await json(res)).toEqual({
      error: "password_change_required",
      error_description: MCP_HTTP_ERRORS.password_change_required,
    });
  });

  it("other errors from the bearer lookup are not swallowed", async () => {
    resolveBearer = async () => {
      throw new Error("db down");
    };
    await expect(handlers().POST(rpc("tools/list"))).rejects.toThrow("db down");
  });

  it("403 forbidden_origin for a foreign Origin; our own origin passes", async () => {
    const { POST } = handlers();
    const bad = await POST(
      rpc("tools/list", {}, { origin: "https://evil.example" }),
    );
    expect(bad.status).toBe(403);
    expect((await json(bad)).error).toBe("forbidden_origin");
    const ok = await POST(rpc("tools/list", {}, { origin: ORIGIN }));
    expect(ok.status).toBe(200);
  });

  it("ignores cookies: a request without a bearer header goes to requireBearer as-is", async () => {
    const seen: Headers[] = [];
    resolveBearer = async (h) => {
      seen.push(h);
      throw new FakeAuthError("UNAUTHENTICATED");
    };
    const req = rpc("tools/list", {}, { cookie: "hr.session_token=abc" });
    req.headers.delete("authorization");
    expect((await handlers().POST(req)).status).toBe(401);
    expect(seen[0]?.get("authorization")).toBeNull();
  });
});

describe("rate limits (ADR-0010 section 9)", () => {
  it("20 failed bearer authentications per IP, then 429 before the lookup", async () => {
    const bearer = vi.fn(async () => {
      throw new FakeAuthError("UNAUTHENTICATED");
    });
    resolveBearer = bearer;
    const { POST } = handlers();
    for (let i = 0; i < 20; i++) {
      expect((await POST(rpc("tools/list"))).status).toBe(401);
    }
    const res = await POST(rpc("tools/list"));
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await json(res)).error).toBe("rate_limited");
    expect(bearer).toHaveBeenCalledTimes(20);
    // Another IP is unaffected.
    expect(
      (await POST(rpc("tools/list", {}, { "x-forwarded-for": "198.51.100.1" })))
        .status,
    ).toBe(401);
  });

  it("60 requests per token per minute, then 429 with Retry-After", async () => {
    const { POST } = handlers();
    for (let i = 0; i < 60; i++) {
      expect((await POST(rpc("tools/list"))).status).toBe(200);
    }
    const res = await POST(rpc("tools/list"));
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
  });

  it("at most 10 write-tool calls per token per minute", async () => {
    resolveBearer = async () => tokenSession("EMPLOYEE", RW);
    mocks.leave.applyForLeave.mockImplementation(async () => leave(7));
    const { POST } = handlers();
    const args = {
      leaveType: "SICK",
      startDate: "2026-12-10",
      endDate: "2026-12-11",
    };
    for (let i = 0; i < 10; i++) {
      expect((await POST(call("request_leave", args))).status).toBe(200);
    }
    expect((await POST(call("request_leave", args))).status).toBe(429);
    expect(mocks.leave.applyForLeave).toHaveBeenCalledTimes(10);
    // Reads still work for the same token.
    expect((await POST(rpc("tools/list"))).status).toBe(200);
  });
});

function leave(id: number) {
  return {
    id,
    employee: { id: 2, name: "Ann Lee" },
    leaveType: "SICK",
    startDate: "2026-12-10",
    endDate: "2026-12-11",
    reason: "flu",
    status: "PENDING",
    seenByEmployee: true,
    createdAt: "2026-12-01T00:00:00.000Z",
    decidedAt: null,
    selfApproved: false,
  };
}

describe("protocol", () => {
  it("answers initialize statelessly with tools capability and no session id", async () => {
    const res = await handlers().POST(
      rpc("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "0" },
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("mcp-session-id")).toBeNull();
    const body = await json(res);
    expect(body.result.capabilities.tools).toBeDefined();
    expect(body.result.serverInfo.name).toBe("hr-management-system");
  });

  it.each([
    ["EMPLOYEE", READ],
    ["EMPLOYEE", RW],
    ["HR_ADMIN", READ],
    ["HR_ADMIN", RW],
  ] as const)(
    "tools/list for %s %o lists exactly the allowed tools",
    async (role, grant) => {
      resolveBearer = async () => tokenSession(role, grant);
      const res = await handlers().POST(rpc("tools/list"));
      const { tools } = (await json(res)).result as {
        tools: {
          name: string;
          inputSchema: { type: string };
          annotations: { readOnlyHint: boolean };
        }[];
      };
      const expected = MCP_TOOL_NAMES.filter((n) => {
        const p: McpToolPolicy = MCP_TOOL_POLICY[n];
        return (
          p.roles.includes(role) &&
          (p.access === "read" || grant.access === "read_write")
        );
      });
      expect(tools.map((t) => t.name).sort()).toEqual([...expected].sort());
      for (const t of tools) {
        expect(t.inputSchema.type).toBe("object");
        expect(t.annotations.readOnlyHint).toBe(
          MCP_TOOL_POLICY[t.name as keyof typeof MCP_TOOL_POLICY].access ===
            "read",
        );
      }
    },
  );

  it("a read call returns structured content and writes the TOOL_CALL audit entry", async () => {
    mocks.notice.listRecentNotices.mockResolvedValue([
      { id: 4, title: "Hi", body: "x", createdAt: "2026-12-01T00:00:00.000Z" },
    ]);
    const res = await handlers().POST(call("list_notices", { limit: 3 }));
    const { result } = await json(res);
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent.items).toHaveLength(1);
    expect(JSON.parse(result.content[0].text)).toEqual(
      result.structuredContent,
    );
    expect(mocks.notice.listRecentNotices).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u-EMPLOYEE",
        source: "MCP",
        tokenId: "abcdefgh",
      }),
      3,
    );
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: "u-EMPLOYEE",
        tokenId: "abcdefgh",
        tool: "list_notices",
        outcome: "OK",
        targetType: "Notice",
        targetIds: [4],
      }),
    );
  });

  it("an unlisted tool called anyway is an isError FORBIDDEN result, audited", async () => {
    const res = await handlers().POST(call("list_employees"));
    const { result } = await json(res);
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mocks.employee.listEmployees).not.toHaveBeenCalled();
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ tool: "list_employees", outcome: "FORBIDDEN" }),
    );
  });

  it("rejects a JSON-RPC batch before dispatch: no tool runs, no audit", async () => {
    const message = (id: number) => ({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "list_notices", arguments: {} },
    });
    const res = await handlers().POST(
      new Request(URL_, {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          authorization: `Bearer ${TOKEN}`,
        },
        body: JSON.stringify([message(1), message(2), message(3)]),
      }),
    );
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({
      jsonrpc: "2.0",
      error: {
        code: -32600,
        message: "Invalid Request: JSON-RPC batches are not supported",
      },
      id: null,
    });
    expect(mocks.notice.listRecentNotices).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("a batch of writes doesn't touch the write limit", async () => {
    resolveBearer = async () => tokenSession("EMPLOYEE", RW);
    const writes = vi.spyOn(limiters.writes, "consume");
    const body = Array.from({ length: 20 }, (_, i) => ({
      jsonrpc: "2.0",
      id: i,
      method: "tools/call",
      params: { name: "request_leave", arguments: {} },
    }));
    const res = await handlers().POST(
      new Request(URL_, {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          authorization: `Bearer ${TOKEN}`,
        },
        body: JSON.stringify(body),
      }),
    );
    expect(res.status).toBe(400);
    expect(writes).not.toHaveBeenCalled();
    expect(mocks.leave.applyForLeave).not.toHaveBeenCalled();
  });

  it("a write with a read token is FORBIDDEN 'This token is read-only.'", async () => {
    const res = await handlers().POST(
      call("request_leave", {
        leaveType: "SICK",
        startDate: "2026-12-10",
        endDate: "2026-12-11",
      }),
    );
    const { result } = await json(res);
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toEqual({
      code: "FORBIDDEN",
      message: "This token is read-only.",
    });
    expect(mocks.leave.applyForLeave).not.toHaveBeenCalled();
  });

  it("a write call with read_write succeeds and redacts the reason", async () => {
    resolveBearer = async () => tokenSession("EMPLOYEE", RW);
    mocks.leave.applyForLeave.mockResolvedValue(leave(9));
    const res = await handlers().POST(
      call("request_leave", {
        leaveType: "SICK",
        startDate: "2026-12-10",
        endDate: "2026-12-11",
        reason: "flu",
      }),
    );
    const { result } = await json(res);
    expect(result.structuredContent).toMatchObject({ id: 9, pii: null });
    expect(JSON.stringify(result)).not.toContain("flu");
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ tool: "request_leave", targetIds: [9] }),
    );
  });

  it("validation errors are isError VALIDATION results, not JSON-RPC errors", async () => {
    const res = await handlers().POST(call("list_notices", { limit: 999 }));
    const { result } = await json(res);
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text).code).toBe("VALIDATION");
  });

  it("an unknown tool is a JSON-RPC error", async () => {
    const res = await handlers().POST(call("drop_tables"));
    const body = await json(res);
    expect(body.error.code).toBe(-32602);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("malformed JSON gets the transport's parse error", async () => {
    const req = rpc("tools/list");
    const res = await handlers().POST(
      new Request(req.url, {
        method: "POST",
        headers: req.headers,
        body: "{not json",
      }),
    );
    expect(res.status).toBe(400);
    expect((await json(res)).error.code).toBe(-32700);
  });
});
