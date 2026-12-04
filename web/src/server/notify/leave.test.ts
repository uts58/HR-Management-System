import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import type { Actor, IsoDate } from "@/contracts/common";
import type { LeaveRequest } from "@/contracts/leave";
import type { RecipientRow } from "./leave";
import type { MailMessage, Mailer } from "./mailer";

const m = vi.hoisted(() => ({
  db: { user: { findMany: vi.fn(), findUnique: vi.fn() } },
}));
vi.mock("../db", () => ({ db: m.db }));

const { setMailerForTesting } = await import("./mailer");
const {
  flushNotifications,
  isDeliverable,
  notifyLeaveDecided,
  notifyLeaveSubmitted,
} = await import("./leave");

const empActor: Actor = { userId: "u-emp", employeeId: 2, role: "EMPLOYEE" };
const hrActor: Actor = { userId: "u-hr1", employeeId: 1, role: "HR_ADMIN" };

const request = (status: LeaveRequest["status"] = "PENDING"): LeaveRequest =>
  ({
    id: 7,
    employee: { id: 2, name: "Ann Lee", status: "ACTIVE" },
    leaveType: "ANNUAL",
    startDate: "2026-12-10" as IsoDate,
    endDate: "2026-12-11" as IsoDate,
    reason: "private medical reason",
    status,
    seenByEmployee: true,
    createdAt: "2026-12-01T00:00:00.000Z",
    decidedAt: null,
    selfApproved: false,
  }) as LeaveRequest;

const user = (
  id: string,
  email: string,
  over: Partial<RecipientRow> = {},
): RecipientRow => ({
  id,
  email,
  emailIsPlaceholder: false,
  disabledAt: null,
  employee: { employmentStatus: "ACTIVE" },
  ...over,
});

function recorder(fail?: (msg: MailMessage) => boolean) {
  const sent: MailMessage[] = [];
  const mailer: Mailer = {
    send: vi.fn(async (msg: MailMessage) => {
      if (fail?.(msg)) {
        throw Object.assign(new Error(`550 rejected <${msg.to}>`), {
          code: "EENVELOPE",
          responseCode: 550,
        });
      }
      sent.push(msg);
    }),
  };
  return { mailer, sent };
}

let errors: MockInstance<typeof console.error>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  setMailerForTesting(undefined);
  errors.mockRestore();
  vi.unstubAllEnvs();
});

describe("isDeliverable", () => {
  it("skips placeholders, disabled logins and terminated employees", () => {
    expect(isDeliverable(user("a", "a@example.com"))).toBe(true);
    expect(isDeliverable(user("a", "a@example.com", { employee: null }))).toBe(
      true,
    );
    expect(isDeliverable(user("a", "a@users.invalid"))).toBe(false);
    expect(isDeliverable(user("a", "A@USERS.INVALID"))).toBe(false);
    expect(
      isDeliverable(user("a", "a@example.com", { emailIsPlaceholder: true })),
    ).toBe(false);
    expect(
      isDeliverable(user("a", "a@example.com", { disabledAt: new Date() })),
    ).toBe(false);
    expect(
      isDeliverable(
        user("a", "a@example.com", {
          employee: { employmentStatus: "TERMINATED" },
        }),
      ),
    ).toBe(false);
  });
});

describe("with SMTP unset", () => {
  it("does nothing at all: no query, no send", async () => {
    setMailerForTesting(null);
    notifyLeaveSubmitted(empActor, request());
    notifyLeaveDecided(hrActor, request("APPROVED"));
    await flushNotifications();
    expect(m.db.user.findMany).not.toHaveBeenCalled();
    expect(m.db.user.findUnique).not.toHaveBeenCalled();
  });

  it("the real mailer is off when SMTP_HOST is not set", async () => {
    setMailerForTesting(undefined);
    const { getMailer } = await import("./mailer");
    expect(getMailer()).toBeNull();
  });
});

