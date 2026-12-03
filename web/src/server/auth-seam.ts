import "server-only";

import type { AuthApi } from "@/contracts/auth";
import type { AccessTokenApi } from "@/contracts/mcp";

export type AuthGate = Pick<AuthApi, "requireRole" | "requireSession">;

/** Bearer-token gate for /api/mcp only (ADR-0010 §4). Never mixed with cookies. */
export type BearerGate = Pick<
  AccessTokenApi,
  "authenticateBearer" | "requireBearer"
>;

export {
  accessTokens,
  authenticateBearer,
  isAuthError,
  mcpLimiters,
  requireBearer,
  requireRole,
  requireSession,
} from "@/auth";
