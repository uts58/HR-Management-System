import type { NoticeType } from "@/contracts";

// Employee enum labels live in the contract so the CSV import and export
// (ADR-0012) read and write the same words the UI shows.
export {
  EMPLOYMENT_TYPE_LABELS,
  GENDER_LABELS,
  MARITAL_STATUS_LABELS,
} from "@/contracts";

export const NOTICE_TYPE_LABELS: Readonly<Record<NoticeType, string>> = {
  GENERAL: "General",
  URGENT: "Urgent",
  HOLIDAY: "Holiday",
};
