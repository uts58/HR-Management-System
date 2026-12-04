import { describe, expect, it } from "vitest";
import type { IsoDate } from "@/contracts/common";
import {
  formatEmailDates,
  leaveDecidedEmail,
  leaveSubmittedEmail,
  oneLine,
} from "./copy";

const d = (s: string) => s as IsoDate;
const facts = {
  employeeName: "Ada Lovelace",
  leaveType: "SICK" as const,
  startDate: d("2026-11-20"),
  endDate: d("2026-11-21"),
};
const LINK = "https://hr.example.com/leave/requests";

describe("email copy", () => {
  it("submitted: names the person, type, dates, status and link", () => {
    const e = leaveSubmittedEmail(facts, LINK);
    expect(e.subject).toBe(
      "Leave request from Ada Lovelace: Sick Leave, 20 Nov 2026 to 21 Nov 2026",
    );
    expect(e.text).toContain(
      "Ada Lovelace has requested Sick Leave for 20 Nov 2026 to 21 Nov 2026.",
    );
    expect(e.text).toContain("Status: Pending");
    expect(e.text).toContain(LINK);
  });

  it("decided: says approved or rejected, with a link", () => {
    const a = leaveDecidedEmail({ ...facts, status: "APPROVED" }, LINK);
    expect(a.subject).toBe(
      "Your leave request was approved: Sick Leave, 20 Nov 2026 to 21 Nov 2026",
    );
    expect(a.text).toContain("Status: Approved");
    expect(a.text).toContain(LINK);
    const r = leaveDecidedEmail({ ...facts, status: "REJECTED" }, LINK);
    expect(r.subject).toContain("rejected");
    expect(r.text).toContain("Status: Rejected");
  });

  it("has no parameter for the leave reason, so it can never appear", () => {
    const withReason = { ...facts, reason: "Hospital: chemo" } as never;
    for (const e of [
      leaveSubmittedEmail(withReason, LINK),
      leaveDecidedEmail(
        { ...(withReason as object), status: "APPROVED" } as never,
        LINK,
      ),
    ]) {
      expect(e.subject + e.text).not.toContain("chemo");
    }
  });

  it("a name with line breaks cannot add a header to the subject", () => {
    const e = leaveSubmittedEmail(
      { ...facts, employeeName: "Eve\r\nBcc: victim@example.com" },
      LINK,
    );
    expect(e.subject).not.toMatch(/[\r\n]/);
    expect(oneLine(" a\r\n\tb ")).toBe("a b");
  });

  it("one-day and open-ended ranges", () => {
    expect(formatEmailDates(d("2026-01-05"), d("2026-01-05"))).toBe(
      "5 Jan 2026",
    );
    expect(formatEmailDates(d("2026-12-31"), null)).toBe("31 Dec 2026");
    expect(formatEmailDates(null, null)).toBe("dates not set");
  });
});
