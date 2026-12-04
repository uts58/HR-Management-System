import "server-only";

import { z } from "zod";
import { dbSchema, parseEnvWith } from "./db-env";

// Compose passes an unset optional variable as "", which means "not set".
const unsetIfEmpty = (v: unknown) =>
  typeof v === "string" && v.trim() === "" ? undefined : v;

// "Name <addr@example.com>" or a bare address, on one line.
const SMTP_FROM_RE =
  /^(?:[^<>\r\n]*<[^<>\s@]+@[^<>\s@]+>|[^<>\s@]+@[^<>\s@]+)$/;

export const serverSchema = dbSchema
  .extend({
    BETTER_AUTH_SECRET: z
      .string()
      .min(32, "BETTER_AUTH_SECRET must be at least 32 characters"),
    BETTER_AUTH_URL: z.url(),
    // ADR-0010 hard gate for the MCP server. Read at boot; default off.
    MCP_ENABLED: z.stringbool().default(false),

    // ADR-0011 email notifications. SMTP_HOST unset = no mail is attempted.
    SMTP_HOST: z.preprocess(
      unsetIfEmpty,
      z
        .string()
        .regex(
          /^[A-Za-z0-9.-]+$/,
          "SMTP_HOST must be a hostname or IPv4 address",
        )
        .optional(),
    ),
    SMTP_PORT: z.preprocess(
      unsetIfEmpty,
      z.coerce.number().int().min(1).max(65_535).default(587),
    ),
    // Implicit TLS. Unset: true on port 465, otherwise STARTTLS.
    SMTP_SECURE: z.preprocess(unsetIfEmpty, z.stringbool().optional()),
    SMTP_USER: z.preprocess(unsetIfEmpty, z.string().optional()),
    SMTP_PASS: z.preprocess(unsetIfEmpty, z.string().optional()),
    SMTP_FROM: z.preprocess(
      unsetIfEmpty,
      z
        .string()
        .regex(SMTP_FROM_RE, 'SMTP_FROM must be an address or "Name <address>"')
        .optional(),
    ),
  })
  .superRefine((e, ctx) => {
    if (e.SMTP_HOST === undefined) return;
    if (e.SMTP_FROM === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["SMTP_FROM"],
        message: "SMTP_FROM is required when SMTP_HOST is set",
      });
    }
    if ((e.SMTP_USER === undefined) !== (e.SMTP_PASS === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["SMTP_PASS"],
        message: "Set both SMTP_USER and SMTP_PASS, or neither",
      });
    }
  });

export type ServerEnv = z.infer<typeof serverSchema>;

export const env: ServerEnv = parseEnvWith(serverSchema);

/**
 * The MCP env gate. Fails closed: anything but a validated `true` (including
 * raw strings when validation is skipped at build time) counts as off.
 */
export function isMcpEnvEnabled(): boolean {
  return (env as { MCP_ENABLED?: unknown }).MCP_ENABLED === true;
}
