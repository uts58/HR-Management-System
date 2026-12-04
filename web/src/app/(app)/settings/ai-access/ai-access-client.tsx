"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import type { AdminAccessTokenSummary, UserId } from "@/contracts";
import { AccessTokenTable } from "@/components/access-tokens/token-table";
import { isActiveToken } from "@/components/access-tokens/token-status";
import { ConfirmActionDialog } from "@/components/common/confirm-action-dialog";
import { EmptyState } from "@/components/common/empty-state";
import { StatusPill } from "@/components/common/status-badges";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { setMcpEnabled } from "@/server/actions/mcp";

const SETTING_FAILED = "The setting couldn't be changed. Try again.";

/** W7: the in-app switch. Every change is confirmed and audited server-side. */
export function McpSwitchCard({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const next = !enabled;

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <CardTitle>
            <h2>Organisation access</h2>
          </CardTitle>
          <StatusPill tone={enabled ? "success" : "neutral"}>
            {enabled ? "On" : "Off"}
          </StatusPill>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <p className="max-w-prose text-sm">
            {enabled
              ? "AI assistant access is turned on. People can create tokens under My profile and connect assistants."
              : "AI assistant access is turned off. No one can connect an assistant or create tokens. Existing tokens are kept."}
          </p>
          <ConfirmActionDialog
            triggerLabel={enabled ? "Turn off" : "Turn on"}
            triggerVariant={enabled ? "destructive" : "default"}
            triggerSize="default"
            title={
              enabled
                ? "Turn off AI assistant access?"
                : "Turn on AI assistant access?"
            }
            description={
              <p>
                {enabled
                  ? "Every assistant loses access straight away and no one can create new tokens. Tokens aren't revoked: they work again if you turn this back on, unless they've expired. To cut off a token for good, revoke it below."
                  : "Everyone in your organisation will be able to connect AI assistants to their HR account. Data those assistants read leaves your network and is handled by the assistant's provider under their terms. Existing unexpired tokens start working again."}
              </p>
            }
            confirmLabel={enabled ? "Turn off" : "Turn on"}
            pendingLabel={enabled ? "Turning off…" : "Turning on…"}
            destructive={enabled}
            successMessage={
              enabled
                ? "AI assistant access turned off"
                : "AI assistant access turned on"
            }
            onConfirm={async () => {
              const result = await setMcpEnabled({ enabled: next });
              if (result.ok || result.error.code !== "INTERNAL") return result;
              return {
                ok: false,
                error: { ...result.error, message: SETTING_FAILED },
              };
            }}
            onSuccess={() => router.refresh()}
          />
        </div>
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">What turning it on means</h3>
          <ul className="ml-4 list-disc text-sm text-muted-foreground">
            <li>
              Each person can create their own access token and connect an AI
              assistant.
            </li>
            <li>An assistant can see and do only what that person can.</li>
            <li>
              Data the assistant reads is sent to the company that runs it and
              leaves your network. Personal details are only shared if the
              person ticks &quot;Include personal details&quot; on their token.
            </li>
            <li>Every change to this setting is recorded in the audit log.</li>
          </ul>
        </div>
      </CardContent>
    </Card>
  );
}

type Show = "active" | "all";

const FILTER_ID = "all-tokens-filter";

/** W6: every user's tokens, with revoke. Filtering is client-side. */
export function AllTokens({
  tokens,
  now,
  currentUserId,
}: {
  tokens: AdminAccessTokenSummary[];
  now: number;
  currentUserId: UserId;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [show, setShow] = useState<Show>("active");

  const q = query.trim().toLowerCase();
  const rows = tokens.filter(
    (t) =>
      (show === "all" || isActiveToken(t, now)) &&
      (!q ||
        [t.name, t.owner.displayName, t.owner.username].some((v) =>
          v.toLowerCase().includes(q),
        )),
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>All access tokens</h2>
        </CardTitle>
        <CardDescription>
          Everyone&apos;s tokens, including yours. You can revoke any of them;
          you can&apos;t see or create token values.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="flex flex-1 flex-col gap-1.5">
            <Label htmlFor={FILTER_ID}>Filter by owner or token name</Label>
            <Input
              id={FILTER_ID}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-show`}>Show</Label>
            <NativeSelect
              id={`${id}-show`}
              value={show}
              onChange={(e) => setShow(e.target.value as Show)}
            >
              <NativeSelectOption value="active">Active</NativeSelectOption>
              <NativeSelectOption value="all">All</NativeSelectOption>
            </NativeSelect>
          </div>
        </div>
        {rows.length > 0 ? (
          <AccessTokenTable
            kind="admin"
            tokens={rows}
            currentUserId={currentUserId}
            now={now}
            caption="All access tokens"
            focusAfterRevoke={`#${FILTER_ID}`}
          />
        ) : (
          <EmptyState
            title={
              tokens.length === 0
                ? "No one has created an access token yet."
                : q
                  ? "No tokens match this filter."
                  : show === "active"
                    ? "No active tokens."
                    : "No one has created an access token yet."
            }
          />
        )}
      </CardContent>
    </Card>
  );
}
