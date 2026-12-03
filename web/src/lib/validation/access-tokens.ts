import { z } from "zod";
import {
  ACCESS_TOKEN_EXPIRY_DAYS,
  ACCESS_TOKEN_ID_LENGTH,
  ACCESS_TOKEN_NAME_MAX,
  DEFAULT_ACCESS_TOKEN_EXPIRY_DAYS,
  MCP_ACCESS_SCOPES,
  type CreateAccessTokenInput,
} from "@/contracts/mcp";
import { requiredText } from "./common";

/** Checkbox semantics: ticked ("on", "true" or true) or not. */
const checkbox = z.preprocess(
  (v) => v === true || v === "true" || v === "on",
  z.boolean(),
);

const expiryDays = z.preprocess(
  (v) => {
    if (v == null || v === "") return DEFAULT_ACCESS_TOKEN_EXPIRY_DAYS;
    if (typeof v === "string" && /^\d+$/.test(v.trim())) return Number(v);
    return v;
  },
  z.literal(ACCESS_TOKEN_EXPIRY_DAYS, {
    error: `Choose ${ACCESS_TOKEN_EXPIRY_DAYS.join(", ")} days`,
  }),
);

export const ACCESS_TOKEN_ID_PATTERN = `^[a-z2-7]{${ACCESS_TOKEN_ID_LENGTH}}$`;

/**
 * Create-token form (docs/design/mcp-access-tokens.md W3a). `piiAcknowledged`
 * is the required confirmation when `pii` is ticked; it is not part of the
 * service input.
 */
export const createAccessTokenSchema = z
  .object({
    name: requiredText("Token name", ACCESS_TOKEN_NAME_MAX).refine(
      (v) => !/[\u0000-\u001f\u007f]/.test(v),
      { error: "Token name contains invalid characters" },
    ),
    access: z.enum(MCP_ACCESS_SCOPES, { error: "Select an access level" }),
    pii: checkbox,
    piiAcknowledged: checkbox.optional(),
    expiresInDays: expiryDays,
  })
  .refine((v) => !v.pii || v.piiAcknowledged === true, {
    path: ["piiAcknowledged"],
    error: "Confirm that personal details will be sent to your assistant",
  })
  .transform(
    ({ name, access, pii, expiresInDays }): CreateAccessTokenInput => ({
      name,
      access,
      pii,
      expiresInDays,
    }),
  ) satisfies z.ZodType<CreateAccessTokenInput>;

export const accessTokenIdInputSchema = z.object({
  id: z
    .string({ error: "Invalid token id" })
    .trim()
    .regex(new RegExp(ACCESS_TOKEN_ID_PATTERN), { error: "Invalid token id" }),
});

export const setMcpEnabledSchema = z.object({
  enabled: z.preprocess(
    (v) => (v === "true" ? true : v === "false" ? false : v),
    z.boolean({ error: "Choose on or off" }),
  ),
});
