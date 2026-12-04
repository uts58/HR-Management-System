import { describe, expect, it } from "vitest";

import type { UtcTimestamp } from "@/contracts";

import {
  countActiveTokens,
  formatRelativePast,
  sortTokens,
  tokenStatus,
} from "./token-status";

const NOW = Date.parse("2026-12-03T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString() as UtcTimestamp;

const token = (
  id: string,
  expiresIn: number,
  revokedAgo: number | null = null,
) => ({
  id,
  expiresAt: iso(NOW + expiresIn),
  revokedAt: revokedAgo === null ? null : iso(NOW - revokedAgo),
});

describe("tokenStatus", () => {
  it("is Active with more than 7 days left", () => {
    expect(tokenStatus(token("a", 30 * DAY), NOW)).toEqual({
      active: true,
      label: "Active",
      tone: "success",
    });
  });

  it("warns with 7 days or fewer left", () => {
    expect(tokenStatus(token("a", 7 * DAY), NOW).label).toBe(
      "Expires in 7 days",
    );
    expect(tokenStatus(token("a", DAY + 1000), NOW).label).toBe(
      "Expires in 1 day",
    );
    expect(tokenStatus(token("a", 2 * 60 * 60 * 1000), NOW)).toEqual({
      active: true,
      label: "Expires today",
      tone: "warning",
    });
  });

  it("is Expired at or after the expiry", () => {
    expect(tokenStatus(token("a", 0), NOW)).toEqual({
      active: false,
      label: "Expired",
      tone: "neutral",
    });
  });

  it("Revoked wins over Expired and shows the date", () => {
    expect(tokenStatus(token("a", -DAY, 2 * DAY), NOW)).toEqual({
      active: false,
      label: "Revoked 1 Dec 2026",
      tone: "neutral",
    });
  });
});

describe("countActiveTokens", () => {
  it("counts rows that are neither revoked nor expired", () => {
    const list = [token("a", DAY), token("b", -DAY), token("c", DAY, DAY)];
    expect(countActiveTokens(list, NOW)).toBe(1);
  });
});

describe("sortTokens", () => {
  it("puts active first by soonest expiry, then inactive most recent first", () => {
    const list = [
      token("expired-old", -10 * DAY),
      token("active-late", 80 * DAY),
      token("revoked-recent", 50 * DAY, DAY),
      token("active-soon", 2 * DAY),
      token("expired-recent", -2 * DAY),
    ];
    expect(sortTokens(list, NOW).map((t) => t.id)).toEqual([
      "active-soon",
      "active-late",
      "revoked-recent",
      "expired-recent",
      "expired-old",
    ]);
  });
});

describe("formatRelativePast", () => {
  it("uses the largest whole unit", () => {
    expect(formatRelativePast(NOW - 2 * 60 * 60 * 1000 - 5, NOW)).toBe(
      "2 hours ago",
    );
    expect(formatRelativePast(NOW - DAY, NOW)).toBe("yesterday");
    expect(formatRelativePast(NOW - 10 * 1000, NOW)).toBe("just now");
  });
});
