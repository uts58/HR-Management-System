import type { Actor, IsoDate, UserId, UtcTimestamp } from "./common";

/**
 * Append-only list: new kinds (e.g. an MCP tool call) are added with
 * `ALTER TYPE audit_action ADD VALUE`, which is not a breaking change.
 * Code that switches on AuditAction must handle unknown future values.
 */
export const AUDIT_ACTIONS = [
  "CREATE",
  "UPDATE",
  "TERMINATE",
  "DECIDE",
  "REVOKE",
  "TOOL_CALL",
  "IMPORT",
  "EXPORT",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_ACTION_LABELS: Readonly<Record<AuditAction, string>> = {
  CREATE: "Create",
  UPDATE: "Update",
  TERMINATE: "Terminate",
  DECIDE: "Leave decision",
  REVOKE: "Revoke",
  TOOL_CALL: "MCP tool call",
  IMPORT: "Import",
  EXPORT: "Export",
};

export const AUDIT_TARGET_TYPES = [
  "EMPLOYEE",
  "ACCOUNT",
  "LEAVE_REQUEST",
  "ACCESS_TOKEN",
  "ORG_SETTINGS",
  "MCP_TOOL",
  "DATASET",
] as const;
export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number];

export const AUDIT_TARGET_TYPE_LABELS: Readonly<
  Record<AuditTargetType, string>
> = {
  EMPLOYEE: "Employee",
  ACCOUNT: "Account",
  LEAVE_REQUEST: "Leave request",
  ACCESS_TOKEN: "Access token",
  ORG_SETTINGS: "Organisation settings",
  MCP_TOOL: "MCP tool",
  DATASET: "Data import or export",
};

/** The channel a change came through (ADR-0010). */
export const AUDIT_SOURCES = ["WEB", "MCP"] as const;
export type AuditSource = (typeof AUDIT_SOURCES)[number];

export const AUDIT_SOURCE_LABELS: Readonly<Record<AuditSource, string>> = {
  WEB: "Web app",
  MCP: "MCP",
};

/** Filter value for entries written by the system (no signed-in actor). */
export const AUDIT_SYSTEM_ACTOR = "system";

/** The list returns at most this many entries, newest first. */
export const AUDIT_LIST_LIMIT = 500;

export type AuditValue = string | number | boolean | null;

export interface AuditChange {
  field: string;
  before: AuditValue;
  after: AuditValue;
}

export interface AuditActorRef {
  userId: UserId;
  name: string;
  username: string;
}

export interface AuditEntry {
  id: number;
  createdAt: UtcTimestamp;
  /** Null when the system made the change (e.g. the create-admin CLI). */
  actor: AuditActorRef | null;
  action: AuditAction;
  source: AuditSource;
  target: { type: AuditTargetType; id: string; label: string | null };
  changes: AuditChange[];
}

export interface AuditFilter {
  /** A user id, or AUDIT_SYSTEM_ACTOR. */
  actor?: string | null;
  action?: AuditAction | null;
  targetType?: AuditTargetType | null;
  targetId?: string | null;
  /** Inclusive UTC calendar dates. */
  from?: IsoDate | null;
  to?: IsoDate | null;
}

export interface AuditService {
  listAuditEntries(actor: Actor, filter?: AuditFilter): Promise<AuditEntry[]>;

  /** Users who appear as the actor of at least one entry. */
  listAuditActorOptions(actor: Actor): Promise<AuditActorRef[]>;
}
