import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { accessTokens, requireBearer } from "@/auth";
import {
  FixedWindowRateLimiter,
  LoginFailureLimiter,
  MCP_BEARER_FAILURE_LIMIT,
  MCP_REQUEST_LIMIT,
  MCP_WINDOW_MS,
  MCP_WRITE_LIMIT,
} from "@/auth/login-limiter";
import type { Role } from "@/contracts/auth";
import type { Actor } from "@/contracts/common";
import {
  MCP_LEAVE_PII_FIELDS,
  MCP_PII_FIELDS,
  MCP_READ_TOOLS,
  MCP_TOOL_NAMES,
  MCP_TOOL_POLICY,
  MCP_WRITE_TOOLS,
  type McpAccessScope,
  type McpToolName,
} from "@/contracts/mcp";
import { SELF_DECISION_MESSAGE } from "@/server/leave/service";
import { createMcpRouteHandlers } from "@/server/mcp/http";
import { allTools } from "@/server/mcp/registry";
import { createMcpAccessService } from "@/server/mcp-access/service";
import { db, makeUser, resetDatabase } from "./helpers";

// QA authorization matrix for /api/mcp (ADR-0010 sections 4-9), driven
// through the route handlers with real Requests, real tokens, real services
// and real audit writes against Postgres. mcp-route.test.ts covers the happy
// paths; this file covers every tool x role x scope, PII, isolation, the
// token lifecycle, audit shape and the write rate limit.

afterAll(() => db.$disconnect());

// ---------------------------------------------------------------------------
// Expected policy, written by hand from ADR-0010 section 6. Do not derive it
// from MCP_TOOL_POLICY: a policy change in code must fail this file until the
// table (and the ADR) are updated too.
// ---------------------------------------------------------------------------

/** Minimum access scope a role needs for the tool, or null: never allowed. */
type Need = McpAccessScope | null;
const EXPECTED: Record<McpToolName, Record<Role, Need>> = {
  get_my_profile: { EMPLOYEE: "read", HR_ADMIN: "read" },
  list_my_leave: { EMPLOYEE: "read", HR_ADMIN: "read" },
  list_notices: { EMPLOYEE: "read", HR_ADMIN: "read" },
  list_departments: { EMPLOYEE: null, HR_ADMIN: "read" },
  list_positions: { EMPLOYEE: null, HR_ADMIN: "read" },
  list_employees: { EMPLOYEE: null, HR_ADMIN: "read" },
  get_employee: { EMPLOYEE: null, HR_ADMIN: "read" },
  list_pending_leave: { EMPLOYEE: null, HR_ADMIN: "read" },
  list_all_leave: { EMPLOYEE: null, HR_ADMIN: "read" },
  request_leave: { EMPLOYEE: "read_write", HR_ADMIN: "read_write" },
  decide_leave: { EMPLOYEE: null, HR_ADMIN: "read_write" },
};

const ROLES = ["EMPLOYEE", "HR_ADMIN"] as const satisfies readonly Role[];
const GRANTS = [
  { access: "read", pii: false },
  { access: "read_write", pii: false },
  { access: "read", pii: true },
  { access: "read_write", pii: true },
] as const;
type Grant = (typeof GRANTS)[number];
const grantLabel = (g: Grant) => `${g.access}${g.pii ? "+pii" : ""}`;

function expectedAllowed(tool: McpToolName, role: Role, g: Grant): boolean {
  const need = EXPECTED[tool][role];
  return need !== null && (need === "read" || g.access === "read_write");
}

const PII_KEYS: readonly string[] = [
  ...MCP_PII_FIELDS,
  ...MCP_LEAVE_PII_FIELDS,
];

// ---------------------------------------------------------------------------
// Route and request helpers
// ---------------------------------------------------------------------------

