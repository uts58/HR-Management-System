import "server-only";

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  ACCESS_TOKEN_ID_LENGTH,
  ACCESS_TOKEN_PREFIX,
  MCP_ACCESS_SCOPES,
  type AccessTokenId,
  type McpTokenGrant,
  type McpTokenScope,
} from "@/contracts/mcp";

// ---------------------------------------------------------------------------
// Token format: hrm_pat_<id>_<secret> (ADR-0010 §3)
// ---------------------------------------------------------------------------

const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const SECRET_BYTES = 32;
/** base64url of 32 bytes, unpadded. */
const SECRET_LENGTH = 43;
const TOKEN_RE = new RegExp(
  `^${ACCESS_TOKEN_PREFIX}([a-z2-7]{${ACCESS_TOKEN_ID_LENGTH}})_[A-Za-z0-9_-]{${SECRET_LENGTH}}$`,
);
/** Exactly `Bearer <token>`; nothing else is accepted (ADR-0010 §4). */
const BEARER_RE = /^Bearer (\S+)$/;

/** 8 lower-case base32 characters. 256 % 32 === 0, so `& 31` is unbiased. */
export function generateTokenId(): string {
  return Array.from(randomBytes(ACCESS_TOKEN_ID_LENGTH), (b) =>
    ID_ALPHABET.charAt(b & 31),
  ).join("");
}

export function formatAccessToken(id: string, secret: string): string {
  return `${ACCESS_TOKEN_PREFIX}${id}_${secret}`;
}

export function generateAccessToken(id = generateTokenId()): {
  id: string;
  token: string;
} {
  const secret = randomBytes(SECRET_BYTES).toString("base64url");
  return { id, token: formatAccessToken(id, secret) };
}

/** Hex SHA-256 of the full token string, the only form we store. */
export function hashAccessToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** The public id of a well-formed token, else null. */
export function parseAccessToken(token: string): { id: string } | null {
  const id = TOKEN_RE.exec(token)?.[1];
  return id ? { id } : null;
}

/** The token from `Authorization: Bearer hrm_pat_…`, else null. */
export function readBearerToken(headers: Headers): string | null {
  const value = headers.get("authorization");
  if (!value) return null;
  const token = BEARER_RE.exec(value)?.[1];
  if (!token?.startsWith(ACCESS_TOKEN_PREFIX)) return null;
  return token;
}

/** Constant-time comparison of two hex digests. */
export function hashesEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function displayPrefix(id: AccessTokenId): string {
  return `${ACCESS_TOKEN_PREFIX}${id}`;
}

// ---------------------------------------------------------------------------
// Scopes
// ---------------------------------------------------------------------------

export function grantToScopes(grant: McpTokenGrant): McpTokenScope[] {
  return grant.pii ? [grant.access, "pii"] : [grant.access];
}

/** Null for anything but the four stored forms (the DB CHECK allows no other). */
export function scopesToGrant(scopes: readonly string[]): McpTokenGrant | null {
  const [access, extra, ...rest] = scopes;
  if (rest.length > 0) return null;
  if (
    access === undefined ||
    !(MCP_ACCESS_SCOPES as readonly string[]).includes(access)
  ) {
    return null;
  }
  if (extra !== undefined && extra !== "pii") return null;
  return { access: access as McpTokenGrant["access"], pii: extra === "pii" };
}
