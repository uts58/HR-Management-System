import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { accessTokens, accountAdmin, requireBearer } from "@/auth";
import { hashAccessToken } from "@/auth/access-token-format";
import {
  LAST_USED_INTERVAL_MS,
  MAX_TOKENS_MESSAGE,
} from "@/auth/access-tokens";
import type { CreateAccessTokenInput } from "@/contracts/mcp";
import { createEmployee, createUser, prisma, resetDb } from "./helpers";

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const DAY_MS = 24 * 60 * 60 * 1000;
const input: CreateAccessTokenInput = {
  name: "Work laptop",
  access: "read",
  pii: false,
  expiresInDays: 90,
};

const bearer = (token: string) =>
  new Headers({ authorization: `Bearer ${token}` });

async function rejection(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e as { name: string; code: string; message: string };
  }
  throw new Error("Expected the promise to reject");
}

async function auditRows() {
  return prisma.auditLog.findMany({
    where: { targetType: "ACCESS_TOKEN" },
    orderBy: { id: "asc" },
  });
}

describe("createAccessToken", () => {
  it("returns the secret once and stores only its SHA-256", async () => {
    const userId = await createUser({ username: "ann" });
    const created = await accessTokens.createAccessToken(userId, {
      ...input,
      access: "read_write",
      pii: true,
      expiresInDays: 7,
    });
    expect(created.secret).toMatch(
      new RegExp(`^hrm_pat_${created.token.id}_[A-Za-z0-9_-]{43}$`),
    );
    expect(created.token).toMatchObject({
      name: "Work laptop",
      displayPrefix: `hrm_pat_${created.token.id}`,
      grant: { access: "read_write", pii: true },
      lastUsedAt: null,
      revokedAt: null,
    });
    expect(JSON.stringify(created.token)).not.toContain(created.secret);

    const row = await prisma.accessToken.findUniqueOrThrow({
      where: { id: created.token.id },
    });
    expect(row.tokenHash).toBe(hashAccessToken(created.secret));
    expect(row.scopes).toEqual(["read_write", "pii"]);
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(7 * DAY_MS);
    const stored = JSON.stringify(row);
    expect(stored).not.toContain(created.secret.slice(17));

    const [entry] = await auditRows();
    expect(entry).toMatchObject({
      actorUserId: userId,
      action: "CREATE",
      targetId: created.token.id,
      source: "WEB",
    });
    expect(JSON.stringify(entry?.changes)).not.toContain(
      created.secret.slice(17),
    );
  });

  it("offers 7, 30 or 90 days only, and the database caps expiry at 90", async () => {
    const userId = await createUser({ username: "ann" });
    for (const days of [7, 30, 90] as const) {
      const { token } = await accessTokens.createAccessToken(userId, {
        ...input,
        expiresInDays: days,
      });
      const ms = Date.parse(token.expiresAt) - Date.parse(token.createdAt);
      expect(ms).toBe(days * DAY_MS);
    }
    for (const days of [0, 1, 91, 365]) {
      const err = await rejection(
        accessTokens.createAccessToken(userId, {
          ...input,
          expiresInDays: days as never,
        }),
      );
      expect(err.code).toBe("VALIDATION");
    }
    await expect(
      prisma.accessToken.create({
        data: {
          id: "zzzzzzzz",
          userId,
          name: "x",
          tokenHash: "a".repeat(64),
          scopes: ["read"],
          expiresAt: new Date(Date.now() + 91 * DAY_MS),
        },
      }),
    ).rejects.toThrow();
  });

  it("the database rejects other scope sets", async () => {
    const userId = await createUser({ username: "ann" });
    for (const scopes of [["pii"], ["pii", "read"], ["admin"], []]) {
      await expect(
        prisma.accessToken.create({
          data: {
            id: "zzzzzzzz",
            userId,
            name: "x",
            tokenHash: "b".repeat(64),
            scopes,
            expiresAt: new Date(Date.now() + DAY_MS),
          },
        }),
      ).rejects.toThrow();
    }
  });

  it("allows 10 active tokens; revoked and expired ones don't count", async () => {
    const userId = await createUser({ username: "ann" });
    const ids: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      ids.push((await accessTokens.createAccessToken(userId, input)).token.id);
    }
    const err = await rejection(accessTokens.createAccessToken(userId, input));
    expect(err).toMatchObject({
      code: "CONFLICT",
      message: MAX_TOKENS_MESSAGE,
    });

    await accessTokens.revokeAccessToken(userId, ids[0]!);
    await accessTokens.createAccessToken(userId, input);
    await prisma.accessToken.update({
      where: { id: ids[1]! },
      data: {
        createdAt: new Date(Date.now() - 10 * DAY_MS),
        expiresAt: new Date(Date.now() - DAY_MS),
      },
    });
    await accessTokens.createAccessToken(userId, input);
    expect(
      (await rejection(accessTokens.createAccessToken(userId, input))).code,
    ).toBe("CONFLICT");

    // Another user's cap is separate.
    const other = await createUser({ username: "bob" });
    await accessTokens.createAccessToken(other, input);
  });

  it("concurrent creates cannot pass the cap", async () => {
    const userId = await createUser({ username: "ann" });
    for (let i = 0; i < 8; i += 1) {
      await accessTokens.createAccessToken(userId, input);
    }
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        accessTokens.createAccessToken(userId, input),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect(
      await prisma.accessToken.count({ where: { userId, revokedAt: null } }),
    ).toBe(10);
  });
});

