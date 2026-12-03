import "server-only";

import {
  ACCESS_TOKEN_EXPIRY_DAYS,
  ACCESS_TOKEN_NAME_MAX,
  INACTIVE_ACCESS_TOKEN_LIST_DAYS,
  MAX_ACTIVE_ACCESS_TOKENS,
  MCP_ACCESS_SCOPES,
  type AccessTokenApi,
  type AccessTokenId,
  type AccessTokenSummary,
  type Actor,
  type AdminAccessTokenSummary,
  type CreateAccessTokenInput,
  type CreatedAccessToken,
  type TokenSession,
  type UserId,
} from "@/contracts";
import type { Prisma } from "@/generated/prisma/client";
import { toIsoInstant } from "@/lib/dates";
import { recordAudit } from "@/server/audit/record";
import { employeeRefSelect, toEmployeeRef } from "@/server/shared";
import { prisma, type TxClient } from "./db";
import { AuthError, AuthServiceError } from "./errors";
import {
  displayPrefix,
  generateAccessToken,
  generateTokenId,
  grantToScopes,
  hashAccessToken,
  hashesEqual,
  parseAccessToken,
  readBearerToken,
  scopesToGrant,
} from "./access-token-format";
import {
  isLockedOut,
  sessionUserSelect,
  toSessionUser,
  type SessionUserRow,
} from "./session-user";

const DAY_MS = 24 * 60 * 60 * 1000;
/** lastUsedAt is written at most this often per token. */
export const LAST_USED_INTERVAL_MS = 5 * 60 * 1000;

export const MAX_TOKENS_MESSAGE = `You already have ${MAX_ACTIVE_ACCESS_TOKENS} active tokens. Revoke one first.`;
const NOT_FOUND_MESSAGE = "Access token not found.";

// ---------------------------------------------------------------------------
// Input checks (the action schema runs first; this is the server-side backstop)
// ---------------------------------------------------------------------------

function validationError(field: string, message: string): AuthServiceError {
  return new AuthServiceError("VALIDATION", message, { [field]: [message] });
}

function checkInput(input: CreateAccessTokenInput): CreateAccessTokenInput {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) throw validationError("name", "Token name is required");
  if (name.length > ACCESS_TOKEN_NAME_MAX) {
    throw validationError(
      "name",
      `Token name must be at most ${ACCESS_TOKEN_NAME_MAX} characters`,
    );
  }
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    throw validationError("name", "Token name contains invalid characters");
  }
  if (!(MCP_ACCESS_SCOPES as readonly unknown[]).includes(input.access)) {
    throw validationError("access", "Select an access level");
  }
  if (typeof input.pii !== "boolean") {
    throw validationError("pii", "Invalid value");
  }
  if (
    !(ACCESS_TOKEN_EXPIRY_DAYS as readonly unknown[]).includes(
      input.expiresInDays,
    )
  ) {
    throw validationError(
      "expiresInDays",
      `Choose ${ACCESS_TOKEN_EXPIRY_DAYS.join(", ")} days`,
    );
  }
  return { ...input, name };
}

// ---------------------------------------------------------------------------
// Read models
// ---------------------------------------------------------------------------

const summarySelect = {
  id: true,
  name: true,
  scopes: true,
  createdAt: true,
  expiresAt: true,
  lastUsedAt: true,
  revokedAt: true,
} as const satisfies Prisma.AccessTokenSelect;

type SummaryRow = Prisma.AccessTokenGetPayload<{
  select: typeof summarySelect;
}>;

function toSummary(row: SummaryRow): AccessTokenSummary {
  return {
    id: row.id,
    name: row.name,
    displayPrefix: displayPrefix(row.id),
    // Rows always satisfy the scopes CHECK; fall back to the narrowest grant.
    grant: scopesToGrant(row.scopes) ?? { access: "read", pii: false },
    createdAt: toIsoInstant(row.createdAt),
    expiresAt: toIsoInstant(row.expiresAt),
    lastUsedAt: row.lastUsedAt ? toIsoInstant(row.lastUsedAt) : null,
    revokedAt: row.revokedAt ? toIsoInstant(row.revokedAt) : null,
  };
}

/** Active tokens plus ones revoked or expired within the inactive window. */
function listedWhere(now: Date): Prisma.AccessTokenWhereInput {
  const cutoff = new Date(
    now.getTime() - INACTIVE_ACCESS_TOKEN_LIST_DAYS * DAY_MS,
  );
  return {
    OR: [
      { revokedAt: null, expiresAt: { gte: cutoff } },
      { revokedAt: { gte: cutoff } },
    ],
  };
}

