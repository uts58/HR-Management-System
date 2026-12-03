// MCP server v1 contracts (ADR-0010). Type-only, like every contract file:
// the Zod schemas that implement these inputs live in
// web/src/lib/validation/mcp.ts and are tied to them with `satisfies`
// (ADR-0005).

import type { Role, Session } from "./auth";
import type {
  Actor,
  ErrorCode,
  FieldErrors,
  LeaveRequestId,
  UserId,
  UtcTimestamp,
} from "./common";
import type {
  EmployeeDetail,
  EmployeeRef,
  EmployeeListItem,
  EmployeeStatusFilter,
} from "./employee";
import type { ApplyForLeaveInput, LeaveDecision, LeaveRequest } from "./leave";
import type { Notice } from "./notice";
import type { Department, Position } from "./org";

// ---------------------------------------------------------------------------
// Token scopes
// ---------------------------------------------------------------------------

/** Exactly one access scope per token. `read_write` includes `read`. */
export const MCP_ACCESS_SCOPES = ["read", "read_write"] as const;
export type McpAccessScope = (typeof MCP_ACCESS_SCOPES)[number];

/** Wire/storage form of a token's scopes: one access scope, optionally `pii`. */
export const MCP_TOKEN_SCOPES = ["read", "read_write", "pii"] as const;
export type McpTokenScope = (typeof MCP_TOKEN_SCOPES)[number];

/** Parsed scopes of a resolved token. */
export interface McpTokenGrant {
  access: McpAccessScope;
  /**
   * Employee reads include the fields in MCP_PII_FIELDS, and leave results
   * include MCP_LEAVE_PII_FIELDS.
   */
  pii: boolean;
}

// ---------------------------------------------------------------------------
// Personal access tokens
// ---------------------------------------------------------------------------

export type AccessTokenId = string;

/** Streamable HTTP endpoint, POST only (ADR-0010). */
export const MCP_ENDPOINT_PATH = "/api/mcp";

/**
 * Every token starts with this, so secret scanners can find leaked ones.
 * Full format: `hrm_pat_<id>_<secret>`, where <id> is ACCESS_TOKEN_ID_LENGTH
 * lower-case base32 characters and <secret> is 32 random bytes as base64url
 * (43 characters).
 */
export const ACCESS_TOKEN_PREFIX = "hrm_pat_";

/** Length of the public identifier after ACCESS_TOKEN_PREFIX (shown in the UI). */
export const ACCESS_TOKEN_ID_LENGTH = 8;

/** 90 days is the maximum until the owner decides on longer options. */
export const ACCESS_TOKEN_EXPIRY_DAYS = [7, 30, 90] as const;
export type AccessTokenExpiryDays = (typeof ACCESS_TOKEN_EXPIRY_DAYS)[number];
export const DEFAULT_ACCESS_TOKEN_EXPIRY_DAYS: AccessTokenExpiryDays = 90;

export const ACCESS_TOKEN_NAME_MAX = 100;

/** Unrevoked, unexpired tokens per user. Creating one more is CONFLICT. */
export const MAX_ACTIVE_ACCESS_TOKENS = 10;

/** Revoked and expired tokens stay listed for this many days. */
export const INACTIVE_ACCESS_TOKEN_LIST_DAYS = 90;

// ---------------------------------------------------------------------------
// On/off switch (two levels) and the service behind the UI
// ---------------------------------------------------------------------------

export interface McpStatus {
  /** Env `MCP_ENABLED`. false: MCP is unavailable and no UI can enable it. */
  available: boolean;
  /** Org setting toggled by HR admins in-app. Default false. */
  enabled: boolean;
  /** available && enabled: the endpoint serves requests and tokens can be created. */
  active: boolean;
}

/**
 * Backend service (web/src/server/mcp/access-service.ts) behind the token and
 * settings UI. Wraps AccessTokenApi with role checks, the on/off gate and audit.
 */
export interface McpAccessService {
  /** Any signed-in user; decides whether the UI shows MCP at all. */
  getMcpStatus(actor: Actor): Promise<McpStatus>;

