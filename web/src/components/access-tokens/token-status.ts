// Pure helpers for the access token UI (docs/design/mcp-access-tokens.md §3).
// `now` is passed in (from the server render) so server and client agree.

import type { AccessTokenSummary } from "@/contracts/mcp";

import { formatInstant } from "../date-format";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The request time a server page renders the token list at. Passed down as
 * `now` so pills, counter and cap agree between server and client render.
 */
export function requestTime(): number {
  return Date.now();
}

/** Status pills turn to a warning when this many days or fewer remain. */
export const EXPIRY_WARNING_DAYS = 7;

export type TokenStatusTone = "success" | "warning" | "neutral";

export interface TokenStatus {
  active: boolean;
  label: string;
  tone: TokenStatusTone;
}

type StatusInput = Pick<AccessTokenSummary, "expiresAt" | "revokedAt">;

/** Neither revoked nor expired. */
export function isActiveToken(token: StatusInput, now: number): boolean {
  return token.revokedAt === null && Date.parse(token.expiresAt) > now;
}

/** Revoked wins over Expired (§3, Status column). */
export function tokenStatus(token: StatusInput, now: number): TokenStatus {
  if (token.revokedAt !== null) {
    const date = formatInstant(new Date(token.revokedAt), {
      timeZone: "UTC",
      dateOnly: true,
    });
    return { active: false, label: `Revoked ${date}`, tone: "neutral" };
  }
  const left = Date.parse(token.expiresAt) - now;
  if (left <= 0) return { active: false, label: "Expired", tone: "neutral" };
  if (left < DAY_MS) {
    return { active: true, label: "Expires today", tone: "warning" };
  }
  const days = Math.round(left / DAY_MS);
  if (days <= EXPIRY_WARNING_DAYS) {
    return {
      active: true,
      label: `Expires in ${days} ${days === 1 ? "day" : "days"}`,
      tone: "warning",
    };
  }
  return { active: true, label: "Active", tone: "success" };
}

export function countActiveTokens(
  tokens: readonly StatusInput[],
  now: number,
): number {
  return tokens.filter((t) => isActiveToken(t, now)).length;
}

/** When an inactive token stopped working: revoked date, else expiry. */
function endedAt(token: StatusInput): number {
  return Date.parse(token.revokedAt ?? token.expiresAt);
}

/**
 * Active first, soonest expiry first; then expired and revoked, most recent
 * first (§3, Sorting).
 */
export function sortTokens<T extends StatusInput>(
  tokens: readonly T[],
  now: number,
): T[] {
  return [...tokens].sort((a, b) => {
    const aActive = isActiveToken(a, now);
    const bActive = isActiveToken(b, now);
    if (aActive !== bActive) return aActive ? -1 : 1;
    if (aActive) return Date.parse(a.expiresAt) - Date.parse(b.expiresAt);
    return endedAt(b) - endedAt(a);
  });
}

export function accessLabel(access: AccessTokenSummary["grant"]["access"]) {
  return access === "read_write" ? "Read and write" : "Read only";
}

const RELATIVE_UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * DAY_MS],
  ["month", 30 * DAY_MS],
  ["week", 7 * DAY_MS],
  ["day", DAY_MS],
  ["hour", 60 * 60 * 1000],
  ["minute", 60 * 1000],
];

/** "2 hours ago", "just now". English, like the rest of the UI. */
export function formatRelativePast(then: number, now: number): string {
  const elapsed = Math.max(0, now - then);
  for (const [unit, ms] of RELATIVE_UNITS) {
    if (elapsed >= ms) {
      return new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(
        -Math.floor(elapsed / ms),
        unit,
      );
    }
  }
  return "just now";
}