function route(envEnabled = true, now: () => number = Date.now) {
  const access = createMcpAccessService({
    envEnabled: () => envEnabled,
    tokens: accessTokens,
  });
  const handlers = createMcpRouteHandlers({
    isActive: access.isMcpActive,
    requireBearer,
    tools: allTools,
    limiters: {
      requests: new FixedWindowRateLimiter(
        MCP_REQUEST_LIMIT,
        MCP_WINDOW_MS,
        now,
      ),
      writes: new FixedWindowRateLimiter(MCP_WRITE_LIMIT, MCP_WINDOW_MS, now),
      bearerFailures: new LoginFailureLimiter(
        MCP_BEARER_FAILURE_LIMIT,
        MCP_WINDOW_MS,
        now,
      ),
    },
    allowedOrigin: () => "http://localhost:3000",
  });
  return { ...handlers, access: access.service };
}
type Route = ReturnType<typeof route>;

let nextId = 1;
function rpc(token: string, method: string, params: Record<string, unknown>) {
  return new Request("http://localhost:3000/api/mcp", {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  });
}
const callReq = (token: string, name: string, args: object = {}) =>
  rpc(token, "tools/call", { name, arguments: args });
const listReq = (token: string) => rpc(token, "tools/list", {});

type Json = Record<string, unknown>;
interface ToolResult {
  structuredContent?: Json;
  content: { type: string; text: string }[];
  isError?: true;
}

async function callTool(
  r: Route,
  token: string,
  name: string,
  args: object = {},
): Promise<{ result: ToolResult; raw: string }> {
  const res = await r.POST(callReq(token, name, args));
  const raw = await res.text();
  expect(res.status, raw).toBe(200);
  return { result: (JSON.parse(raw) as { result: ToolResult }).result, raw };
}

async function listTools(r: Route, token: string): Promise<string[]> {
  const res = await r.POST(listReq(token));
  expect(res.status).toBe(200);
  const body = (await res.json()) as { result: { tools: { name: string }[] } };
  return body.result.tools.map((t) => t.name).sort();
}

function toolError(result: ToolResult) {
  expect(result.isError).toBe(true);
  return JSON.parse(result.content[0]!.text) as {
    code: string;
    message: string;
  };
}

/** Every key path in a JSON value whose last key is a PII field name. */
function piiKeyPaths(value: unknown, path = ""): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((v, i) => piiKeyPaths(v, `${path}[${i}]`));
  }
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => [
      ...(PII_KEYS.includes(k) ? [`${path}.${k}`] : []),
      ...piiKeyPaths(v, `${path}.${k}`),
    ]);
  }
  return [];
}

async function maxAuditId(): Promise<number> {
  const row = await db.auditLog.findFirst({
    orderBy: { id: "desc" },
    select: { id: true },
  });
  return row ? Number(row.id) : 0;
}

async function auditSince(id: number) {
  return db.auditLog.findMany({
    where: { id: { gt: id } },
    orderBy: { id: "asc" },
  });
}

// ---------------------------------------------------------------------------
// Seed data. Every PII value is a unique marker, so a leak shows up as a
// substring of the raw response or the audit row.
// ---------------------------------------------------------------------------

interface Person {
  employeeId: number;
  userId: string;
  actor: Actor;
  pii: {
    dateOfBirth: string;
    contactNo: string;
    gender: string;
    maritalStatus: string;
  };
  lastName: string;
  reason: string;
}

async function person(
  role: Role,
  tag: string,
  n: number,
  departmentId?: number,
  positionId?: number,
): Promise<Person> {
  const pii = {
    dateOfBirth: `19${70 + n}-0${n}-1${n}`,
    contactNo: `+1-555-01${n}${n}-${tag}`,
    gender: (["FEMALE", "MALE", "NON_BINARY", "PREFER_NOT_TO_SAY"] as const)[
      n % 4
    ]!,
    maritalStatus: (["SINGLE", "MARRIED", "DIVORCED"] as const)[n % 3]!,
  };
  const lastName = `Surname${tag}`;
  const employee = await db.employee.create({
    data: {
      firstName: `First${tag}`,
      lastName,
      departmentId,
      positionId,
      contactNo: pii.contactNo,
      gender: pii.gender,
      maritalStatus: pii.maritalStatus,
      dateOfBirth: new Date(`${pii.dateOfBirth}T00:00:00Z`),
    },
  });
  const user = await makeUser(employee.id, role);
  return {
    employeeId: employee.id,
    userId: user.id,
    actor: { userId: user.id, employeeId: employee.id, role },
    pii,
    lastName,
    reason: `REASON-${tag}-own`,
  };
}

