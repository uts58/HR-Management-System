import "server-only";

import type { McpToolAuditEntry } from "@/contracts/mcp";
import { recordMcpToolCall } from "../audit/record";
import { db } from "../db";

/** Writes one tool-call entry (ADR-0010 section 8). Throws when the write fails. */
export type McpAuditWriter = (entry: McpToolAuditEntry) => Promise<void>;

/**
 * Appends the TOOL_CALL entry (token id, tool, outcome, target ids) to the
 * audit log. defineTool decides what a failure means: read tools fail closed,
 * write tools log it and still return their committed result.
 */
export const writeMcpToolAudit: McpAuditWriter = (entry) =>
  recordMcpToolCall(db, entry);
