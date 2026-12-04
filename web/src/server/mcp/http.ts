import "server-only";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  readRequestBody,
  requestBodyTooLargeMessage,
} from "@modelcontextprotocol/sdk/server/requestBody.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  MCP_HTTP_ERRORS,
  MCP_WRITE_TOOLS,
  type McpHttpError,
  type McpHttpErrorCode,
  type TokenSession,
} from "@/contracts/mcp";
import { env } from "@/env";
import { isAuthError, mcpLimiters, requireBearer } from "../auth-seam";
import { isMcpActive } from "../mcp-access/service";
import { allTools } from "./registry";
import { fromTokenSession, toCallToolResult, type McpTool } from "./tool";

/** Body cap for one POST; v1 tool arguments are tiny. */
export const MCP_MAX_BODY_BYTES = 256 * 1024;

const SERVER_INFO = { name: "hr-management-system", version: "1.0.0" };

interface RateLimiter {
  /** Counts one hit; 0 when allowed, else Retry-After seconds. */
  consume(key: string): number;
}
interface FailureLimiter {
  retryAfterSeconds(key: string): number;
  recordFailure(key: string): void;
}

export interface McpHttpDeps {
  /** Env gate AND in-app switch, read fresh per request (ADR-0010 section 2). */
  isActive: () => Promise<boolean>;
  /** Throws AuthError UNAUTHENTICATED, or FORBIDDEN for mustChangePassword. */
  requireBearer: (headers: Headers) => Promise<TokenSession>;
  /** Every tool; tools/list filters by role and scope, tools/call re-checks. */
  tools: () => readonly McpTool[];
  limiters: {
    requests: RateLimiter;
    writes: RateLimiter;
    bearerFailures: FailureLimiter;
  };
  /** Our own origin; an Origin header, when present, must equal it. */
  allowedOrigin: () => string | null;
}

const WRITE_TOOLS: readonly string[] = MCP_WRITE_TOOLS;

/** Same as an unknown route: no hint that MCP exists. */
function notFound(): Response {
  return new Response("Not Found", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}

function httpError(
  status: number,
  error: McpHttpErrorCode,
  headers: Record<string, string> = {},
): Response {
  const body: McpHttpError = {
    error,
    error_description: MCP_HTTP_ERRORS[error],
  };
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  });
}

const rateLimited = (retryAfter: number) =>
  httpError(429, "rate_limited", { "Retry-After": String(retryAfter) });

/** Caddy overwrites X-Forwarded-For with the TCP peer (ADR-0004). */
function clientIp(headers: Headers): string {
  return headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

/** True when one JSON-RPC message is a write-tool call. */
function isWriteCall(message: unknown): boolean {
  if (typeof message !== "object" || message === null) return false;
  const { method, params } = message as {
    method?: unknown;
    params?: { name?: unknown };
  };
  return (
    method === "tools/call" &&
    typeof params?.name === "string" &&
    WRITE_TOOLS.includes(params.name)
  );
}

/** JSON-RPC error with no id, in the shape the SDK transport uses. */
function jsonRpcError(status: number, code: number, message: string): Response {
  return Response.json(
    { jsonrpc: "2.0", error: { code, message }, id: null },
    { status },
  );
}

type ToolInputSchema = { type: "object"; [key: string]: unknown };
const inputSchemas = new WeakMap<McpTool, ToolInputSchema>();

function inputSchemaOf(tool: McpTool): ToolInputSchema {
  let schema = inputSchemas.get(tool);
  if (!schema) {
    const { $schema: _drop, ...rest } = z.toJSONSchema(tool.schema, {
      io: "input",
      unrepresentable: "any",
    });
    void _drop;
    schema = { ...rest, type: "object" };
    inputSchemas.set(tool, schema);
  }
  return schema;
}

/** One McpServer per request (stateless), exposing tools only. */
function buildServer(
  tokenSession: TokenSession,
  tools: readonly McpTool[],
): McpServer {
  const { actor, context } = fromTokenSession(tokenSession);
  const mcp = new McpServer(SERVER_INFO, { capabilities: { tools: {} } });

  // Handlers go on the wrapped low-level Server: defineTool owns input
  // validation, error mapping and audit, so McpServer.registerTool (whose own
  // validation would answer before our audit runs) is not used.
  mcp.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: tools
      .filter((t) => t.isAllowed(actor, context.grant))
      .map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: inputSchemaOf(t),
        annotations: t.annotations,
      })),
  }));

  mcp.server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = tools.find((t) => t.name === request.params.name);
    if (!tool) {
      throw new McpError(
        ErrorCode.InvalidParams,
        `Unknown tool: ${request.params.name}`,
      );
    }
    // A tool the token can't use is still dispatched: defineTool answers
    // FORBIDDEN as an isError result and audits the attempt (ADR-0010 §4).
    const result = await tool.call(actor, request.params.arguments, context);
    return toCallToolResult(result);
  });

  return mcp;
}

