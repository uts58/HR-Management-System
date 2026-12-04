import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Actor, IsoDate } from "@/contracts/common";
import { auditService } from "@/server/audit/service";
import { createHrAdmin } from "@/server/employee/create-admin";
import {
  createEmployeeService,
  employeeService,
} from "@/server/employee/service";
import { leaveService } from "@/server/leave/service";
import {
  db,
  makeDepartment,
  makePerson,
  makePosition,
  recordingAccountAdmin,
  rejection,
  resetDatabase,
} from "./helpers";

beforeEach(resetDatabase);
afterAll(() => db.$disconnect());

const leave = {
  leaveType: "SICK" as const,
  startDate: "2026-11-20" as IsoDate,
  endDate: "2026-11-20" as IsoDate,
};

async function setup() {
  const hr = await makePerson("HR_ADMIN", { firstName: "Hr", lastName: "One" });
  const emp = await makePerson("EMPLOYEE", { firstName: "Emp", lastName: "A" });
  const dept = await makeDepartment("Engineering");
  const pos = await makePosition("Developer");
  const form = {
    firstName: "Ann",
    middleName: "",
    lastName: "Lee",
    departmentId: String(dept.id),
    positionId: String(pos.id),
    employmentType: "FULL_TIME",
    hireDate: "",
    employeeNumber: "",
    country: "Germany",
    homeTown: "Berlin",
    contactNo: "+49 30 1234567",
    email: "ann@example.com",
    gender: "",
    maritalStatus: "SINGLE",
    dateOfBirth: "1990-05-01",
  };
  return { hr, emp, form };
}

function entries() {
  return db.auditLog.findMany({ orderBy: { id: "asc" } });
}

