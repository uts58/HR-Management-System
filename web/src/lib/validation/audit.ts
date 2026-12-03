import { z } from "zod";
import {
  AUDIT_ACTIONS,
  AUDIT_TARGET_TYPES,
  type AuditFilter,
} from "@/contracts/audit";
import {
  optionalEnumField,
  optionalIsoDateField,
  optionalText,
  whenFieldsValid,
} from "./common";

export const AUDIT_ID_MAX = 64;

export const auditFilterSchema = z
  .object({
    actor: optionalText("Actor", AUDIT_ID_MAX),
    action: optionalEnumField(AUDIT_ACTIONS, "Select a valid action"),
    targetType: optionalEnumField(
      AUDIT_TARGET_TYPES,
      "Select a valid target type",
    ),
    targetId: optionalText("Target id", AUDIT_ID_MAX),
    from: optionalIsoDateField("From date"),
    to: optionalIsoDateField("To date"),
  })
  .refine((v) => !v.from || !v.to || v.to >= v.from, {
    error: "To date cannot be before the from date",
    path: ["to"],
    when: whenFieldsValid("from", "to"),
  }) satisfies z.ZodType<AuditFilter>;