async function pendingLeave(employeeId: number, reason: string) {
  return db.leaveRequest.create({
    data: {
      employeeId,
      leaveType: "SICK",
      startDate: new Date("2026-12-20T00:00:00Z"),
      endDate: new Date("2026-12-21T00:00:00Z"),
      reason,
      status: "PENDING",
      seenByEmployee: true,
    },
  });
}

/**
 * An HR admin (hr), a second HR admin (so hr is not the sole admin), an
 * employee (emp) and another employee (other), each with PII and an own
 * pending leave request with a reason; a department, a position, a notice.
 */
async function seedWorld(r: Route) {
  const dept = await db.department.create({ data: { name: "Engineering" } });
  const pos = await db.position.create({ data: { name: "Developer" } });
  const hr = await person("HR_ADMIN", "hr", 1, dept.id, pos.id);
  const hr2 = await person("HR_ADMIN", "hrtwo", 2, dept.id, pos.id);
  const emp = await person("EMPLOYEE", "emp", 3, dept.id, pos.id);
  const other = await person("EMPLOYEE", "other", 4, dept.id, pos.id);
  for (const p of [hr, hr2, emp, other]) {
    await pendingLeave(p.employeeId, p.reason);
  }
  await db.notice.create({ data: { title: "Welcome", body: "Hello all" } });
  await r.access.setMcpEnabled(hr.actor, true);
  return { dept, pos, hr, hr2, emp, other };
}

async function token(r: Route, p: Person, g: Grant): Promise<string> {
  const created = await r.access.createMyAccessToken(p.actor, {
    name: `t-${grantLabel(g)}`,
    access: g.access,
    pii: g.pii,
    expiresInDays: 30,
  });
  return created.secret;
}

// ---------------------------------------------------------------------------

describe("expected policy table", () => {
  it("has exactly one row per tool: 9 read tools and 2 write tools", () => {
    expect(MCP_READ_TOOLS).toHaveLength(9);
    expect(MCP_WRITE_TOOLS).toHaveLength(2);
    expect(Object.keys(EXPECTED).sort()).toEqual([...MCP_TOOL_NAMES].sort());
  });

  it("matches MCP_TOOL_POLICY in code", () => {
    for (const tool of MCP_TOOL_NAMES) {
      const policy = MCP_TOOL_POLICY[tool];
      for (const role of ROLES) {
        const need = EXPECTED[tool][role];
        expect(
          (policy.roles as readonly Role[]).includes(role)
            ? policy.access
            : null,
          `${tool} / ${role}`,
        ).toBe(need);
      }
    }
  });
});

