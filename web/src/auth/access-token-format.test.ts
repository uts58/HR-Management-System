import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  displayPrefix,
  formatAccessToken,
  generateAccessToken,
  generateTokenId,
  grantToScopes,
  hashAccessToken,
  hashesEqual,
  parseAccessToken,
  readBearerToken,
  scopesToGrant,
} from "./access-token-format";

const TOKEN_SHAPE = /^hrm_pat_[a-z2-7]{8}_[A-Za-z0-9_-]{43}$/;

describe("token format", () => {
  it("generates hrm_pat_<8 base32>_<43 base64url> tokens", () => {
    for (let i = 0; i < 200; i += 1) {
      const { id, token } = generateAccessToken();
      expect(token).toMatch(TOKEN_SHAPE);
      expect(token.startsWith(`hrm_pat_${id}_`)).toBe(true);
      expect(parseAccessToken(token)).toEqual({ id });
    }
  });

  it("ids are lower-case base32 and tokens do not repeat", () => {
    const ids = new Set<string>();
    const tokens = new Set<string>();
    for (let i = 0; i < 500; i += 1) {
      const id = generateTokenId();
      expect(id).toMatch(/^[a-z2-7]{8}$/);
      ids.add(id);
      tokens.add(generateAccessToken().token);
    }
    expect(ids.size).toBeGreaterThan(495);
    expect(tokens.size).toBe(500);
  });

  it("the secret carries 32 random bytes", () => {
    const { token } = generateAccessToken("abcdefgh");
    const secret = token.slice("hrm_pat_abcdefgh_".length);
    expect(Buffer.from(secret, "base64url")).toHaveLength(32);
  });

  it("rejects malformed tokens", () => {
    const good = formatAccessToken("abcdefgh", "A".repeat(43));
    expect(parseAccessToken(good)).toEqual({ id: "abcdefgh" });
    for (const bad of [
      "",
      "hrm_pat_",
      good.slice(0, -1),
      `${good}A`,
      good.replace("hrm_pat_", "hrm_pak_"),
      formatAccessToken("ABCDEFGH", "A".repeat(43)),
      formatAccessToken("abcdefg1", "A".repeat(43)),
      formatAccessToken("abcdefgh", `${"A".repeat(42)}=`),
      ` ${good}`,
    ]) {
      expect(parseAccessToken(bad)).toBeNull();
    }
  });

  it("stores SHA-256 hex of the full token", () => {
    const { token } = generateAccessToken();
    const hash = hashAccessToken(token);
    expect(hash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(token.slice(17));
  });

  it("compares hashes in constant time and rejects length mismatches", () => {
    const h = hashAccessToken("x");
    expect(hashesEqual(h, h)).toBe(true);
    expect(hashesEqual(h, hashAccessToken("y"))).toBe(false);
    expect(hashesEqual(h, h.slice(0, 62))).toBe(false);
  });

  it("displays only the public prefix", () => {
    expect(displayPrefix("k3x7q2mf")).toBe("hrm_pat_k3x7q2mf");
  });
});

describe("readBearerToken", () => {
  const token = formatAccessToken("abcdefgh", "A".repeat(43));
  const h = (value?: string) =>
    new Headers(value === undefined ? {} : { authorization: value });

  it("accepts exactly `Bearer hrm_pat_…`", () => {
    expect(readBearerToken(h(`Bearer ${token}`))).toBe(token);
  });

  it("ignores everything else", () => {
    for (const v of [
      undefined,
      "",
      token,
      `bearer ${token}`,
      `Basic ${token}`,
      `Bearer  ${token}`,
      `Bearer ${token} extra`,
      "Bearer sk-not-ours",
    ]) {
      expect(readBearerToken(h(v))).toBeNull();
    }
  });

  it("never reads cookies or query strings", () => {
    const headers = new Headers({ cookie: `token=${token}` });
    expect(readBearerToken(headers)).toBeNull();
  });
});

describe("scopes", () => {
  it("round-trips every grant", () => {
    for (const access of ["read", "read_write"] as const) {
      for (const pii of [false, true]) {
        const scopes = grantToScopes({ access, pii });
        expect(scopesToGrant(scopes)).toEqual({ access, pii });
      }
    }
    expect(grantToScopes({ access: "read_write", pii: true })).toEqual([
      "read_write",
      "pii",
    ]);
  });

  it("rejects anything but the four stored forms", () => {
    for (const bad of [
      [],
      ["pii"],
      ["pii", "read"],
      ["admin"],
      ["read", "read_write"],
      ["read", "pii", "pii"],
    ]) {
      expect(scopesToGrant(bad)).toBeNull();
    }
  });
});
