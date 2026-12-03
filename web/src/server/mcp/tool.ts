import "server-only";

import type { z } from "zod";
import type { Actor } from "@/contracts/common";
import type { EmployeeDetail, EmployeeListItem } from "@/contracts/employee";
import type { LeaveRequest } from "@/contracts/leave";
import {
  MCP_AUDIT_MAX_TARGET_IDS,
  MCP_TOOL_POLICY,
  MCP_WRITE_TOOLS,
  type AccessTokenId,
  type McpAccessScope,
  type McpTokenGrant,
  type McpToolAuditEntry,
  type McpToolError,
  type McpToolInputs,
  type McpToolName,
  type McpToolOutputs,
  type McpToolPolicy,
  type McpToolResult,
  type TokenSession,
} from "@/contracts/mcp";
import type { Notice } from "@/contracts/notice";
import type { Department, Position } from "@/contracts/org";
import { toIsoInstant } from "@/lib/dates";
import { toTokenActor } from "../action";
import {
  INTERNAL_ERROR_MESSAGE,
  defaultErrorLogger,
  forbiddenError,
  toAppError,
  type ErrorLogger,
} from "../errors-core";
import { writeMcpToolAudit, type McpAuditWriter } from "./audit";
import { toMcpEmployee, toMcpLeaveRequest } from "./redact";

/** Per-call data from the resolved token, handed to every handler. */
export interface McpToolContext {
  tokenId: AccessTokenId;
  grant: McpTokenGrant;
}

/** Actor (source MCP) and context for a bearer-authenticated request. */
export function fromTokenSession(tokenSession: TokenSession): {
  actor: Actor;
  context: McpToolContext;
} {
  // toTokenActor sets source MCP and the token id, so domain audit entries
  // written by write tools record which token made the change.
  return {
    actor: toTokenActor(tokenSession),
    context: { tokenId: tokenSession.tokenId, grant: tokenSession.grant },
  };
}

/** What each handler returns: the service result, before output shaping. */
export interface McpToolServiceOutputs {
  get_my_profile: EmployeeDetail;
  list_my_leave: LeaveRequest[];
  list_notices: Notice[];
  list_departments: Department[];
  list_positions: Position[];
  list_employees: EmployeeListItem[];
  get_employee: EmployeeDetail;
  list_pending_leave: LeaveRequest[];
  list_all_leave: LeaveRequest[];
  request_leave: LeaveRequest;
  decide_leave: LeaveRequest;
}

type TargetType = McpToolAuditEntry["targetType"];

interface OutputRule<N extends McpToolName> {
  targetType: TargetType;
  shape: (
    raw: McpToolServiceOutputs[N],
    grant: McpTokenGrant,
  ) => McpToolOutputs[N];
}

const list = <T>(items: T[]) => ({ items });

/**
 * Output step (ADR-0010 section 5, step 5): every employee and leave result
 * goes through the PII redaction here, keyed by tool name, so a tool cannot
 * return a service DTO unshaped.
 */
const OUTPUT_RULES: { [N in McpToolName]: OutputRule<N> } = {
  get_my_profile: { targetType: "Employee", shape: toMcpEmployee },
  get_employee: { targetType: "Employee", shape: toMcpEmployee },
  list_my_leave: {
    targetType: "LeaveRequest",
    shape: (rows, grant) => list(rows.map((r) => toMcpLeaveRequest(r, grant))),
  },
  list_pending_leave: {
    targetType: "LeaveRequest",
    shape: (rows, grant) => list(rows.map((r) => toMcpLeaveRequest(r, grant))),
  },
  list_all_leave: {
    targetType: "LeaveRequest",
    shape: (rows, grant) => list(rows.map((r) => toMcpLeaveRequest(r, grant))),
  },
  list_notices: { targetType: "Notice", shape: list },
  list_departments: { targetType: "Department", shape: list },
  list_positions: { targetType: "Position", shape: list },
  list_employees: { targetType: "Employee", shape: list },
  request_leave: { targetType: "LeaveRequest", shape: toMcpLeaveRequest },
  decide_leave: { targetType: "LeaveRequest", shape: toMcpLeaveRequest },
};

const WRITE_TOOLS: readonly McpToolName[] = MCP_WRITE_TOOLS;

/** Whether the tool changes data (ADR-0010 section 6: request_leave, decide_leave). */
export function isWriteTool(name: McpToolName): boolean {
  return WRITE_TOOLS.includes(name);
}

type Id = number | string;

function idsOf(data: unknown): Id[] {
  if (data && typeof data === "object") {
    if ("items" in data && Array.isArray(data.items)) {
      return data.items.map((i: { id: Id }) => i.id);
    }
    if ("id" in data) return [data.id as Id];
  }
  return [];
}

export function scopeSatisfies(
  have: McpAccessScope,
  need: McpAccessScope,
): boolean {
  return need === "read" || have === "read_write";
}

/** Whether the token's role and scope allow the tool (registration filter). */
export function isToolAllowed(
  policy: McpToolPolicy,
  actor: Pick<Actor, "role">,
  grant: McpTokenGrant,
): boolean {
  return (
    policy.roles.includes(actor.role) &&
    scopeSatisfies(grant.access, policy.access)
  );
}

export const READ_ONLY_TOKEN_MESSAGE = "This token is read-only.";

export interface ToolDefinition<
  N extends McpToolName,
  S extends z.ZodType<McpToolInputs[N]>,