describe("authorization matrix: tool x role x scope", () => {
  const r = route();
  let world: Awaited<ReturnType<typeof seedWorld>>;
  const tokens = new Map<string, string>();
  const key = (role: Role, g: Grant) => `${role}:${grantLabel(g)}`;
  const markers: string[] = [];

  beforeAll(async () => {
    await resetDatabase();
    world = await seedWorld(r);
    for (const role of ROLES) {
      const p = role === "HR_ADMIN" ? world.hr : world.emp;
      for (const g of GRANTS) tokens.set(key(role, g), await token(r, p, g));
    }
    for (const p of [world.hr, world.hr2, world.emp, world.other]) {
      markers.push(p.pii.dateOfBirth, p.pii.contactNo, p.reason);
    }
    markers.push("REASON-new", "REASON-decide");
  });

  const caller = (role: Role) => (role === "HR_ADMIN" ? world.hr : world.emp);

  /** Arguments per tool; get_employee and decide_leave target `other`. */
  async function argsFor(tool: McpToolName): Promise<Json> {
    switch (tool) {
      case "get_employee":
        return { id: world.other.employeeId };
      case "request_leave":
        return {
          leaveType: "ANNUAL",
          startDate: "2027-01-04",
          endDate: "2027-01-05",
          reason: "REASON-new",
        };
      case "decide_leave": {
        const lr = await pendingLeave(world.other.employeeId, "REASON-decide");
        return { id: lr.id, decision: "APPROVED" };
      }
      default:
        return {};
    }
  }

  type Item = Json & { id: number; employee?: { id: number }; pii: unknown };

  /** Tool-specific checks of an allowed call's data, PII rule included. */
  function checkData(
    tool: McpToolName,
    data: Json,
    role: Role,
    g: Grant,
    args: Json,
  ) {
    const me = caller(role);
    const items = (data.items ?? []) as Item[];
    const leavePii = (item: Item) => {
      if (g.pii) {
        expect(item.pii).toEqual({ reason: expect.any(String) });
      } else {
        expect(item.pii).toBeNull();
      }
    };
    switch (tool) {
      case "get_my_profile":
        expect(data.id).toBe(me.employeeId);
        expect(data.pii).toEqual(g.pii ? me.pii : null);
        break;
      case "get_employee":
        expect(data.id).toBe(world.other.employeeId);
        expect(data.pii).toEqual(g.pii ? world.other.pii : null);
        break;
      case "list_my_leave":
        expect(items.length).toBeGreaterThan(0);
        for (const i of items) {
          expect(i.employee?.id).toBe(me.employeeId);
          leavePii(i);
        }
        if (g.pii) {
          expect(items.map((i) => i.pii)).toContainEqual({
            reason: me.reason,
          });
        }
        break;
      case "list_pending_leave":
      case "list_all_leave": {
        const others = items.filter(
          (i) => i.employee?.id === world.other.employeeId,
        );
        expect(others.length).toBeGreaterThan(0);
        items.forEach(leavePii);
        if (g.pii) {
          expect(items.map((i) => i.pii)).toContainEqual({
            reason: world.other.reason,
          });
        }
        break;
      }
      case "list_notices":
        expect(items.map((i) => i.title)).toContain("Welcome");
        break;
      case "list_departments":
        expect(items.map((i) => i.name)).toContain("Engineering");
        break;
      case "list_positions":
        expect(items.map((i) => i.name)).toContain("Developer");
        break;
      case "list_employees":
        expect(items.map((i) => i.id)).toEqual(
          expect.arrayContaining([
            world.hr.employeeId,
            world.emp.employeeId,
            world.other.employeeId,
          ]),
        );
        // EmployeeListItem carries no PII, with or without the scope.
        expect(piiKeyPaths(items)).toEqual([]);
        break;
      case "request_leave":
        expect(data).toMatchObject({
          status: "PENDING",
          employee: { id: me.employeeId },
        });
        expect(data.pii).toEqual(g.pii ? { reason: "REASON-new" } : null);
        break;
      case "decide_leave":
        expect(data).toMatchObject({
          id: args.id,
          status: "APPROVED",
          employee: { id: world.other.employeeId },
        });
        expect(data.pii).toEqual(g.pii ? { reason: "REASON-decide" } : null);
        break;
    }
    if (!g.pii) {
      // Nothing PII-named anywhere outside a null `pii`.
      expect(piiKeyPaths(data)).toEqual([]);
    }
  }

  for (const role of ROLES) {
    for (const g of GRANTS) {
      describe(`${role} ${grantLabel(g)}`, () => {
        it("tools/list shows exactly the allowed tools", async () => {
          const expected = MCP_TOOL_NAMES.filter((t) =>
            expectedAllowed(t, role, g),
          ).sort();
          expect(await listTools(r, tokens.get(key(role, g))!)).toEqual(
            expected,
          );
        });

        for (const tool of MCP_TOOL_NAMES) {
          const allowed = expectedAllowed(tool, role, g);
          it(`${tool} -> ${allowed ? "OK" : "FORBIDDEN"}`, async () => {
            const secret = tokens.get(key(role, g))!;
            const args = await argsFor(tool);
            const leaveBefore = await db.leaveRequest.count();
            const auditFrom = await maxAuditId();

            const { result, raw } = await callTool(r, secret, tool, args);

            if (allowed) {
              expect(result.isError, raw).toBeUndefined();
              checkData(tool, result.structuredContent!, role, g, args);
              // The text block carries the same data.
              expect(JSON.parse(result.content[0]!.text)).toEqual(
                result.structuredContent,
              );
            } else {
              const err = toolError(result);
              expect(err.code).toBe("FORBIDDEN");
              // Role failures come first; a role-allowed write on a read
              // token says why.
              expect(err.message).toBe(
                EXPECTED[tool][role] === null
                  ? "You do not have permission to do that."
                  : "This token is read-only.",
              );
              expect(await db.leaveRequest.count()).toBe(leaveBefore);
              if (tool === "decide_leave") {
                const lr = await db.leaveRequest.findUniqueOrThrow({
                  where: { id: args.id as number },
                });
                expect(lr.status).toBe("PENDING");
              }
            }
            if (!g.pii || !allowed) {
              for (const m of markers) expect(raw).not.toContain(m);
            }

            // Audit: exactly one TOOL_CALL entry, ids only.
            const rows = await auditSince(auditFrom);
            const calls = rows.filter((e) => e.action === "TOOL_CALL");
            expect(calls).toHaveLength(1);
            const entry = calls[0]!;
            expect(entry).toMatchObject({
              actorUserId: caller(role).userId,
              source: "MCP",
              targetType: "MCP_TOOL",
              targetId: tool,
              changes: {},
            });
            expect(entry.tokenId).toMatch(/^[a-z2-7]{8}$/);
            expect(secret).toContain(`_${entry.tokenId}_`);
            const details = entry.details as Json;
            expect(Object.keys(details).sort()).toEqual([
              "outcome",
              "targetIds",
              "targetIdsTruncated",
              "targetType",
            ]);
            expect(details.outcome).toBe(allowed ? "OK" : "FORBIDDEN");
            if (allowed) {
              const data = result.structuredContent!;
              const ids = Array.isArray(data.items)
                ? (data.items as Item[]).map((i) => i.id)
                : [data.id];
              expect(details.targetIds).toEqual(ids);
            } else {
              expect(details.targetIds).toEqual([]);
            }
            const stored = JSON.stringify(entry);
            for (const m of markers) expect(stored).not.toContain(m);

            // Domain entries: only a successful write writes one (DECIDE for
            // decide_leave, CREATE for request_leave), from MCP with the same
            // token, before the TOOL_CALL entry.
            const domain = rows.filter((e) => e.action !== "TOOL_CALL");
            if (
              allowed &&
              (tool === "decide_leave" || tool === "request_leave")
            ) {
              const data = result.structuredContent!;
              expect(domain).toHaveLength(1);
              expect(domain[0]).toMatchObject({
                action: tool === "decide_leave" ? "DECIDE" : "CREATE",
                source: "MCP",
                actorUserId: caller(role).userId,
                tokenId: entry.tokenId,
                targetType: "LEAVE_REQUEST",
                targetId: String(data.id),
              });
              expect(domain[0]!.id < entry.id).toBe(true);
            } else {
              expect(domain).toEqual([]);
            }
            // No leave reason (or other marker) in the domain entry either.
            const storedDomain = JSON.stringify(domain);
            for (const m of markers) expect(storedDomain).not.toContain(m);
          });
        }
      });
    }
  }
});