function activeWhere(now: Date): Prisma.AccessTokenWhereInput {
  return { revokedAt: null, expiresAt: { gt: now } };
}

const newestFirst = [
  { createdAt: "desc" },
  { id: "desc" },
] as const satisfies Prisma.AccessTokenOrderByWithRelationInput[];

// ---------------------------------------------------------------------------
// Audit helpers
// ---------------------------------------------------------------------------

type AuditActor = Pick<Actor, "userId" | "source" | "tokenId"> | null;

function auditRevoke(
  tx: TxClient,
  actor: AuditActor,
  id: AccessTokenId,
  revokedAt: Date,
): Promise<boolean> {
  return recordAudit(tx, {
    actor,
    action: "REVOKE",
    target: { type: "ACCESS_TOKEN", id },
    before: { revokedAt: null },
    after: { revokedAt },
  });
}

function asTx(tx: unknown): TxClient {
  return tx as TxClient;
}

// ---------------------------------------------------------------------------
// AccessTokenApi
// ---------------------------------------------------------------------------

async function createAccessToken(
  userId: UserId,
  rawInput: CreateAccessTokenInput,
): Promise<CreatedAccessToken> {
  const input = checkInput(rawInput);
  const scopes = grantToScopes({ access: input.access, pii: input.pii });

  return prisma.$transaction(async (tx) => {
    // Serialises this user's creates so two concurrent requests can't both
    // pass the cap.
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
    if (locked.length === 0) {
      throw new AuthServiceError("NOT_FOUND", "Login account not found.");
    }
    const now = new Date();
    const active = await tx.accessToken.count({
      where: { userId, ...activeWhere(now) },
    });
    if (active >= MAX_ACTIVE_ACCESS_TOKENS) {
      throw new AuthServiceError("CONFLICT", MAX_TOKENS_MESSAGE);
    }

    // 2^40 ids: a collision is vanishingly rare, but never reuse one.
    let id = generateTokenId();
    while (
      await tx.accessToken.findUnique({ where: { id }, select: { id: true } })
    ) {
      id = generateTokenId();
    }
    const { token } = generateAccessToken(id);
    const expiresAt = new Date(now.getTime() + input.expiresInDays * DAY_MS);

    const row = await tx.accessToken.create({
      data: {
        id,
        userId,
        name: input.name,
        tokenHash: hashAccessToken(token),
        scopes,
        createdAt: now,
        expiresAt,
      },
      select: summarySelect,
    });
    // Nobody creates tokens for someone else, so the owner is the actor.
    await recordAudit(tx, {
      actor: { userId },
      action: "CREATE",
      target: { type: "ACCESS_TOKEN", id },
      before: null,
      after: {
        userId,
        name: input.name,
        scopes: scopes.join(" "),
        expiresAt,
      },
    });
    return { token: toSummary(row), secret: token };
  });
}

async function listAccessTokens(userId: UserId): Promise<AccessTokenSummary[]> {
  const rows = await prisma.accessToken.findMany({
    where: { userId, ...listedWhere(new Date()) },
    select: summarySelect,
    orderBy: newestFirst,
  });
  return rows.map(toSummary);
}

/** Sets revokedAt if unset. Returns the owner and whether it was already revoked. */
async function revokeRow(
  tx: TxClient,
  actor: AuditActor | "caller-audits",
  id: AccessTokenId,
  ownerId?: UserId,
): Promise<{ userId: UserId; alreadyRevoked: boolean }> {
  const row = await tx.accessToken.findUnique({
    where: { id },
    select: { userId: true },
  });
  if (!row || (ownerId !== undefined && row.userId !== ownerId)) {
    throw new AuthServiceError("NOT_FOUND", NOT_FOUND_MESSAGE);
  }
  const revokedAt = new Date();
  const { count } = await tx.accessToken.updateMany({
    where: { id, revokedAt: null },
    data: { revokedAt },
  });
  if (count === 1 && actor !== "caller-audits") {
    await auditRevoke(tx, actor, id, revokedAt);
  }
  return { userId: row.userId, alreadyRevoked: count === 0 };
}

async function revokeAccessToken(
  userId: UserId,
  id: AccessTokenId,
): Promise<void> {
  await prisma.$transaction((tx) => revokeRow(tx, { userId }, id, userId));
}

async function listAllAccessTokens(): Promise<AdminAccessTokenSummary[]> {
  const rows = await prisma.accessToken.findMany({
    where: listedWhere(new Date()),
    select: {
      ...summarySelect,
      user: {
        select: {
          id: true,
          username: true,
          name: true,
          employee: { select: employeeRefSelect },
        },
      },
    },
    orderBy: newestFirst,
  });
  return rows.map(({ user, ...row }) => {
    const employee = user.employee ? toEmployeeRef(user.employee) : null;
    return {
      ...toSummary(row),
      owner: {
        userId: user.id,
        username: user.username,
        displayName: employee?.name || user.name || user.username,
        employee,
      },
    };
  });
}