describe("notifyLeaveSubmitted", () => {
  it("emails each deliverable HR admin except the requester, without the reason", async () => {
    const { mailer, sent } = recorder();
    setMailerForTesting(mailer);
    m.db.user.findMany.mockResolvedValue([
      user("u-hr1", "hr1@example.com"),
      user("u-hr2", "hr2@users.invalid"),
      user("u-hr3", "hr3@example.com", {
        employee: { employmentStatus: "TERMINATED" },
      }),
      user("u-hr4", "hr4@example.com", { employee: null }),
    ]);
    notifyLeaveSubmitted(empActor, request());
    await flushNotifications();

    const where = m.db.user.findMany.mock.calls[0]?.[0].where;
    expect(where).toMatchObject({
      role: "HR_ADMIN",
      disabledAt: null,
      emailIsPlaceholder: false,
      id: { not: "u-emp" },
    });
    expect(sent.map((s) => s.to)).toEqual([
      "hr1@example.com",
      "hr4@example.com",
    ]);
    for (const s of sent) {
      expect(s.subject).toContain("Ann Lee");
      expect(s.text).toContain("http://localhost:3000/leave/requests");
      expect(s.subject + s.text).not.toContain("private medical reason");
    }
  });

  it("returns before anything is sent (fire and forget)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const send = vi.fn(() => gate);
    setMailerForTesting({ send });
    m.db.user.findMany.mockResolvedValue([user("u-hr1", "hr1@example.com")]);
    const ret = notifyLeaveSubmitted(empActor, request());
    expect(ret).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    release();
    await flushNotifications();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("a failed send is logged without the address and does not stop the others", async () => {
    const { mailer, sent } = recorder((msg) => msg.to === "hr1@example.com");
    setMailerForTesting(mailer);
    m.db.user.findMany.mockResolvedValue([
      user("u-hr1", "hr1@example.com"),
      user("u-hr2", "hr2@example.com"),
    ]);
    notifyLeaveSubmitted(empActor, request());
    await flushNotifications();

    expect(sent.map((s) => s.to)).toEqual(["hr2@example.com"]);
    expect(errors).toHaveBeenCalledTimes(1);
    const line = String(errors.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toMatchObject({
      level: "error",
      event: "leave.submitted",
      leaveRequestId: 7,
      failed: 1,
      recipients: 2,
      error: { name: "Error", code: "EENVELOPE", responseCode: 550 },
    });
    expect(line).not.toContain("@example.com");
  });

  it("a failed lookup is logged and swallowed", async () => {
    setMailerForTesting(recorder().mailer);
    m.db.user.findMany.mockRejectedValue(new Error("db down"));
    notifyLeaveSubmitted(empActor, request());
    await expect(flushNotifications()).resolves.toBeUndefined();
    expect(errors).toHaveBeenCalledTimes(1);
  });
});

describe("notifyLeaveDecided", () => {
  it("emails the employee's login", async () => {
    const { mailer, sent } = recorder();
    setMailerForTesting(mailer);
    m.db.user.findUnique.mockResolvedValue(user("u-emp", "ann@example.com"));
    notifyLeaveDecided(hrActor, request("REJECTED"));
    await flushNotifications();
    expect(m.db.user.findUnique.mock.calls[0]?.[0].where).toEqual({
      employeeId: 2,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "ann@example.com" });
    expect(sent[0]?.subject).toContain("rejected");
    expect(sent[0]?.text).toContain("http://localhost:3000/leave/history");
    expect(sent[0]?.text).not.toContain("private medical reason");
  });

  it("skips placeholder, terminated, missing and self-decided recipients", async () => {
    const { mailer, sent } = recorder();
    setMailerForTesting(mailer);
    for (const found of [
      user("u-emp", "ann@users.invalid"),
      user("u-emp", "ann@example.com", {
        employee: { employmentStatus: "TERMINATED" },
      }),
      user("u-emp", "ann@example.com", { disabledAt: new Date() }),
      null,
    ]) {
      m.db.user.findUnique.mockResolvedValueOnce(found);
      notifyLeaveDecided(hrActor, request("APPROVED"));
    }
    m.db.user.findUnique.mockResolvedValueOnce(
      user("u-hr1", "hr1@example.com"),
    );
    notifyLeaveDecided(hrActor, request("APPROVED"));
    await flushNotifications();
    expect(sent).toHaveLength(0);
  });

  it("a failed send is logged and swallowed", async () => {
    setMailerForTesting(recorder(() => true).mailer);
    m.db.user.findUnique.mockResolvedValue(user("u-emp", "ann@example.com"));
    notifyLeaveDecided(hrActor, request("APPROVED"));
    await expect(flushNotifications()).resolves.toBeUndefined();
    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0]?.[0])).not.toContain("ann@");
  });
});