describe("list and revoke", () => {
  it("lists own tokens newest first, hides old inactive ones, never the secret", async () => {
    const ann = await createUser({ username: "ann" });
    const bob = await createUser({ username: "bob" });
    const a1 = await accessTokens.createAccessToken(ann, input);
    const a2 = await accessTokens.createAccessToken(ann, {
      ...input,
      name: "Second",
    });
    const old = await accessTokens.createAccessToken(ann, input);
    await accessTokens.createAccessToken(bob, input);
    await prisma.accessToken.update({
      where: { id: old.token.id },
      data: {
        createdAt: new Date(Date.now() - 200 * DAY_MS),
        expiresAt: new Date(Date.now() - 110 * DAY_MS),
      },
    });

    const list = await accessTokens.listAccessTokens(ann);
    expect(list.map((t) => t.id)).toEqual([a2.token.id, a1.token.id]);
    expect(JSON.stringify(list)).not.toContain("token_hash");
    expect(JSON.stringify(list)).not.toContain(a1.secret);
    expect(list[0]).not.toHaveProperty("tokenHash");
  });

  it("revoke is idempotent, audited once and NOT_FOUND for another user's token", async () => {
    const ann = await createUser({ username: "ann" });
    const bob = await createUser({ username: "bob" });
    const { token } = await accessTokens.createAccessToken(ann, input);

    expect(
      (await rejection(accessTokens.revokeAccessToken(bob, token.id))).code,
    ).toBe("NOT_FOUND");
    expect(
      (await rejection(accessTokens.revokeAccessToken(ann, "zzzzzzzz"))).code,
    ).toBe("NOT_FOUND");

    await accessTokens.revokeAccessToken(ann, token.id);
    await accessTokens.revokeAccessToken(ann, token.id);
    const [listed] = await accessTokens.listAccessTokens(ann);
    expect(listed?.revokedAt).not.toBeNull();

    const revokes = (await auditRows()).filter((r) => r.action === "REVOKE");
    expect(revokes).toHaveLength(1);
    expect(revokes[0]).toMatchObject({ actorUserId: ann, targetId: token.id });
  });

  it("HR list shows owner details and no secret or hash", async () => {
    const employeeId = await createEmployee({
      firstName: "Ann",
      lastName: "Lee",
    });
    const ann = await createUser({ username: "ann", employeeId });
    const created = await accessTokens.createAccessToken(ann, input);
    const [row] = await accessTokens.listAllAccessTokens();
    expect(row).toMatchObject({
      id: created.token.id,
      owner: {
        userId: ann,
        username: "ann",
        displayName: "Ann Lee",
        employee: { id: employeeId, name: "Ann Lee" },
      },
    });
    const json = JSON.stringify(row);
    expect(json).not.toContain(created.secret);
    expect(json).not.toContain(hashAccessToken(created.secret));
  });
});