describe("data isolation", () => {
  beforeEach(resetDatabase);

  it("an employee with a read_write+pii token can't reach another employee's data by any argument", async () => {
    const r = route();
    const { emp, other, hr } = await seedWorld(r);
    const secret = await token(r, emp, { access: "read_write", pii: true });
    const otherLeave = await db.leaveRequest.findFirstOrThrow({
      where: { employeeId: other.employeeId },
    });
    const ownLeave = await db.leaveRequest.findFirstOrThrow({
      where: { employeeId: emp.employeeId },
    });
    const leaks = [
      other.lastName,
      other.pii.contactNo,
      other.pii.dateOfBirth,
      other.reason,
      hr.reason,
    ];

    const attempts: [string, Json, string][] = [
      ["get_employee", { id: other.employeeId }, "FORBIDDEN"],
      ["get_employee", { id: emp.employeeId }, "FORBIDDEN"],
      ["get_my_profile", { id: other.employeeId }, "VALIDATION"],
      ["get_my_profile", { employeeId: other.employeeId }, "VALIDATION"],
      ["list_my_leave", { employeeId: other.employeeId }, "VALIDATION"],
      ["list_all_leave", {}, "FORBIDDEN"],
      ["list_pending_leave", {}, "FORBIDDEN"],
      ["list_employees", { status: "ALL" }, "FORBIDDEN"],
      [
        "decide_leave",
        { id: otherLeave.id, decision: "APPROVED" },
        "FORBIDDEN",
      ],
      ["decide_leave", { id: ownLeave.id, decision: "APPROVED" }, "FORBIDDEN"],
      [
        "request_leave",
        {
          leaveType: "SICK",
          startDate: "2027-02-01",
          endDate: "2027-02-01",
          employeeId: other.employeeId,
        },
        "VALIDATION",
      ],
    ];
    for (const [tool, args, code] of attempts) {
      const { result, raw } = await callTool(r, secret, tool, args);
      expect(toolError(result).code, `${tool} ${JSON.stringify(args)}`).toBe(
        code,
      );
      for (const m of leaks) expect(raw).not.toContain(m);
    }
    // Nothing was filed for the other employee, nothing was decided.
    expect(
      await db.leaveRequest.count({ where: { employeeId: other.employeeId } }),
    ).toBe(1);
    expect(await db.leaveRequest.count({ where: { status: "PENDING" } })).toBe(
      4,
    );

    // The employee's own tools return only their own records.
    const mine = await callTool(r, secret, "list_my_leave");
    const items = mine.result.structuredContent!.items as {
      employee: { id: number };
    }[];
    expect(items.map((i) => i.employee.id)).toEqual([emp.employeeId]);
    for (const m of leaks) expect(mine.raw).not.toContain(m);
    const profile = await callTool(r, secret, "get_my_profile");
    expect(profile.result.structuredContent!.id).toBe(emp.employeeId);
  });

  it("HR reads any employee's profile and leave", async () => {
    const r = route();
    const { hr, emp, other } = await seedWorld(r);
    const secret = await token(r, hr, { access: "read", pii: true });
    for (const p of [emp, other]) {
      const { result } = await callTool(r, secret, "get_employee", {
        id: p.employeeId,
      });
      expect(result.structuredContent).toMatchObject({
        id: p.employeeId,
        lastName: p.lastName,
        pii: p.pii,
      });
    }
    const all = await callTool(r, secret, "list_all_leave");
    const reasons = (
      all.result.structuredContent!.items as { pii: { reason: string } }[]
    ).map((i) => i.pii.reason);
    expect(reasons).toEqual(expect.arrayContaining([emp.reason, other.reason]));
  });
});

