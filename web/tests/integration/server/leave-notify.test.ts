import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { MockInstance } from "vitest";
import type { IsoDate } from "@/contracts/common";
import type { ApplyForLeaveInput } from "@/contracts/leave";
import { leaveService } from "@/server/leave/service";
import { flushNotifications } from "@/server/notify/leave";
import { setMailerForTesting, type MailMessage } from "@/server/notify/mailer";
import {
  db,
  makeEmployee,
  makePerson,
  makeUser,
  resetDatabase,
} from "./helpers";

// ADR-0011: leave emails go out after commit, to the right people, and a
// broken mail server never changes the leave action's outcome.

const request: ApplyForLeaveInput = {
  leaveType: "ANNUAL",
  startDate: "2026-12-21" as IsoDate,
  endDate: "2026-12-23" as IsoDate,
  reason: "Family matter, please keep private",
};

let sent: MailMessage[];
let errors: MockInstance<typeof console.error>;

beforeEach(async () => {
  await resetDatabase();
  sent = [];
  setMailerForTesting({ send: async (m) => void sent.push(m) });
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  setMailerForTesting(undefined);
  errors.mockRestore();
});
afterAll(() => db.$disconnect());

const realEmail = (userId: string, email: string) =>
  db.user.update({
    where: { id: userId },
    data: { email, emailIsPlaceholder: false },
  });

async function setup() {
  const hr = await makePerson("HR_ADMIN", { firstName: "Hana", lastName: "R" });
  await realEmail(hr.user.id, "hana@example.com");
  // Placeholder address (the helper's default): never emailed.
  await makePerson("HR_ADMIN");
  // Disabled HR login and terminated HR employee: never emailed.
  const disabled = await makePerson("HR_ADMIN");
  await db.user.update({
    where: { id: disabled.user.id },
    data: {
      email: "disabled@example.com",
      emailIsPlaceholder: false,
      disabledAt: new Date(),
    },
  });
  const gone = await makeEmployee({
    employmentStatus: "TERMINATED",
    terminatedAt: new Date(),
  });
  const goneUser = await makeUser(gone.id, "HR_ADMIN");
  await realEmail(goneUser.id, "gone@example.com");
  // An HR login without an employee record is still an admin.
  const ops = await makeUser(null, "HR_ADMIN");
  await realEmail(ops.id, "ops@example.com");

  const emp = await makePerson("EMPLOYEE", { firstName: "Ada", lastName: "L" });
  await realEmail(emp.user.id, "ada@example.com");
  return { hr: hr.actor, emp: emp.actor };
}

describe("leave email notifications", () => {
  it("a new request emails the active HR admins with real addresses", async () => {
    const { emp } = await setup();
    const r = await leaveService.applyForLeave(emp, request);
    await flushNotifications();
    expect(sent.map((m) => m.to).sort()).toEqual([
      "hana@example.com",
      "ops@example.com",
    ]);
    for (const m of sent) {
      expect(m.subject).toBe(
        "Leave request from Ada L: Annual Leave, 21 Dec 2026 to 23 Dec 2026",
      );
      expect(m.text).toContain("/leave/requests");
      expect(m.subject + m.text).not.toContain(request.reason ?? "-");
    }
    expect(r.status).toBe("PENDING");
  });

  it("a decision emails the employee, not the HR admins", async () => {
    const { hr, emp } = await setup();
    const r = await leaveService.applyForLeave(emp, request);
    await flushNotifications();
    sent = [];
    await leaveService.decideLeaveRequest(hr, r.id, "APPROVED");
    await flushNotifications();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "ada@example.com" });
    expect(sent[0]?.subject).toContain("approved");
    expect(sent[0]?.text).toContain("/leave/history");
    expect(sent[0]?.text).not.toContain("Family matter");
  });

  it("a placeholder employee address gets no decision email", async () => {
    const { hr } = await setup();
    const p = await makePerson("EMPLOYEE");
    const r = await leaveService.applyForLeave(p.actor, request);
    await flushNotifications();
    sent = [];
    await leaveService.decideLeaveRequest(hr, r.id, "REJECTED");
    await flushNotifications();
    expect(sent).toHaveLength(0);
  });

  it("a conflicting second decision sends nothing", async () => {
    const { hr, emp } = await setup();
    const r = await leaveService.applyForLeave(emp, request);
    await leaveService.decideLeaveRequest(hr, r.id, "APPROVED");
    await flushNotifications();
    sent = [];
    await expect(
      leaveService.decideLeaveRequest(hr, r.id, "REJECTED"),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await flushNotifications();
    expect(sent).toHaveLength(0);
  });

  it("with the mail server down, apply and decide still succeed and the failure is logged", async () => {
    const { hr, emp } = await setup();
    setMailerForTesting({
      send: async () => {
        throw Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:587"), {
          code: "ESOCKET",
        });
      },
    });
    const r = await leaveService.applyForLeave(emp, request);
    const decided = await leaveService.decideLeaveRequest(hr, r.id, "APPROVED");
    await flushNotifications();

    expect(decided.status).toBe("APPROVED");
    const row = await db.leaveRequest.findUniqueOrThrow({
      where: { id: r.id },
    });
    expect(row.status).toBe("APPROVED");
    expect(await db.auditLog.count()).toBe(2);
    const logged = errors.mock.calls.map((c) => JSON.parse(String(c[0])));
    expect(logged.map((l) => l.event).sort()).toEqual([
      "leave.decided",
      "leave.submitted",
    ]);
    expect(JSON.stringify(logged)).not.toContain("@example.com");
  });

  it("with SMTP unset, nothing is sent and nothing is logged", async () => {
    const { hr, emp } = await setup();
    setMailerForTesting(undefined);
    const r = await leaveService.applyForLeave(emp, request);
    await leaveService.decideLeaveRequest(hr, r.id, "APPROVED");
    await flushNotifications();
    expect(sent).toHaveLength(0);
    expect(errors).not.toHaveBeenCalled();
  });
});
