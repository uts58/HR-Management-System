// ADR-0010: the MCP endpoint. Bearer-only; everything lives in server/mcp.
export { DELETE, GET, OPTIONS, POST } from "@/server/mcp/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