describe("decide_leave self-decision rule (PR #36)", () => {
  beforeEach(resetDatabase);

  it("HR can't decide their own request while another HR admin is active; can as sole admin", async () => {
    const r = route();
    const { hr, hr2 } = await seedWorld(r);
    const secret = await token(r, hr, { access: "read_write", pii: false });
    const own = await db.leaveRequest.findFirstOrThrow({
      where: { employeeId: hr.employeeId },
    });
    const from = await maxAuditId();

    const refused = await callTool(r, secret, "decide_leave", {
      id: own.id,
      decision: "APPROVED",
    });
    expect(toolError(refused.result)).toEqual({
      code: "FORBIDDEN",
      message: SELF_DECISION_MESSAGE,
    });
    expect(
      (await db.leaveRequest.findUniqueOrThrow({ where: { id: own.id } }))
        .status,
    ).toBe("PENDING");
    const refusedRows = await auditSince(from);
    expect(refusedRows.map((e) => e.action)).toEqual(["TOOL_CALL"]);
    expect(refusedRows[0]!.details).toMatchObject({
      outcome: "FORBIDDEN",
      targetIds: [own.id],
    });

    // hr2 is disabled: hr is now the sole active HR admin.
    await db.user.update({
      where: { id: hr2.userId },
      data: { disabledAt: new Date() },
    });
    const from2 = await maxAuditId();
    const ok = await callTool(r, secret, "decide_leave", {
      id: own.id,
      decision: "REJECTED",
    });
    expect(ok.result.structuredContent).toMatchObject({
      id: own.id,
      status: "REJECTED",
      selfApproved: true,
    });
    expect(
      (await auditSince(from2)).map((e) => [e.action, e.source, e.targetId]),
    ).toEqual([
      ["DECIDE", "MCP", String(own.id)],
      ["TOOL_CALL", "MCP", "decide_leave"],
    ]);
  });
});

