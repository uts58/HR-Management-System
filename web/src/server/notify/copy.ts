/**
 * All notification email copy (ADR-0011). Design edits this file only.
 *
 * Plain text, no HTML, so there is nothing to escape in the body. Header
 * values (subject) go through `oneLine` so a name can never add a header.
 * Never put the leave reason in here: it is personal data (ADR-0010 §7).
 */
import type { IsoDate } from "@/contracts/common";
import {
  LEAVE_TYPE_LABELS,
  type LeaveDecision,
  type LeaveType,
} from "@/contracts/leave";

export const PRODUCT_NAME = "HR Management System";

/** App paths the emails link to, relative to the app's base URL. */
export const LINK_PATHS = {
  pendingRequests: "/leave/requests",
  myLeaveHistory: "/leave/history",
} as const;

export interface EmailContent {
  subject: string;
  text: string;
}

export interface LeaveEmailFacts {
  employeeName: string;
  leaveType: LeaveType;
  startDate: IsoDate | null;
  endDate: IsoDate | null;
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** "20 Nov 2026". */
export function formatEmailDate(iso: IsoDate): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[(m ?? 1) - 1]} ${y}`;
}

/** "20 Nov 2026", or "20 Nov 2026 to 21 Nov 2026". */
export function formatEmailDates(
  start: IsoDate | null,
  end: IsoDate | null,
): string {
  if (!start && !end) return "dates not set";
  if (!start || !end || start === end) {
    return formatEmailDate((start ?? end) as IsoDate);
  }
  return `${formatEmailDate(start)} to ${formatEmailDate(end)}`;
}

/** Collapses control characters (CR, LF, tab...) and trims. */
export function oneLine(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
}

function typeLabel(t: LeaveType): string {
  return LEAVE_TYPE_LABELS[t] ?? t;
}

/** To each HR admin when someone submits a leave request. */
export function leaveSubmittedEmail(
  facts: LeaveEmailFacts,
  link: string,
): EmailContent {
  const name = oneLine(facts.employeeName);
  const type = typeLabel(facts.leaveType);
  const dates = formatEmailDates(facts.startDate, facts.endDate);
  return {
    subject: `Leave request from ${name}: ${type}, ${dates}`,
    text: [
      `${name} has requested ${type} for ${dates}.`,
      "",
      "Status: Pending",
      "",
      `Review it in ${PRODUCT_NAME}:`,
      link,
      "",
      `You are receiving this because you are an HR admin in ${PRODUCT_NAME}.`,
      "",
    ].join("\n"),
  };
}

const DECISION_WORD: Record<LeaveDecision, string> = {
  APPROVED: "approved",
  REJECTED: "rejected",
};

/** To the employee when their request is approved or rejected. */
export function leaveDecidedEmail(
  facts: LeaveEmailFacts & { status: LeaveDecision },
  link: string,
): EmailContent {
  const name = oneLine(facts.employeeName);
  const type = typeLabel(facts.leaveType);
  const dates = formatEmailDates(facts.startDate, facts.endDate);
  const word = DECISION_WORD[facts.status];
  return {
    subject: `Your leave request was ${word}: ${type}, ${dates}`,
    text: [
      `Hello ${name},`,
      "",
      `Your ${type} request for ${dates} was ${word}.`,
      "",
      `Status: ${word[0]?.toUpperCase()}${word.slice(1)}`,
      "",
      `See your leave history in ${PRODUCT_NAME}:`,
      link,
      "",
    ].join("\n"),
  };
}