  /**
   * HR_ADMIN. FORBIDDEN when not `available`. Audit-logged in the same
   * transaction. Turning it off does not revoke tokens.
   */
  setMcpEnabled(actor: Actor, enabled: boolean): Promise<McpStatus>;

  /** Any role. FORBIDDEN unless `active`; CONFLICT at MAX_ACTIVE_ACCESS_TOKENS. */
  createMyAccessToken(
    actor: Actor,
    input: CreateAccessTokenInput,
  ): Promise<CreatedAccessToken>;

  /** Any role, own tokens. Works while MCP is switched off in-app. */
  listMyAccessTokens(actor: Actor): Promise<AccessTokenSummary[]>;

  /** Any role, own token; NOT_FOUND for someone else's. Works while switched off. */
  revokeMyAccessToken(actor: Actor, id: AccessTokenId): Promise<void>;

  /** HR_ADMIN. Works while switched off. */
  listAllAccessTokens(actor: Actor): Promise<AdminAccessTokenSummary[]>;

  /** HR_ADMIN, any user's token; audit-logged. Works while switched off. */
  revokeAnyAccessToken(actor: Actor, id: AccessTokenId): Promise<void>;
}

// ---------------------------------------------------------------------------
// HTTP-level failures (before any tool runs)
// ---------------------------------------------------------------------------

/**
 * JSON body of a non-2xx /api/mcp response. Unknown, malformed, expired,
 * revoked and terminated-user tokens all get the same `invalid_token` body,
 * so the response does not reveal which case applies.
 */
export const MCP_HTTP_ERRORS = {
  /** 401, with `WWW-Authenticate: Bearer error="invalid_token"`. */
  invalid_token: "The access token is missing, invalid, expired or revoked.",
  /** 403. */
  password_change_required:
    "Sign in to the HR system and change your password to continue.",
  /** 403, Origin header present and not ours. */
  forbidden_origin: "Requests from this origin are not allowed.",
  /** 429, with `Retry-After`. */
  rate_limited: "Too many requests. Try again later.",
} as const;
export type McpHttpErrorCode = keyof typeof MCP_HTTP_ERRORS;

export interface McpHttpError {
  error: McpHttpErrorCode;
  error_description: string;
}

/** Read model for the token management UI. Never contains the secret or hash. */
export interface AccessTokenSummary {
  id: AccessTokenId;
  name: string;
  /** e.g. "hrm_pat_k3x9q2mf"; identifies the token without revealing it. */
  displayPrefix: string;
  grant: McpTokenGrant;
  createdAt: UtcTimestamp;
  expiresAt: UtcTimestamp;
  lastUsedAt: UtcTimestamp | null;
  revokedAt: UtcTimestamp | null;
}

/** HR admin view of any user's token. Never contains the secret or hash. */
export interface AdminAccessTokenSummary extends AccessTokenSummary {
  owner: {
    userId: UserId;
    username: string;
    displayName: string;
    employee: EmployeeRef | null;
  };
}

export interface CreateAccessTokenInput {
  name: string;
  access: McpAccessScope;
  pii: boolean;
  expiresInDays: AccessTokenExpiryDays;
}

export interface CreatedAccessToken {
  token: AccessTokenSummary;
  /** The full bearer token. Returned once, never stored or logged in plain text. */
  secret: string;
}

/** A cookie-less session resolved from `Authorization: Bearer <token>`. */
export interface TokenSession {
  session: Session;
  tokenId: AccessTokenId;
  grant: McpTokenGrant;
}

/** Server-only, implemented by Security in web/src/auth (ADR-0010). */
export interface AccessTokenApi {
  /**
   * Creates a token for `userId`. The caller (McpAccessService) has already
   * checked that MCP is active and the actor is that user.
   */
  createAccessToken(
    userId: UserId,
    input: CreateAccessTokenInput,
  ): Promise<CreatedAccessToken>;