describe("audit entries are written with each change", () => {
  it("createEmployee: one EMPLOYEE and one ACCOUNT CREATE by the actor", async () => {
    const { hr, form } = await setup();
    const { employee } = await employeeService.createEmployee(
      hr.actor,
      form as never,
    );
    const user = await db.user.findUniqueOrThrow({
      where: { employeeId: employee.id },
    });
    const rows = await entries();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      actorUserId: hr.user.id,
      action: "CREATE",
      targetType: "EMPLOYEE",
      targetId: String(employee.id),
    });
    expect(rows[0]!.changes).toMatchObject({
      firstName: { before: null, after: "Ann" },
      dateOfBirth: { before: null, after: "1990-05-01" },
      employmentStatus: { before: null, after: "ACTIVE" },
    });
    expect(rows[1]).toMatchObject({
      actorUserId: hr.user.id,
      action: "CREATE",
      targetType: "ACCOUNT",
      targetId: user.id,
    });
    expect(rows[1]!.changes).toMatchObject({
      role: { before: null, after: "EMPLOYEE" },
      username: { before: null, after: user.username },
    });
    expect(JSON.stringify(rows)).not.toMatch(/argon2/);
  });

  it("a failing later step rolls the audit entries back with the change", async () => {
    const { hr, form } = await setup();
    const failing = createEmployeeService(
      recordingAccountAdmin("createLoginAccount").api,
    );
    await rejection(failing.createEmployee(hr.actor, form as never));
    expect(await db.auditLog.count()).toBe(0);
  });

  it("updateEmployee: one UPDATE with only the changed fields; a rename adds one ACCOUNT UPDATE", async () => {
    const { hr, emp, form } = await setup();
    await employeeService.updateEmployee(hr.actor, emp.employee.id, {
      ...form,
      firstName: "Grace",
    } as never);
    const rows = await entries();
    expect(rows.map((r) => [r.action, r.targetType])).toEqual([
      ["UPDATE", "EMPLOYEE"],
      ["UPDATE", "ACCOUNT"],
    ]);
    expect(rows[0]!.changes).toMatchObject({
      firstName: { before: "Emp", after: "Grace" },
      lastName: { before: "A", after: "Lee" },
    });
    expect(rows[0]!.changes).not.toHaveProperty("employmentStatus");
    expect(rows[1]!.changes).toEqual({
      name: { before: emp.user.name, after: "Grace Lee" },
    });
  });

  it("an update that changes nothing writes nothing", async () => {
    const { hr, emp, form } = await setup();
    const same = { ...form, firstName: "Emp", lastName: "A" };
    await employeeService.updateEmployee(
      hr.actor,
      emp.employee.id,
      same as never,
    );
    await db.$executeRawUnsafe("TRUNCATE audit_logs");
    await employeeService.updateEmployee(
      hr.actor,
      emp.employee.id,
      same as never,
    );
    expect(await db.auditLog.count()).toBe(0);
  });

  it("terminateEmployee: EMPLOYEE and ACCOUNT TERMINATE plus one DECIDE per pending request", async () => {
    const { hr, emp } = await setup();
    const a = await leaveService.applyForLeave(emp.actor, leave);
    const b = await leaveService.applyForLeave(emp.actor, leave);
    await db.$executeRawUnsafe("TRUNCATE audit_logs");
    await employeeService.terminateEmployee(hr.actor, emp.employee.id);
    const rows = await entries();
    expect(
      rows.map((r) => [r.action, r.targetType, r.targetId, r.actorUserId]),
    ).toEqual([
      ["TERMINATE", "EMPLOYEE", String(emp.employee.id), hr.user.id],
      ["TERMINATE", "ACCOUNT", emp.user.id, hr.user.id],
      ["DECIDE", "LEAVE_REQUEST", String(a.id), hr.user.id],
      ["DECIDE", "LEAVE_REQUEST", String(b.id), hr.user.id],
    ]);
    expect(rows[0]!.changes).toMatchObject({
      employmentStatus: { before: "ACTIVE", after: "TERMINATED" },
      terminatedAt: { before: null, after: expect.stringMatching(/Z$/) },
    });
    expect(rows[2]!.changes).toMatchObject({
      status: { before: "PENDING", after: "REJECTED" },
    });
  });

  it("applyForLeave: one LEAVE_REQUEST CREATE by the employee, without the reason", async () => {
    const { emp } = await setup();
    const r = await leaveService.applyForLeave(emp.actor, {
      ...leave,
      reason: "REASON-private",
    });
    const rows = await entries();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorUserId: emp.user.id,
      action: "CREATE",
      source: "WEB",
      targetType: "LEAVE_REQUEST",
      targetId: String(r.id),
      tokenId: null,
      details: null,
    });
    expect(rows[0]!.changes).toEqual({
      employeeId: { before: null, after: emp.employee.id },
      leaveType: { before: null, after: "SICK" },
      startDate: { before: null, after: "2026-11-20" },
      endDate: { before: null, after: "2026-11-20" },
      status: { before: null, after: "PENDING" },
    });
    expect(JSON.stringify(rows)).not.toContain("REASON-private");
  });

  it("applyForLeave: a refused request writes no entry", async () => {
    const { emp } = await setup();
    await rejection(
      leaveService.applyForLeave(emp.actor, {
        ...leave,
        endDate: "2026-11-19" as IsoDate,
      }),
    );
    await rejection(
      leaveService.applyForLeave({ ...emp.actor, employeeId: null }, leave),
    );
    expect(await db.leaveRequest.count()).toBe(0);
    expect(await entries()).toEqual([]);
  });

  it("decideLeaveRequest: exactly one DECIDE; a refused second decision adds none", async () => {
    const { hr, emp } = await setup();
    const r = await leaveService.applyForLeave(emp.actor, leave);
    await db.$executeRawUnsafe("TRUNCATE audit_logs");
    await leaveService.decideLeaveRequest(hr.actor, r.id, "APPROVED");
    await rejection(
      leaveService.decideLeaveRequest(hr.actor, r.id, "REJECTED"),
    );
    const rows = await entries();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorUserId: hr.user.id,
      action: "DECIDE",
      targetType: "LEAVE_REQUEST",
      targetId: String(r.id),
    });
    expect(rows[0]!.source).toBe("WEB");
    expect(rows[0]!.changes).toMatchObject({
      status: { before: "PENDING", after: "APPROVED" },
      decidedById: { before: null, after: hr.user.id },
    });
  });

  it("an actor marked as MCP marks every entry of the change as MCP", async () => {
    const { hr, emp } = await setup();
    const r = await leaveService.applyForLeave(emp.actor, leave);
    await db.$executeRawUnsafe("TRUNCATE audit_logs");
    await employeeService.terminateEmployee(
      { ...hr.actor, source: "MCP" },
      emp.employee.id,
    );
    const rows = await entries();
    expect(rows.map((x) => x.source)).toEqual(["MCP", "MCP", "MCP"]);
    expect(rows[2]!.targetId).toBe(String(r.id));
  });

  it("resetEmployeePassword: one ACCOUNT UPDATE with the password redacted", async () => {
    const { hr, emp } = await setup();
    await employeeService.resetEmployeePassword(hr.actor, emp.employee.id);
    const rows = await entries();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "UPDATE",
      targetType: "ACCOUNT",
      targetId: emp.user.id,
    });
    expect(rows[0]!.changes).toEqual({
      mustChangePassword: { before: false, after: true },
      password: { before: "[redacted]", after: "[redacted, changed]" },
    });
  });

  it("createHrAdmin (CLI) records the system as the actor", async () => {
    await createHrAdmin({ username: "boot.admin", password: "Bootstrap#2026" });
    const rows = await entries();
    expect(rows.map((r) => [r.action, r.targetType, r.actorUserId])).toEqual([
      ["CREATE", "EMPLOYEE", null],
      ["CREATE", "ACCOUNT", null],
      ["UPDATE", "ACCOUNT", null],
    ]);
    expect(rows[1]!.changes).toMatchObject({
      role: { before: null, after: "HR_ADMIN" },
    });
  });
});