describe("token lifecycle at the route", () => {
  beforeEach(resetDatabase);

  it("expired, revoked, terminated-user, disabled-user and unknown tokens get one identical 401", async () => {
    const r = route();
    const { hr } = await seedWorld(r);
    const g = { access: "read_write", pii: true } as const;
    const people = await Promise.all(
      ["exp", "rev", "term", "dis"].map((tag, i) =>
        person("EMPLOYEE", tag, 5 + i),
      ),
    );
    const [expP, revP, termP, disP] = people as [
      Person,
      Person,
      Person,
      Person,
    ];
    const secrets = {
      expired: await token(r, expP, g),
      revoked: await token(r, revP, g),
      terminated: await token(r, termP, g),
      disabled: await token(r, disP, g),
      hrValid: await token(r, hr, g),
    };
    const idOf = (s: string) => s.split("_")[2]!;

    await db.accessToken.update({
      where: { id: idOf(secrets.expired) },
      data: {
        createdAt: new Date(Date.now() - 2 * 86_400_000),
        expiresAt: new Date(Date.now() - 1000),
      },
    });
    await r.access.revokeMyAccessToken(revP.actor, idOf(secrets.revoked));
    // Terminated and disabled directly in the database (no token revoke), so
    // resolution itself must fail closed.
    await db.employee.update({
      where: { id: termP.employeeId },
      data: { employmentStatus: "TERMINATED", terminatedAt: new Date() },
    });
    await db.user.update({
      where: { id: disP.userId },
      data: { disabledAt: new Date() },
    });
    expect(await db.accessToken.count({ where: { revokedAt: null } })).toBe(4);

    const from = await maxAuditId();
    const seen = new Set<string>();
    const cases = [
      secrets.expired,
      secrets.revoked,
      secrets.terminated,
      secrets.disabled,
      `hrm_pat_aaaaaaaa_${"x".repeat(43)}`,
    ];
    for (const secret of cases) {
      for (const req of [
        listReq(secret),
        callReq(secret, "get_my_profile"),
        callReq(secret, "request_leave", {
          leaveType: "SICK",
          startDate: "2027-03-01",
          endDate: "2027-03-01",
        }),
      ]) {
        const res = await r.POST(req);
        expect(res.status).toBe(401);
        seen.add(
          JSON.stringify([
            res.headers.get("www-authenticate"),
            res.headers.get("content-type"),
            await res.text(),
          ]),
        );
      }
    }
    expect([...seen]).toEqual([
      JSON.stringify([
        'Bearer error="invalid_token"',
        "application/json",
        JSON.stringify({
          error: "invalid_token",
          error_description:
            "The access token is missing, invalid, expired or revoked.",
        }),
      ]),
    ]);
    expect(await auditSince(from)).toEqual([]);
    expect(await db.leaveRequest.count()).toBe(4);

    // A valid token from the same client still works.
    expect((await r.POST(listReq(secrets.hrValid))).status).toBe(200);
  });

  it("mustChangePassword is 403 for list and call, for an HR token too", async () => {
    const r = route();
    const { hr } = await seedWorld(r);
    const secret = await token(r, hr, { access: "read_write", pii: true });
    await db.user.update({
      where: { id: hr.userId },
      data: { mustChangePassword: true },
    });
    for (const req of [listReq(secret), callReq(secret, "list_all_leave")]) {
      const res = await r.POST(req);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        error: "password_change_required",
      });
    }
  });

  it("switching off (env or in-app) 404s every token; switching back on restores them", async () => {
    const on = route(true);
    const { hr, emp } = await seedWorld(on);
    const secrets: string[] = [];
    for (const p of [hr, emp]) {
      for (const g of GRANTS) secrets.push(await token(on, p, g));
    }
    const before = await Promise.all(secrets.map((s) => listTools(on, s)));
    const from = await maxAuditId();
    const reqs = (s: string) => [
      listReq(s),
      callReq(s, "get_my_profile"),
      callReq(s, "decide_leave", { id: 1, decision: "APPROVED" }),
    ];

    const envOff = route(false);
    for (const s of secrets) {
      for (const req of reqs(s)) {
        const res = await envOff.POST(req);
        expect(res.status).toBe(404);
        expect(await res.text()).toBe("Not Found");
      }
    }
    await on.access.setMcpEnabled(hr.actor, false);
    for (const s of secrets) {
      for (const req of reqs(s)) expect((await on.POST(req)).status).toBe(404);
    }
    // Nothing ran: no tool calls audited, nothing decided.
    expect(
      (await auditSince(from)).filter((e) => e.action === "TOOL_CALL"),
    ).toEqual([]);
    expect(await db.leaveRequest.count({ where: { status: "PENDING" } })).toBe(
      4,
    );

    await on.access.setMcpEnabled(hr.actor, true);
    const after = await Promise.all(secrets.map((s) => listTools(on, s)));
    expect(after).toEqual(before);
    for (const s of secrets) {
      const { result } = await callTool(on, s, "get_my_profile");
      expect(result.isError).toBeUndefined();
    }
  });
});