  /**
   * The user's own tokens, newest first: all active ones plus revoked or
   * expired ones from the last INACTIVE_ACCESS_TOKEN_LIST_DAYS days.
   */
  listAccessTokens(userId: UserId): Promise<AccessTokenSummary[]>;

  /** Idempotent. NOT_FOUND for another user's token. */
  revokeAccessToken(userId: UserId, id: AccessTokenId): Promise<void>;

  /**
   * Every user's tokens for HR admins, newest first, same inactive window as
   * listAccessTokens. The caller checks the HR_ADMIN role.
   */
  listAllAccessTokens(): Promise<AdminAccessTokenSummary[]>;

  /**
   * Revokes any user's token inside the caller's transaction (so the audit
   * entry commits with it). Idempotent. NOT_FOUND for an unknown id. The
   * caller checks the HR_ADMIN role.
   */
  revokeAccessTokenById<Tx>(
    tx: Tx,
    id: AccessTokenId,
  ): Promise<{ userId: UserId; alreadyRevoked: boolean }>;

  /** Revokes every token of a user, inside the caller's transaction. */
  revokeAllAccessTokens<Tx>(tx: Tx, userId: UserId): Promise<number>;

  /**
   * Resolves a bearer token. Returns null for a missing, malformed, unknown,
   * expired or revoked token and for a disabled or terminated user. Never throws
   * for those cases.
   */
  authenticateBearer(headers: Headers): Promise<TokenSession | null>;

