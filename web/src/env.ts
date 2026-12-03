import "server-only";

import { z } from "zod";
import { dbSchema, parseEnvWith } from "./db-env";

const serverSchema = dbSchema.extend({
  BETTER_AUTH_SECRET: z
    .string()
    .min(32, "BETTER_AUTH_SECRET must be at least 32 characters"),
  BETTER_AUTH_URL: z.url(),
  // ADR-0010 hard gate for the MCP server. Read at boot; default off.
  MCP_ENABLED: z.stringbool().default(false),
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