/**
 * Any user's token, inside the caller's transaction. The caller (HR admin
 * service) writes the audit entry with its own actor.
 */
async function revokeAccessTokenById<Tx>(
  tx: Tx,
  id: AccessTokenId,
): Promise<{ userId: UserId; alreadyRevoked: boolean }> {
  return revokeRow(asTx(tx), "caller-audits", id);
}

/**
 * Revokes every unrevoked token of `userId` inside the caller's transaction
 * and writes one REVOKE entry per token for `actor` (null = the system).
 */
async function revokeAllAccessTokens<Tx>(
  txArg: Tx,
  userId: UserId,
  actor: AuditActor = null,
): Promise<number> {
  const tx = asTx(txArg);
  const open = await tx.accessToken.findMany({
    where: { userId, revokedAt: null },
    select: { id: true },
  });
  if (open.length === 0) return 0;
  const revokedAt = new Date();
  const ids = open.map((t) => t.id);
  const { count } = await tx.accessToken.updateMany({
    where: { id: { in: ids }, revokedAt: null },
    data: { revokedAt },
  });
  for (const id of ids) await auditRevoke(tx, actor, id, revokedAt);
  return count;
}

function logError(msg: string, err: unknown): void {
  console.error(
    JSON.stringify({
      level: "error",
      msg,
      error: err instanceof Error ? err.message : String(err),
    }),
  );
}

/**
 * Writes lastUsedAt at most once per LAST_USED_INTERVAL_MS. The guard is in
 * the WHERE clause, so concurrent requests write once.
 */
export function touchLastUsed(
  id: AccessTokenId,
  lastUsedAt: Date | null,
  now: Date,
): Promise<void> | null {
  if (
    lastUsedAt &&
    now.getTime() - lastUsedAt.getTime() < LAST_USED_INTERVAL_MS
  ) {
    return null;
  }
  const threshold = new Date(now.getTime() - LAST_USED_INTERVAL_MS);
  return prisma.accessToken
    .updateMany({
      where: {
        id,
        OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: threshold } }],
      },
      data: { lastUsedAt: now },
    })
    .then(
      () => undefined,
      (err: unknown) => logError("auth: lastUsedAt update failed", err),
    );
}

async function authenticateBearer(
  headers: Headers,
): Promise<TokenSession | null> {
  const token = readBearerToken(headers);
  if (!token) return null;
  const parsed = parseAccessToken(token);
  if (!parsed) return null;

  const hash = hashAccessToken(token);
  const row = await prisma.accessToken.findUnique({
    where: { tokenHash: hash },
    select: {
      id: true,
      tokenHash: true,
      scopes: true,
      expiresAt: true,
      lastUsedAt: true,
      revokedAt: true,
      user: { select: sessionUserSelect },
    },
  });
  if (!row) return null;
  // Defence in depth on top of the indexed equality lookup: compare the
  // stored hash in constant time and bind the public id to the row.
  if (!hashesEqual(row.tokenHash, hash) || row.id !== parsed.id) return null;

  const now = new Date();
  if (row.revokedAt !== null || row.expiresAt.getTime() <= now.getTime()) {
    return null;
  }
  const user: SessionUserRow = row.user;
  if (isLockedOut(user)) return null;
  const grant = scopesToGrant(row.scopes);
  if (!grant) return null;

  // Not awaited: bookkeeping stays off the request's critical path.
  void touchLastUsed(row.id, row.lastUsedAt, now);

  return {
    session: {
      user: toSessionUser(user),
      expires: row.expiresAt.toISOString(),
    },
    tokenId: row.id,
    grant,
  };
}

export const PASSWORD_CHANGE_REQUIRED_MESSAGE =
  "Change your password to continue.";

async function requireBearer(headers: Headers): Promise<TokenSession> {
  const resolved = await authenticateBearer(headers);
  if (!resolved) throw new AuthError("UNAUTHENTICATED");
  if (resolved.session.user.mustChangePassword) {
    throw new AuthError("FORBIDDEN", PASSWORD_CHANGE_REQUIRED_MESSAGE);
  }
  return resolved;
}

export const accessTokens = {
  createAccessToken,
  listAccessTokens,
  revokeAccessToken,
  listAllAccessTokens,
  revokeAccessTokenById,
  revokeAllAccessTokens,
  authenticateBearer,
  requireBearer,
} satisfies AccessTokenApi;

export { authenticateBearer, requireBearer };
