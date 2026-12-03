import { describe, expect, it } from "vitest";
import {
  accessTokenIdInputSchema,
  createAccessTokenSchema,
  setMcpEnabledSchema,
} from "./access-tokens";

describe("createAccessTokenSchema", () => {
  it("defaults to 90 days and parses form values", () => {
    expect(
      createAccessTokenSchema.parse({
        name: "  Work laptop ",
        access: "read",
      }),
    ).toEqual({
      name: "Work laptop",
      access: "read",
      pii: false,
      expiresInDays: 90,
    });
    expect(
      createAccessTokenSchema.parse({
        name: "x",
        access: "read_write",
        pii: "on",
        piiAcknowledged: "on",
        expiresInDays: "7",
      }),
    ).toEqual({ name: "x", access: "read_write", pii: true, expiresInDays: 7 });
  });

  it("allows only 7, 30 or 90 days", () => {
    for (const days of [30, "30", 90]) {
      expect(
        createAccessTokenSchema.safeParse({
          name: "x",
          access: "read",
          expiresInDays: days,
        }).success,
      ).toBe(true);
    }
    for (const days of [0, 1, 60, 91, 365, -7, "never", "7.5"]) {
      expect(
        createAccessTokenSchema.safeParse({
          name: "x",
          access: "read",
          expiresInDays: days,
        }).success,
      ).toBe(false);
    }
  });

  it("requires the acknowledgement when pii is ticked", () => {
    const r = createAccessTokenSchema.safeParse({
      name: "x",
      access: "read",
      pii: true,
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(["piiAcknowledged"]);
  });

  it("rejects bad names and scopes", () => {
    for (const input of [
      { name: "", access: "read" },
      { name: "   ", access: "read" },
      { name: "a".repeat(101), access: "read" },
      { name: "a\u0000b", access: "read" },
      { name: "x", access: "admin" },
      { name: "x", access: "pii" },
      { name: "x" },
    ]) {
      expect(createAccessTokenSchema.safeParse(input).success).toBe(false);
    }
    expect(
      createAccessTokenSchema.safeParse({
        name: "a".repeat(100),
        access: "read",
      }).success,
    ).toBe(true);
  });
});

describe("accessTokenIdInputSchema", () => {
  it("accepts only the 8-character public id", () => {
    expect(accessTokenIdInputSchema.parse({ id: "k3x7q2mf" })).toEqual({
      id: "k3x7q2mf",
    });
    for (const id of ["", "K3X9Q2MF", "k3x9q2m", "hrm_pat_k3x7q2mf", 1]) {
      expect(accessTokenIdInputSchema.safeParse({ id }).success).toBe(false);
    }
  });
});

describe("setMcpEnabledSchema", () => {
  it("parses booleans and form strings only", () => {
    expect(setMcpEnabledSchema.parse({ enabled: "true" })).toEqual({
      enabled: true,
    });
    expect(setMcpEnabledSchema.parse({ enabled: false })).toEqual({
      enabled: false,
    });
    expect(setMcpEnabledSchema.safeParse({ enabled: "yes" }).success).toBe(
      false,
    );
    expect(setMcpEnabledSchema.safeParse({}).success).toBe(false);
  });
});