  /**
   * authenticateBearer + gate. Throws AuthError UNAUTHENTICATED (null result)
   * or FORBIDDEN (mustChangePassword is set; there is no opt-out for tokens).
   */
  requireBearer(headers: Headers): Promise<TokenSession>;
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

export const MCP_READ_TOOLS = [
  "get_my_profile",
  "list_my_leave",
  "list_notices",
  "list_departments",
  "list_positions",
  "list_employees",
  "get_employee",
  "list_pending_leave",
  "list_all_leave",
] as const;

export const MCP_WRITE_TOOLS = ["request_leave", "decide_leave"] as const;

export const MCP_TOOL_NAMES = [...MCP_READ_TOOLS, ...MCP_WRITE_TOOLS] as const;
export type McpReadToolName = (typeof MCP_READ_TOOLS)[number];
export type McpWriteToolName = (typeof MCP_WRITE_TOOLS)[number];
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

export interface McpToolPolicy {
  roles: readonly Role[];
  /** Minimum access scope. Write tools need `read_write`. */
  access: McpAccessScope;
}

const ANY_ROLE = ["HR_ADMIN", "EMPLOYEE"] as const satisfies readonly Role[];
const HR_ONLY = ["HR_ADMIN"] as const satisfies readonly Role[];

/**
 * Who may call each tool. Matches the role the backing service enforces
 * (contracts.md); the service still checks again (ADR-0003). QA's MCP
 * authorization matrix is generated from this table.
 */
export const MCP_TOOL_POLICY = {
  get_my_profile: { roles: ANY_ROLE, access: "read" },
  list_my_leave: { roles: ANY_ROLE, access: "read" },
  list_notices: { roles: ANY_ROLE, access: "read" },
  list_departments: { roles: HR_ONLY, access: "read" },
  list_positions: { roles: HR_ONLY, access: "read" },
  list_employees: { roles: HR_ONLY, access: "read" },
  get_employee: { roles: HR_ONLY, access: "read" },
  list_pending_leave: { roles: HR_ONLY, access: "read" },
  list_all_leave: { roles: HR_ONLY, access: "read" },
  request_leave: { roles: ANY_ROLE, access: "read_write" },
  decide_leave: { roles: HR_ONLY, access: "read_write" },
} as const satisfies Record<McpToolName, McpToolPolicy>;

// --- PII minimisation -------------------------------------------------------

/** Withheld from every employee read unless the token has the `pii` scope. */
export const MCP_PII_FIELDS = [
  "dateOfBirth",
  "contactNo",
  "gender",
  "maritalStatus",
] as const satisfies readonly (keyof EmployeeDetail)[];
export type McpPiiField = (typeof MCP_PII_FIELDS)[number];

export type McpEmployeePii = Pick<EmployeeDetail, McpPiiField>;

/**
 * Employee as returned over MCP. The PII fields sit under `pii`, which is null
 * when the token lacks the `pii` scope, so the assistant can tell "withheld"
 * from "empty". `email` is null when it is a placeholder address, and
 * `emailIsPlaceholder` is dropped (contracts.md Employee rule 6d).
 */
export type McpEmployee = Omit<
  EmployeeDetail,
  McpPiiField | "emailIsPlaceholder"
> & {
  pii: McpEmployeePii | null;
};

/**
 * Withheld from every leave result (reads and writes, own requests included)
 * unless the token has the `pii` scope. A reason can reveal health information.
 */
export const MCP_LEAVE_PII_FIELDS = [
  "reason",
] as const satisfies readonly (keyof LeaveRequest)[];
export type McpLeavePiiField = (typeof MCP_LEAVE_PII_FIELDS)[number];

export type McpLeavePii = Pick<LeaveRequest, McpLeavePiiField>;

/**
 * Leave request as returned over MCP. `reason` sits under `pii`, which is null
 * when the token lacks the `pii` scope (same rule as McpEmployee).
 */
export type McpLeaveRequest = Omit<LeaveRequest, McpLeavePiiField> & {
  pii: McpLeavePii | null;
};

// --- Inputs -----------------------------------------------------------------

export type McpNoInput = Record<string, never>;

export const MCP_NOTICE_LIMIT_DEFAULT = 5;
export const MCP_NOTICE_LIMIT_MAX = 50;

export interface McpToolInputs {
  get_my_profile: McpNoInput;
  list_my_leave: McpNoInput;
  list_notices: { limit?: number };
  list_departments: McpNoInput;
  list_positions: McpNoInput;
  list_employees: { status?: EmployeeStatusFilter };
  get_employee: { id: EmployeeDetail["id"] };
  list_pending_leave: McpNoInput;
  list_all_leave: McpNoInput;
  request_leave: ApplyForLeaveInput;
  decide_leave: { id: LeaveRequestId; decision: LeaveDecision };
}

// --- Outputs ----------------------------------------------------------------

/** MCP structured content must be a JSON object, so lists are wrapped. */
export interface McpList<T> {
  items: T[];
}

export interface McpToolOutputs {
  get_my_profile: McpEmployee;
  list_my_leave: McpList<McpLeaveRequest>;
  list_notices: McpList<Notice>;
  list_departments: McpList<Department>;
  list_positions: McpList<Position>;
  list_employees: McpList<EmployeeListItem>;
  get_employee: McpEmployee;
  list_pending_leave: McpList<McpLeaveRequest>;
  list_all_leave: McpList<McpLeaveRequest>;
  request_leave: McpLeaveRequest;
  decide_leave: McpLeaveRequest;
}

/**
 * Body of a failed tool call (`isError: true`). Same codes and messages as
 * ActionResult (ADR-0006); INTERNAL never carries details.
 */
export interface McpToolError {
  code: ErrorCode;
  message: string;
  fieldErrors?: FieldErrors;
}

export type McpToolResult<N extends McpToolName> =
  { ok: true; data: McpToolOutputs[N] } | { ok: false; error: McpToolError };

// --- Audit ------------------------------------------------------------------

/**
 * What defineTool hands to the audit log (#29) for every tool call. Ids only,
 * never inputs or outputs.
 */
export interface McpToolAuditEntry {
  actorUserId: UserId;
  tokenId: AccessTokenId;
  tool: McpToolName;
  outcome: "OK" | ErrorCode;
  targetType:
    "Employee" | "LeaveRequest" | "Notice" | "Department" | "Position" | null;
  /** Ids of the records returned or changed, capped at MCP_AUDIT_MAX_TARGET_IDS. */
  targetIds: (number | string)[];
  /** True when targetIds was cut at the cap. */
  targetIdsTruncated: boolean;
  at: UtcTimestamp;
}

export const MCP_AUDIT_MAX_TARGET_IDS = 500;
