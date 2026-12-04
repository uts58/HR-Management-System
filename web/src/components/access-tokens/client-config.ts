/** Server name used in client snippets (docs/design/mcp-access-tokens.md §7). */
export const MCP_SERVER_NAME = "hr-system";

// Needs no quoting at all in POSIX shells, PowerShell or cmd.exe.
const BARE_SAFE = /^[A-Za-z0-9_\-.:/~]+$/;
// Needs no escaping inside double quotes in those shells. Token secrets are
// base64url, so a bearer header always matches.
const DOUBLE_QUOTE_SAFE = /^[A-Za-z0-9 _\-.:/@=+,%~?&#]*$/;

/**
 * Quotes one shell argument: double quotes when that is safe in every common
 * shell (as in Claude Code's own examples), otherwise POSIX single quotes.
 */
export function shellQuote(value: string): string {
  if (DOUBLE_QUOTE_SAFE.test(value)) return `"${value}"`;
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function shellArg(value: string): string {
  return BARE_SAFE.test(value) ? value : shellQuote(value);
}

/**
 * One-line `claude mcp add` command in the shape documented at
 * https://code.claude.com/docs/en/mcp ("Example with Bearer token"). Kept on
 * one line so it pastes into any terminal, PowerShell included.
 */
export function claudeCodeCommand(endpoint: string, secret: string): string {
  return [
    "claude mcp add --transport http",
    MCP_SERVER_NAME,
    shellArg(endpoint),
    "--header",
    shellQuote(`Authorization: Bearer ${secret}`),
  ].join(" ");
}
