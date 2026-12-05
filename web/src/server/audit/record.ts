import "server-only";

import type {
  AuditAction,
  AuditSource,
  AuditTargetType,
  AuditValue,
} from "@/contracts/audit";
import type { Actor } from "@/contracts/common";
import {
  MCP_AUDIT_MAX_TARGET_IDS,
  type McpToolAuditEntry,
} from "@/contracts/mcp";
import type { Prisma } from "@/generated/prisma/client";
import type { Tx } from "../db";

/** Shown instead of a secret (password hash) that changed. */
export const AUDIT_SECRET_BEFORE = "[redacted]";
export const AUDIT_SECRET_AFTER = "[redacted, changed]";

export type AuditSnapshot = Readonly<
  Record<string, AuditValue | Date | undefined>
>;

export type StoredAuditChanges = Record<
  string,
  { before: AuditValue; after: AuditValue }
>;

export interface AuditEvent {
  /** Who made the change; null for the system (e.g. the create-admin CLI). */
  actor: Pick<Actor, "userId" | "source" | "tokenId"> | null;
  action: AuditAction;
  /** Defaults to the actor's source, then WEB. */
  source?: AuditSource;
  target: { type: AuditTargetType; id: string | number };
  /** The record before the change; null for a create. */
  before: AuditSnapshot | null;
  /** The record after the change. */
  after: AuditSnapshot | null;
}

function normalise(v: AuditValue | Date | undefined): AuditValue {
  if (v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  return v;
}

/** Fields whose value differs between the two snapshots. */
export function diffSnapshots(
  before: AuditSnapshot | null,
  after: AuditSnapshot | null,
): StoredAuditChanges {
  const changes: StoredAuditChanges = {};
  const keys = new Set([
    ...Object.keys(before ?? {}),
    ...Object.keys(after ?? {}),
  ]);
  for (const field of keys) {
    const b = normalise(before?.[field]);
    const a = normalise(after?.[field]);
    if (b !== a) changes[field] = { before: b, after: a };
  }
  return changes;
}

/**
 * Writes one audit entry through `tx`, so it commits or rolls back with the
 * change it describes. Call it inside the same transaction as the write.
 * An UPDATE that changed no field is not a change and writes nothing.
 * Returns whether an entry was written.
 */
export async function recordAudit(
  tx: Pick<Tx, "auditLog">,
  event: AuditEvent,
): Promise<boolean> {
  const row = toAuditRow(event);
  if (!row) return false;
  await tx.auditLog.create({ data: row, select: { id: true } });
  return true;
}

/** The row for one event, or null for an UPDATE that changed nothing. */
function toAuditRow(event: AuditEvent) {
  const changes = diffSnapshots(event.before, event.after);
  if (event.action === "UPDATE" && Object.keys(changes).length === 0) {
    return null;
  }
  return {
    actorUserId: event.actor?.userId ?? null,
    action: event.action,
    source: event.source ?? event.actor?.source ?? "WEB",
    targetType: event.target.type,
    targetId: String(event.target.id),
    changes,
    tokenId: event.actor?.tokenId ?? null,
  };
}

/** Rows per INSERT in recordAuditMany; 8 columns stays far under Postgres' bind limit. */
const AUDIT_BATCH_SIZE = 1_000;

/**
 * recordAudit for many events at once (bulk import, ADR-0012): the same rows,
 * written with createMany in batches through `tx`. UPDATEs that changed
 * nothing are dropped. Returns how many entries were written.
 */
export async function recordAuditMany(
  tx: Pick<Tx, "auditLog">,
  events: readonly AuditEvent[],
): Promise<number> {
  const rows = events.flatMap((e) => {
    const row = toAuditRow(e);
    return row ? [row] : [];
  });
  for (let i = 0; i < rows.length; i += AUDIT_BATCH_SIZE) {
    await tx.auditLog.createMany({ data: rows.slice(i, i + AUDIT_BATCH_SIZE) });
  }
  return rows.length;
}

export type DatasetAuditDetails = Readonly<
  Record<
    string,
    AuditValue | readonly string[] | Readonly<Record<string, number>>
  >
>;

export interface DatasetAuditEvent {
  actor: Pick<Actor, "userId" | "source" | "tokenId">;
  action: Extract<AuditAction, "IMPORT" | "EXPORT">;
  /** What was imported or exported, e.g. "employees" or "all". */
  dataset: string;
  /** Counts and choices only: never row values or leave reasons. */
  details: DatasetAuditDetails;
}

/**
 * Writes the one IMPORT or EXPORT entry for a data import commit or export
 * (ADR-0012): target DATASET, `changes = {}`, the summary in `details`.
 */
export async function recordDatasetEvent(
  client: Pick<Tx, "auditLog">,
  event: DatasetAuditEvent,
): Promise<void> {
  await client.auditLog.create({
    data: {
      actorUserId: event.actor.userId,
      action: event.action,
      source: event.actor.source ?? "WEB",
      targetType: "DATASET",
      targetId: event.dataset,
      changes: {},
      tokenId: event.actor.tokenId ?? null,
      details: event.details as Prisma.InputJsonObject,
    },
    select: { id: true },
  });
}

/**
 * Writes the TOOL_CALL entry for one MCP tool call (ADR-0010 §8). Ids and the
 * outcome only, never arguments or outputs. `targetIds` is capped at
 * MCP_AUDIT_MAX_TARGET_IDS here too, so a caller cannot store an unbounded list.
 */
export async function recordMcpToolCall(
  client: Pick<Tx, "auditLog">,
  entry: McpToolAuditEntry,
): Promise<void> {
  const truncated = entry.targetIds.length > MCP_AUDIT_MAX_TARGET_IDS;
  await client.auditLog.create({
    data: {
      actorUserId: entry.actorUserId,
      action: "TOOL_CALL",
      source: "MCP",
      tokenId: entry.tokenId,
      targetType: "MCP_TOOL",
      targetId: entry.tool,
      changes: {},
      details: {
        outcome: entry.outcome,
        targetType: entry.targetType,
        targetIds: entry.targetIds.slice(0, MCP_AUDIT_MAX_TARGET_IDS),
        targetIdsTruncated: entry.targetIdsTruncated || truncated,
      },
      createdAt: new Date(entry.at),
    },
    select: { id: true },
  });
}
