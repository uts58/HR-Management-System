"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useEffect, useRef } from "react";

import type {
  AccessTokenSummary,
  ActionResult,
  AdminAccessTokenSummary,
  UserId,
  UtcTimestamp,
} from "@/contracts";
import { ConfirmActionDialog } from "@/components/common/confirm-action-dialog";
import { StatusPill } from "@/components/common/status-badges";
import { formatInstant } from "@/components/date-format";
import { LocalTime } from "@/components/local-time";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  revokeAnyAccessToken,
  revokeMyAccessToken,
} from "@/server/actions/mcp";

import { accessLabel, formatRelativePast, tokenStatus } from "./token-status";

const REVOKE_ERRORS: Partial<Record<string, string>> = {
  NOT_FOUND: "This token no longer exists.",
  INTERNAL: "The token couldn't be revoked. Try again.",
};

function LastUsed({ value, now }: { value: UtcTimestamp | null; now: number }) {
  if (value === null) return <span>Never</span>;
  const date = new Date(value);
  return (
    <span>
      <time
        dateTime={value}
        title={`${formatInstant(date, { timeZone: "UTC" })} UTC`}
        aria-hidden="true"
      >
        {formatRelativePast(date.getTime(), now)}
      </time>
      <span className="sr-only">
        <LocalTime value={value} />
      </span>
    </span>
  );
}

function firstName(displayName: string) {
  return displayName.trim().split(/\s+/)[0] || displayName;
}

type Variant =
  | { kind: "own"; tokens: AccessTokenSummary[] }
  | {
      kind: "admin";
      tokens: AdminAccessTokenSummary[];
      currentUserId: UserId;
    };

/**
 * Token list for /profile/access-tokens (W1) and /settings/ai-access (W6).
 * Rows arrive sorted; `now` comes from the server render.
 */
export function AccessTokenTable({
  now,
  caption,
  focusAfterRevoke,
  ...variant
}: Variant & {
  now: number;
  caption: string;
  /** CSS selector focused when no active row is left after a revoke. */
  focusAfterRevoke?: string;
}) {
  const router = useRouter();
  const containerRef = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  const admin = variant.kind === "admin";
  const tokens: (AccessTokenSummary | AdminAccessTokenSummary)[] =
    variant.tokens;

  // After a revoke the trigger row loses its button: move focus to the next
  // active row's Revoke button, or to the fallback (W4).
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    const next =
      containerRef.current?.querySelector<HTMLElement>(
        "[data-revoke-cell] button",
      ) ??
      (focusAfterRevoke
        ? document.querySelector<HTMLElement>(focusAfterRevoke)
        : null);
    next?.focus();
  }, [variant.tokens, focusAfterRevoke]);

  async function revoke(
    token: AccessTokenSummary,
  ): Promise<ActionResult<void>> {
    const result = admin
      ? await revokeAnyAccessToken({ id: token.id })
      : await revokeMyAccessToken({ id: token.id });
    if (result.ok) return result;
    if (result.error.code === "NOT_FOUND") router.refresh();
    const message = REVOKE_ERRORS[result.error.code] ?? result.error.message;
    return { ok: false, error: { ...result.error, message } };
  }

  return (
    <div ref={containerRef}>
      <Table>
        <TableCaption className="sr-only">{caption}</TableCaption>
        <TableHeader>
          <TableRow>
            {admin && <TableHead scope="col">Owner</TableHead>}
            <TableHead scope="col">Name</TableHead>
            <TableHead scope="col">Token</TableHead>
            <TableHead scope="col">Access</TableHead>
            <TableHead scope="col">Created</TableHead>
            <TableHead scope="col">Last used</TableHead>
            <TableHead scope="col">Expires</TableHead>
            <TableHead scope="col">Status</TableHead>
            <TableHead scope="col">
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tokens.map((token) => {
            const status = tokenStatus(token, now);
            const owner = "owner" in token ? token.owner : null;
            const own =
              !owner ||
              (variant.kind === "admin" &&
                owner.userId === variant.currentUserId);
            return (
              <TableRow key={token.id}>
                {owner && (
                  <TableCell>
                    <div className="flex flex-col">
                      {owner.employee ? (
                        <Link
                          href={`/employees/${owner.employee.id}`}
                          className="font-medium underline-offset-4 hover:underline"
                        >
                          {owner.displayName}
                        </Link>
                      ) : (
                        <span className="font-medium">{owner.displayName}</span>
                      )}
                      <span className="text-xs text-muted-foreground">
                        {owner.username}
                      </span>
                    </div>
                  </TableCell>
                )}
                <TableCell className="max-w-48">
                  <span className="block truncate" title={token.name}>
                    {token.name}
                  </span>
                </TableCell>
                <TableCell>
                  <code className="font-mono text-xs">
                    {token.displayPrefix}
                  </code>
                </TableCell>
                <TableCell>
                  <div className="flex flex-col items-start gap-1">
                    <span>{accessLabel(token.grant.access)}</span>
                    {token.grant.pii && (
                      <StatusPill tone="warning">Personal details</StatusPill>
                    )}
                  </div>
                </TableCell>
                <TableCell>
                  <LocalTime value={token.createdAt} dateOnly />
                </TableCell>
                <TableCell>
                  <LastUsed value={token.lastUsedAt} now={now} />
                </TableCell>
                <TableCell>
                  <LocalTime value={token.expiresAt} dateOnly />
                </TableCell>
                <TableCell>
                  <StatusPill tone={status.tone}>{status.label}</StatusPill>
                </TableCell>
                <TableCell className="text-right">
                  {status.active && (
                    <span data-revoke-cell>
                      <ConfirmActionDialog
                        triggerLabel="Revoke"
                        triggerAriaLabel={
                          own
                            ? `Revoke token ${token.name}`
                            : `Revoke ${owner!.displayName}'s token ${token.name}`
                        }
                        title={
                          own
                            ? `Revoke "${token.name}"?`
                            : `Revoke ${owner!.displayName}'s token "${token.name}"?`
                        }
                        description={
                          own ? (
                            <p>
                              Any assistant using this token loses access
                              straight away. This can&apos;t be undone;
                              you&apos;d need to create a new token.
                            </p>
                          ) : (
                            <p>
                              Any assistant using it loses access straight away.{" "}
                              {firstName(owner!.displayName)} can create a new
                              one. This is recorded in the audit log.
                            </p>
                          )
                        }
                        confirmLabel="Revoke token"
                        pendingLabel="Revoking…"
                        destructive
                        successMessage="Token revoked"
                        onConfirm={() => revoke(token)}
                        onSuccess={() => {
                          refocus.current = true;
                          router.refresh();
                        }}
                      />
                    </span>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
