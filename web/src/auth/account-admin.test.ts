import { describe, expect, it, vi } from "vitest";
import {
  accountAdmin,
  DISPLAY_NAME_MAX_LENGTH,
  normaliseDisplayName,
} from "./account-admin";

describe("normaliseDisplayName", () => {
  it("trims and collapses whitespace", () => {
    expect(normaliseDisplayName("  Jane \t  Doe\n")).toBe("Jane Doe");
  });

  it.each([
    { input: "", why: "required" },
    { input: "   ", why: "required" },
    { input: null, why: "required" },
    { input: "x".repeat(DISPLAY_NAME_MAX_LENGTH + 1), why: "too long" },
    { input: "Jane\u0000Doe", why: "invalid" },
  ])("rejects a $why name with VALIDATION on `name`", ({ input }) => {
    try {
      normaliseDisplayName(input);
      expect.unreachable();
    } catch (err) {
      expect(err).toMatchObject({
        name: "ServiceError",
        code: "VALIDATION",
        fieldErrors: { name: expect.any(Array) },
      });
    }
  });
});

describe("accountAdmin.updateDisplayName", () => {
  const actor = { userId: "admin-1", employeeId: 1, role: "HR_ADMIN" as const };

  function fakeTx(count: number, oldName: string | null = "Jane Doe") {
    const findUnique = vi.fn(async () =>
      oldName === null ? null : { name: oldName },
    );
    const updateMany = vi.fn(async () => ({ count }));
    const create = vi.fn(async () => ({ id: 1 }));
    return {
      tx: { user: { findUnique, updateMany }, auditLog: { create } },
      updateMany,
      create,
    };
  }

  it("writes the trimmed name and one audit entry through the given tx", async () => {
    const { tx, updateMany, create } = fakeTx(1);
    await accountAdmin.updateDisplayName(tx, actor, "user-1", "  Jane  Smith ");
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { name: "Jane Smith" },
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({
      data: {
        actorUserId: "admin-1",
        action: "UPDATE",
        source: "WEB",
        targetType: "ACCOUNT",
        targetId: "user-1",
        changes: { name: { before: "Jane Doe", after: "Jane Smith" } },
        tokenId: null,
      },
      select: { id: true },
    });
  });

  it("an unchanged name writes no audit entry", async () => {
    const { tx, create } = fakeTx(1, "Jane Smith");
    await accountAdmin.updateDisplayName(tx, actor, "user-1", "Jane Smith");
    expect(create).not.toHaveBeenCalled();
  });

  it("NOT_FOUND when the user doesn't exist", async () => {
    const { tx, create } = fakeTx(0, null);
    await expect(
      accountAdmin.updateDisplayName(tx, actor, "nope", "Jane"),
    ).rejects.toMatchObject({ name: "ServiceError", code: "NOT_FOUND" });
    expect(create).not.toHaveBeenCalled();
  });

  it("validates before touching the database", async () => {
    const { tx, updateMany, create } = fakeTx(1);
    await expect(
      accountAdmin.updateDisplayName(tx, actor, "user-1", "   "),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    expect(updateMany).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});
