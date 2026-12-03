import { describe, expect, it } from "vitest";
import {
  getEmployeeToolSchema,
  listEmployeesToolSchema,
  listMyLeaveToolSchema,
  listNoticesToolSchema,
} from "./mcp";

describe("MCP tool input schemas", () => {
  it("no-input tools accept {} and reject any argument", () => {
    expect(listMyLeaveToolSchema.parse({})).toEqual({});
    expect(listMyLeaveToolSchema.safeParse({ employeeId: 3 }).success).toBe(
      false,
    );
  });

  it("list_notices: limit 1-50, default 5", () => {
    expect(listNoticesToolSchema.parse({})).toEqual({ limit: 5 });
    expect(listNoticesToolSchema.parse({ limit: 50 })).toEqual({ limit: 50 });
    for (const limit of [0, 51, 2.5, "10"]) {
      expect(listNoticesToolSchema.safeParse({ limit }).success).toBe(false);
    }
  });

  it("list_employees: optional status filter, rejects unknown values", () => {
    expect(listEmployeesToolSchema.parse({})).toEqual({});
    expect(listEmployeesToolSchema.parse({ status: "ALL" })).toEqual({
      status: "ALL",
    });
    expect(listEmployeesToolSchema.safeParse({ status: "x" }).success).toBe(
      false,
    );
  });

  it("get_employee: positive integer id", () => {
    expect(getEmployeeToolSchema.parse({ id: 4 })).toEqual({ id: 4 });
    expect(getEmployeeToolSchema.safeParse({}).success).toBe(false);
    expect(getEmployeeToolSchema.safeParse({ id: -1 }).success).toBe(false);
  });
});