> {
  name: N;
  description: string;
  schema: S;
  /** Calls exactly one service function with the actor; no business logic. */
  handler: (
    actor: Actor,
    input: z.output<S>,
    context: McpToolContext,
  ) => Promise<McpToolServiceOutputs[N]>;
  /** Target ids known from the input, recorded when the call fails. */
  inputTargetIds?: (input: z.output<S>) => Id[];
}

export interface McpTool<N extends McpToolName = McpToolName> {
  name: N;
  description: string;
  policy: McpToolPolicy;
  annotations: { readOnlyHint: boolean };
  schema: z.ZodType<McpToolInputs[N]>;
  isAllowed(actor: Pick<Actor, "role">, grant: McpTokenGrant): boolean;
  call(
    actor: Actor,
    args: unknown,
    context: McpToolContext,
  ): Promise<McpToolResult<N>>;
}

export type McpCallLogger = (entry: Record<string, unknown>) => void;

const defaultCallLogger: McpCallLogger = (entry) => {
  console.log(JSON.stringify(entry));
};

export interface DefineToolDeps {
  audit: McpAuditWriter;
  log?: ErrorLogger;
  callLog?: McpCallLogger;
  now?: () => Date;
}

export function createDefineTool({
  audit,
  log = defaultErrorLogger,
  callLog = defaultCallLogger,
  now = () => new Date(),
}: DefineToolDeps) {
  return function defineTool<
    N extends McpToolName,
    S extends z.ZodType<McpToolInputs[N]>,
  >(definition: ToolDefinition<N, S>): McpTool<N> {
    const knownPolicy: McpToolPolicy | undefined =
      MCP_TOOL_POLICY[definition.name];
    const knownRule = OUTPUT_RULES[definition.name] as
      OutputRule<N> | undefined;
    if (!knownPolicy || !knownRule) {
      throw new Error(
        `defineTool: unknown tool ${JSON.stringify(definition.name)}`,
      );
    }
    const write = isWriteTool(definition.name);
    // Write tools need the read_write scope (ADR-0010 section 4); refuse to
    // define one whose policy would let a read token through.
    if (write && knownPolicy.access !== "read_write") {
      throw new Error(
        `defineTool: write tool ${definition.name} must require read_write`,
      );
    }
    const policy = knownPolicy;
    const rule = knownRule;

    async function call(
      actor: Actor,
      args: unknown,
      context: McpToolContext,
    ): Promise<McpToolResult<N>> {
      const started = now().getTime();
      const requestId = crypto.randomUUID();
      const mcpActor: Actor = { ...actor, source: "MCP" };
      let targetIds: Id[] = [];
      let result: McpToolResult<N>;

      try {
        if (!policy.roles.includes(actor.role)) throw forbiddenError();
        if (!scopeSatisfies(context.grant.access, policy.access)) {
          throw forbiddenError(READ_ONLY_TOKEN_MESSAGE);
        }
        const input = await definition.schema.parseAsync(args ?? {});
        targetIds = definition.inputTargetIds?.(input) ?? [];
        const raw = await definition.handler(mcpActor, input, context);
        const data = rule.shape(raw, context.grant);
        targetIds = idsOf(data);
        result = { ok: true, data };
      } catch (e) {
        const { code, message, fieldErrors } = toAppError(e, log);
        const error: McpToolError = {
          code,
          message,
          ...(fieldErrors ? { fieldErrors } : {}),
        };
        result = { ok: false, error };
      }

      const outcome = result.ok ? "OK" : result.error.code;
      try {
        await audit({
          actorUserId: actor.userId,
          tokenId: context.tokenId,
          tool: definition.name,
          outcome,
          targetType: rule.targetType,
          targetIds: targetIds.slice(0, MCP_AUDIT_MAX_TARGET_IDS),
          targetIdsTruncated: targetIds.length > MCP_AUDIT_MAX_TARGET_IDS,
          at: toIsoInstant(now()),
        });
      } catch (e) {
        log({
          level: "error",
          time: now().toISOString(),
          msg: "MCP tool-call audit write failed",
          requestId,
          tool: definition.name,
          error: e instanceof Error ? { name: e.name, message: e.message } : {},
        });
        // Read tools fail closed: no audit entry, no data. A write has
        // already committed (with its own domain audit entry), so its result
        // is still returned (ADR-0010 section 8).
        if (!write) {
          result = {
            ok: false,
            error: { code: "INTERNAL", message: INTERNAL_ERROR_MESSAGE },
          };
        }
      }

      callLog({
        level: "info",
        time: now().toISOString(),
        msg: "MCP tool call",
        requestId,
        userId: actor.userId,
        tokenId: context.tokenId,
        tool: definition.name,
        outcome: result.ok ? "OK" : result.error.code,
        durationMs: now().getTime() - started,
      });
      return result;
    }

    return {
      name: definition.name,
      description: definition.description,
      policy,
      annotations: { readOnlyHint: policy.access === "read" },
      schema: definition.schema,
      isAllowed: (actor, grant) => isToolAllowed(policy, actor, grant),
      call,
    };
  };
}

export const defineTool = createDefineTool({
  audit: (entry) => writeMcpToolAudit(entry),
});

/**
 * MCP CallToolResult body (step 7): structured content plus the same data as
 * a JSON text block; failures are `isError` results the model can read.
 */
export function toCallToolResult<N extends McpToolName>(
  result: McpToolResult<N>,
) {
  if (result.ok) {
    return {
      content: [{ type: "text" as const, text: JSON.stringify(result.data) }],
      structuredContent: result.data as unknown as Record<string, unknown>,
    };
  }
  return {
    content: [{ type: "text" as const, text: JSON.stringify(result.error) }],
    isError: true as const,
  };
}