describe("rate limits", () => {
  beforeEach(resetDatabase);

  it("the per-token write limit returns 429 with Retry-After, then resets after the window", async () => {
    let clock = Date.now();
    const r = route(true, () => clock);
    const { emp } = await seedWorld(r);
    const secret = await token(r, emp, { access: "read_write", pii: false });
    const other = await token(r, emp, { access: "read_write", pii: false });
    const file = (s: string, day: number) =>
      r.POST(
        callReq(s, "request_leave", {
          leaveType: "CASUAL",
          startDate: `2027-04-${String(day).padStart(2, "0")}`,
          endDate: `2027-04-${String(day).padStart(2, "0")}`,
        }),
      );

    for (let i = 1; i <= MCP_WRITE_LIMIT; i++) {
      expect((await file(secret, i)).status).toBe(200);
    }
    const from = await maxAuditId();
    const leaves = await db.leaveRequest.count();
    const limited = await file(secret, 20);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await limited.json()).toMatchObject({ error: "rate_limited" });
    expect(await db.leaveRequest.count()).toBe(leaves);
    expect(await auditSince(from)).toEqual([]);

    // Reads on the same token and writes on another token are unaffected.
    expect((await r.POST(callReq(secret, "list_my_leave"))).status).toBe(200);
    expect((await file(other, 21)).status).toBe(200);

    clock += MCP_WINDOW_MS + 1;
    expect((await file(secret, 22)).status).toBe(200);
  });
});