describe("authenticateBearer / requireBearer", () => {
  it("resolves a valid token to the user's session and grant", async () => {
    const employeeId = await createEmployee({
      firstName: "Ann",
      lastName: "Lee",
    });
    const ann = await createUser({
      username: "ann",
      role: "HR_ADMIN",
      employeeId,
    });
    const { token, secret } = await accessTokens.createAccessToken(ann, {
      ...input,
      pii: true,
    });
    const resolved = await accessTokens.authenticateBearer(bearer(secret));
    expect(resolved).toEqual({
      tokenId: token.id,
      grant: { access: "read", pii: true },
      session: {
        user: {
          userId: ann,
          employeeId,
          username: "ann",
          displayName: "Ann Lee",
          role: "HR_ADMIN",
          mustChangePassword: false,
        },
        expires: token.expiresAt,
      },
    });
  });

  it("returns null for missing, malformed, unknown, tampered, revoked and expired tokens", async () => {
    const ann = await createUser({ username: "ann" });
    const { secret } = await accessTokens.createAccessToken(ann, input);
    const revoked = await accessTokens.createAccessToken(ann, input);
    await accessTokens.revokeAccessToken(ann, revoked.token.id);
    const expired = await accessTokens.createAccessToken(ann, input);
    await prisma.accessToken.update({
      where: { id: expired.token.id },
      data: {
        createdAt: new Date(Date.now() - 2 * DAY_MS),
        expiresAt: new Date(Date.now() - 1000),
      },
    });
    const flip = (s: string) => s.slice(0, -1) + (s.endsWith("A") ? "B" : "A");

    const cases: Headers[] = [
      new Headers(),
      new Headers({ authorization: secret }),
      new Headers({ authorization: `bearer ${secret}` }),
      new Headers({ cookie: `token=${secret}` }),
      bearer(flip(secret)),
      bearer(`${secret.slice(0, 8)}zzzzzzzz${secret.slice(16)}`),
      bearer("hrm_pat_garbage"),
      bearer(revoked.secret),
      bearer(expired.secret),
    ];
    for (const headers of cases) {
      expect(await accessTokens.authenticateBearer(headers)).toBeNull();
      expect(await rejection(requireBearer(headers))).toMatchObject({
        name: "AuthError",
        code: "UNAUTHENTICATED",
      });
    }
    expect(
      await accessTokens.authenticateBearer(bearer(secret)),
    ).not.toBeNull();
  });

  it("rejects disabled users and terminated employees like an unknown token", async () => {
    const disabled = await createUser({ username: "dis", disabled: true });
    const t1 = await accessTokens.createAccessToken(disabled, input);
    const employeeId = await createEmployee({ terminated: true });
    const gone = await createUser({ username: "gone", employeeId });
    const t2 = await accessTokens.createAccessToken(gone, input);
    for (const t of [t1, t2]) {
      expect(
        await accessTokens.authenticateBearer(bearer(t.secret)),
      ).toBeNull();
      expect((await rejection(requireBearer(bearer(t.secret)))).code).toBe(
        "UNAUTHENTICATED",
      );
    }
  });

  it("mustChangePassword: FORBIDDEN until the password is changed", async () => {
    const ann = await createUser({ username: "ann", mustChangePassword: true });
    const { secret } = await accessTokens.createAccessToken(ann, input);
    expect(await rejection(requireBearer(bearer(secret)))).toMatchObject({
      name: "AuthError",
      code: "FORBIDDEN",
      message: "Change your password to continue.",
    });
    await prisma.user.update({
      where: { id: ann },
      data: { mustChangePassword: false },
    });
    expect((await requireBearer(bearer(secret))).session.user.userId).toBe(ann);
  });

  it("role comes from the user row on every request", async () => {
    const ann = await createUser({ username: "ann", role: "HR_ADMIN" });
    const { secret } = await accessTokens.createAccessToken(ann, input);
    await prisma.user.update({
      where: { id: ann },
      data: { role: "EMPLOYEE" },
    });
    expect((await requireBearer(bearer(secret))).session.user.role).toBe(
      "EMPLOYEE",
    );
  });

  it("updates lastUsedAt at most once per interval", async () => {
    const ann = await createUser({ username: "ann" });
    const { token, secret } = await accessTokens.createAccessToken(ann, input);
    const lastUsed = async () =>
      (
        await prisma.accessToken.findUniqueOrThrow({
          where: { id: token.id },
          select: { lastUsedAt: true },
        })
      ).lastUsedAt;

    await accessTokens.authenticateBearer(bearer(secret));
    await vi.waitFor(async () => expect(await lastUsed()).not.toBeNull());
    const first = await lastUsed();

    await accessTokens.authenticateBearer(bearer(secret));
    await new Promise((r) => setTimeout(r, 100));
    expect(await lastUsed()).toEqual(first);

    const stale = new Date(Date.now() - LAST_USED_INTERVAL_MS - 1000);
    await prisma.accessToken.update({
      where: { id: token.id },
      data: { lastUsedAt: stale },
    });
    await accessTokens.authenticateBearer(bearer(secret));
    await vi.waitFor(async () =>
      expect((await lastUsed())!.getTime()).toBeGreaterThan(stale.getTime()),
    );
  });
});

describe("account admin revokes tokens", () => {
  it("disableLogin and issueTemporaryPassword revoke every token, audited", async () => {
    const hr = await createUser({ username: "hr", role: "HR_ADMIN" });
    const ann = await createUser({ username: "ann" });
    const bob = await createUser({ username: "bob" });
    const a = await accessTokens.createAccessToken(ann, input);
    const b1 = await accessTokens.createAccessToken(bob, input);
    const b2 = await accessTokens.createAccessToken(bob, input);
    const actor = { userId: hr, employeeId: null, role: "HR_ADMIN" as const };

    await prisma.$transaction((tx) =>
      accountAdmin.issueTemporaryPassword(tx, actor, bob),
    );
    await prisma.$transaction((tx) =>
      accountAdmin.disableLogin(tx, actor, ann),
    );

    expect(await accessTokens.authenticateBearer(bearer(a.secret))).toBeNull();
    for (const t of [b1, b2]) {
      expect(
        await accessTokens.authenticateBearer(bearer(t.secret)),
      ).toBeNull();
    }
    const revokes = (await auditRows()).filter((r) => r.action === "REVOKE");
    expect(revokes.map((r) => r.targetId).sort()).toEqual(
      [a.token.id, b1.token.id, b2.token.id].sort(),
    );
    expect(revokes.every((r) => r.actorUserId === hr)).toBe(true);
  });
});
