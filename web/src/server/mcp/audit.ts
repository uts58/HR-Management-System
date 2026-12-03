import "server-only";

import type { McpToolAuditEntry } from "@/contracts/mcp";

/** Writes one tool-call entry (ADR-0010 section 8). Throws when the write fails. */
export type McpAuditWriter = (entry: McpToolAuditEntry) => Promise<void>;

/**
 * WIRING POINT (ADR-0010 section 8, open question 1).
 *
 * The audit log (#29) has no tool-call kind and no token-id column yet; they
 * arrive with the access-token migration. Until then this fails closed, so a
 * read tool returns INTERNAL and no data (nothing can reach it anyway: the
 * /api/mcp route is not wired). When the schema lands, replace the body with
 * the insert, e.g.:
 *
 *   await db.auditLog.create({ data: {
 *     action: "TOOL_CALL", source: "MCP", actorUserId: entry.actorUserId,
 *     tokenId: entry.tokenId, ... }, select: { id: true } });
 *
 * Nothing else in server/mcp needs to change: defineTool builds the complete
 * McpToolAuditEntry (token id, tool, outcome, target ids) and calls this.
 */
export const writeMcpToolAudit: McpAuditWriter = async () => {
  throw new Error("MCP tool-call audit is not wired yet (ADR-0010 section 8).");
};