describe("audit entries are append-only", () => {
  it("the database refuses UPDATE and DELETE", async () => {
    const { hr, emp } = await setup();
    await employeeService.resetEmployeePassword(hr.actor, emp.employee.id);
    const row = (await entries())[0]!;
    await expect(
      db.auditLog.update({ where: { id: row.id }, data: { targetId: "x" } }),
    ).rejects.toThrow();
    await expect(
      db.auditLog.delete({ where: { id: row.id } }),
    ).rejects.toThrow();
    await expect(db.auditLog.deleteMany({})).rejects.toThrow();
    await expect(
      db.$executeRawUnsafe(`UPDATE audit_logs SET target_id = 'x'`),
    ).rejects.toThrow(/append-only/);
    expect(await entries()).toEqual([row]);
  });
});

describe("auditService", () => {
  async function seeded() {
    const s = await setup();
    const r = await leaveService.applyForLeave(s.emp.actor, leave);
    await leaveService.decideLeaveRequest(s.hr.actor, r.id, "APPROVED");
    await employeeService.resetEmployeePassword(s.hr.actor, s.emp.employee.id);
    await createHrAdmin({ username: "boot.admin", password: "Bootstrap#2026" });
    return { ...s, leaveId: r.id };
  }

  it("lists newest first with actor, target label and before/after values", async () => {
    const { hr, emp, leaveId } = await seeded();
    const list = await auditService.listAuditEntries(hr.actor);
    expect(list.map((e) => e.action)).toEqual([
      "UPDATE",
      "CREATE",
      "CREATE",
      "UPDATE",
      "DECIDE",
      "CREATE",
    ]);
    expect(list.at(-1)).toMatchObject({
      actor: { userId: emp.user.id },
      source: "WEB",
      target: { type: "LEAVE_REQUEST", id: String(leaveId), label: "Emp A" },
    });
    const decide = list.at(-2)!;
    expect(decide).toMatchObject({
      actor: { userId: hr.user.id, username: hr.user.username },
      target: { type: "LEAVE_REQUEST", id: String(leaveId), label: "Emp A" },
    });
    expect(decide.createdAt).toMatch(/Z$/);
    expect(decide.changes).toContainEqual({
      field: "status",
      before: "PENDING",
      after: "APPROVED",
    });
    expect(list[3]!.target).toMatchObject({
      type: "ACCOUNT",
      id: emp.user.id,
      label: emp.user.username,
    });
    expect(list[0]!.actor).toBeNull();
  });

  it("filters by actor, system, action, target and date range", async () => {
    const { hr, emp } = await seeded();
    const list = (f: object) =>
      auditService
        .listAuditEntries(hr.actor, f)
        .then((l) => l.map((e) => `${e.action}:${e.target.type}`));

    expect(await list({ actor: hr.user.id })).toEqual([
      "UPDATE:ACCOUNT",
      "DECIDE:LEAVE_REQUEST",
    ]);
    expect(await list({ actor: "system" })).toHaveLength(3);
    expect(await list({ action: "DECIDE" })).toEqual(["DECIDE:LEAVE_REQUEST"]);
    expect(await list({ actor: emp.user.id })).toEqual([
      "CREATE:LEAVE_REQUEST",
    ]);
    expect(
      await list({ action: "CREATE", targetType: "LEAVE_REQUEST" }),
    ).toEqual(["CREATE:LEAVE_REQUEST"]);
    expect(
      await list({ targetType: "ACCOUNT", targetId: emp.user.id }),
    ).toEqual(["UPDATE:ACCOUNT"]);
    const today = new Date().toISOString().slice(0, 10);
    expect(await list({ from: today, to: today })).toHaveLength(6);
    expect(await list({ to: "2000-01-01" })).toEqual([]);
    expect(
      (await rejection(list({ from: "2026-02-02", to: "2026-02-01" }))).name,
    ).toBe("ZodError");
  });

  it("actor options list users who made changes", async () => {
    const { hr, emp } = await seeded();
    // makeUser gives each user a random display name, so compare as a set.
    expect(
      (await auditService.listAuditActorOptions(hr.actor))
        .map((a) => a.userId)
        .sort(),
    ).toEqual([emp.user.id, hr.user.id].sort());
  });

  it("is HR-only: employees get FORBIDDEN", async () => {
    const { emp } = await setup();
    const calls: ((a: Actor) => Promise<unknown>)[] = [
      (a) => auditService.listAuditEntries(a),
      (a) => auditService.listAuditActorOptions(a),
    ];
    for (const call of calls) {
      expect((await rejection(call(emp.actor))).code).toBe("FORBIDDEN");
    }
  });
});