export function createMcpRouteHandlers(deps: McpHttpDeps) {
  async function POST(request: Request): Promise<Response> {
    // 1. Not active (env gate off or switched off in-app).
    if (!(await deps.isActive())) return notFound();

    // 2. Bearer token. An IP with too many failures is refused before the lookup.
    const ip = clientIp(request.headers);
    const blockedFor = deps.limiters.bearerFailures.retryAfterSeconds(ip);
    if (blockedFor > 0) return rateLimited(blockedFor);

    let tokenSession: TokenSession;
    try {
      tokenSession = await deps.requireBearer(request.headers);
    } catch (e) {
      if (!isAuthError(e)) throw e;
      // 3. mustChangePassword is the only FORBIDDEN requireBearer throws.
      if (e.code === "FORBIDDEN") {
        return httpError(403, "password_change_required");
      }
      deps.limiters.bearerFailures.recordFailure(ip);
      return httpError(401, "invalid_token", {
        "WWW-Authenticate": 'Bearer error="invalid_token"',
      });
    }

    // 4. DNS-rebinding guard: a browser-sent Origin must be ours.
    const origin = request.headers.get("origin");
    if (origin !== null && origin !== deps.allowedOrigin()) {
      return httpError(403, "forbidden_origin");
    }

    // 5. Per-token limits: every request, then each write-tool call.
    const { tokenId } = tokenSession;
    const retryAfter = deps.limiters.requests.consume(tokenId);
    if (retryAfter > 0) return rateLimited(retryAfter);

    const body = await readRequestBody(request, MCP_MAX_BODY_BYTES);
    if (body.tooLarge) {
      return jsonRpcError(
        413,
        -32000,
        requestBodyTooLargeMessage(MCP_MAX_BODY_BYTES),
      );
    }
    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(body.text);
    } catch {
      parsedBody = undefined; // the transport answers with a parse error
    }
    // One message per request (ADR-0010 section 9): a batch would carry up to
    // 100 calls past the per-request limit. Protocol 2025-06-18 dropped
    // batching and the SDK client never sends one.
    if (Array.isArray(parsedBody)) {
      return jsonRpcError(
        400,
        -32600,
        "Invalid Request: JSON-RPC batches are not supported",
      );
    }
    if (isWriteCall(parsedBody)) {
      const writeRetry = deps.limiters.writes.consume(tokenId);
      if (writeRetry > 0) return rateLimited(writeRetry);
    }

    // 6. Dispatch through a fresh stateless server and transport.
    const mcp = buildServer(tokenSession, deps.tools());
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await mcp.connect(transport);
    try {
      const replay = new Request(request.url, {
        method: "POST",
        headers: request.headers,
        body: body.text,
      });
      return await transport.handleRequest(
        replay,
        parsedBody === undefined ? undefined : { parsedBody },
      );
    } finally {
      await mcp.close();
    }
  }

  async function methodNotAllowed(): Promise<Response> {
    if (!(await deps.isActive())) return notFound();
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }

  // OPTIONS too, or Next answers it with 204 + Allow even while MCP is off.
  return {
    POST,
    GET: methodNotAllowed,
    DELETE: methodNotAllowed,
    OPTIONS: methodNotAllowed,
  };
}

function ownOrigin(): string | null {
  try {
    return env.BETTER_AUTH_URL ? new URL(env.BETTER_AUTH_URL).origin : null;
  } catch {
    return null;
  }
}

export const { POST, GET, DELETE, OPTIONS } = createMcpRouteHandlers({
  isActive: isMcpActive,
  requireBearer,
  tools: allTools,
  limiters: mcpLimiters,
  allowedOrigin: ownOrigin,
});
