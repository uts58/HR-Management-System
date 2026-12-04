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

type Owner = AdminAccessTokenSummary["owner"];

function OwnerName({ owner }: { owner: Owner }) {
  return (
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
      <span className="text-xs text-muted-foreground">{owner.username}</span>
    </div>
  );
}

function Access({ token }: { token: AccessTokenSummary }) {
  return (
    <div className="flex flex-col items-start gap-1">
      <span>{accessLabel(token.grant.access)}</span>
      {token.grant.pii && (
        <StatusPill tone="warning">Personal details</StatusPill>
      )}
    </div>
  );
}

function RevokeButton({
  token,
  owner,
  own,
  onRevoke,
  onRevoked,
}: {
  token: AccessTokenSummary;
  owner: Owner | null;
  own: boolean;
  onRevoke: (token: AccessTokenSummary) => Promise<ActionResult<void>>;
  onRevoked: () => void;
}) {
  return (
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
            Any assistant using this token loses access straight away. This
            can&apos;t be undone; you&apos;d need to create a new token.
          </p>
        ) : (
          <p>
            Any assistant using it loses access straight away.{" "}
            {firstName(owner!.displayName)} can create a new one. This is
            recorded in the audit log.
          </p>
        )
      }
      confirmLabel="Revoke token"
      pendingLabel="Revoking…"
      destructive
      successMessage="Token revoked"
      onConfirm={() => onRevoke(token)}
      onSuccess={onRevoked}
    />
  );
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
 * A table from `md` up; stacked cards below it (§8, mobile). Rows arrive
 * sorted; `now` comes from the server render.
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
  // Card names sit under the page <h1> on W1 and under the card <h2> on W6.
  const CardHeading = admin ? "h3" : "h2";

  // After a revoke the trigger loses its button: move focus to the next
  // active token's Revoke button in the visible layout, or to the fallback
  // (W4).
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    const buttons = Array.from(
      containerRef.current?.querySelectorAll<HTMLElement>(
        "[data-revoke-cell] button",
      ) ?? [],
    );
    const next =
      buttons.find((b) => b.getClientRects().length > 0) ??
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

  function onRevoked() {
    refocus.current = true;
    router.refresh();
  }

  const items = tokens.map((token) => {
    const owner = "owner" in token ? token.owner : null;
    return {
      token,
      owner,
      status: tokenStatus(token, now),
      own:
        !owner ||
        (variant.kind === "admin" && owner.userId === variant.currentUserId),
    };
  });

  return (
    <div ref={containerRef}>
      <div className="hidden md:block">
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
            {items.map(({ token, owner, status, own }) => (
              <TableRow key={token.id}>
                {owner && (
                  <TableCell>
                    <OwnerName owner={owner} />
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
                  <Access token={token} />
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
                      <RevokeButton
                        token={token}
                        owner={owner}
                        own={own}
                        onRevoke={revoke}
                        onRevoked={onRevoked}
                      />
                    </span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <ul
        aria-label={caption}
        className="flex flex-col gap-3 md:hidden"
        data-testid="token-cards"
      >
        {items.map(({ token, owner, status, own }) => (
          <li
            key={token.id}
            className="flex flex-col gap-3 rounded-lg border p-3 text-sm"
          >
            {owner && <OwnerName owner={owner} />}
            <div className="flex items-start justify-between gap-2">
              <CardHeading className="min-w-0 font-medium break-words">
                {token.name}
              </CardHeading>
              <StatusPill tone={status.tone}>{status.label}</StatusPill>
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
              <dt className="text-muted-foreground">Token</dt>
              <dd>
                <code className="font-mono text-xs break-all">
                  {token.displayPrefix}
                </code>
              </dd>
              <dt className="text-muted-foreground">Access</dt>
              <dd>
                <Access token={token} />
              </dd>
              <dt className="text-muted-foreground">Created</dt>
              <dd>
                <LocalTime value={token.createdAt} dateOnly />
              </dd>
              <dt className="text-muted-foreground">Last used</dt>
              <dd>
                <LastUsed value={token.lastUsedAt} now={now} />
              </dd>
              <dt className="text-muted-foreground">Expires</dt>
              <dd>
                <LocalTime value={token.expiresAt} dateOnly />
              </dd>
            </dl>
            {status.active && (
              <div data-revoke-cell className="[&_button]:w-full">
                <RevokeButton
                  token={token}
                  owner={owner}
                  own={own}
                  onRevoke={revoke}
                  onRevoked={onRevoked}
                />
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
