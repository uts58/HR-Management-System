import { KeyRoundIcon, PlusIcon } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Role, requireSession } from "@/auth";
import {
  INACTIVE_ACCESS_TOKEN_LIST_DAYS,
  MAX_ACTIVE_ACCESS_TOKENS,
} from "@/contracts/mcp";
import { McpOffAlert } from "@/components/access-tokens/mcp-off-alert";
import { AccessTokenTable } from "@/components/access-tokens/token-table";
import {
  countActiveTokens,
  requestTime,
  sortTokens,
} from "@/components/access-tokens/token-status";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { Button, ButtonLink } from "@/components/ui/button";
import { toActor } from "@/server/action";
import { mcpAccessService } from "@/server/mcp-access/service";

export const metadata: Metadata = { title: "AI assistant access" };

const CREATE_ID = "create-token-button";
const CAP_ID = "token-cap";

export default async function AccessTokensPage() {
  const session = await requireSession({ onFail: "redirect" });
  const actor = toActor(session);
  const status = await mcpAccessService.getMcpStatus(actor);
  if (!status.available) notFound();

  const list = await mcpAccessService.listMyAccessTokens(actor);
  const now = requestTime();
  const tokens = sortTokens(list, now);
  const active = countActiveTokens(tokens, now);
  const atCap = active >= MAX_ACTIVE_ACCESS_TOKENS;

  const createButton = !status.enabled ? null : atCap ? (
    <Button
      id={CREATE_ID}
      disabled
      focusableWhenDisabled
      aria-describedby={CAP_ID}
    >
      <PlusIcon aria-hidden="true" />
      Create token
    </Button>
  ) : (
    <ButtonLink id={CREATE_ID} href="/profile/access-tokens/new">
      <PlusIcon aria-hidden="true" />
      Create token
    </ButtonLink>
  );

  return (
    <>
      <PageHeader
        title="AI assistant access"
        description="Connect an AI assistant to the HR system using a personal access token. The assistant can see and do only what you can."
        breadcrumbs={[
          { label: "Dashboard", href: "/dashboard" },
          { label: "My profile", href: "/profile" },
          { label: "AI assistant access" },
        ]}
        actions={createButton}
      />
      {!status.enabled && (
        <McpOffAlert hrAdmin={session.user.role === Role.HR_ADMIN} />
      )}
      <p
        id={CAP_ID}
        className="mb-4 text-sm text-muted-foreground"
        data-testid="token-counter"
      >
        {atCap
          ? `${active} of ${MAX_ACTIVE_ACCESS_TOKENS} active tokens. Revoke one to create another.`
          : `${active} of ${MAX_ACTIVE_ACCESS_TOKENS} active tokens`}
      </p>
      {tokens.length > 0 ? (
        <>
          <AccessTokenTable
            kind="own"
            tokens={tokens}
            now={now}
            caption="Your access tokens"
            focusAfterRevoke={`#${CREATE_ID}`}
          />
          <p className="mt-4 text-sm text-muted-foreground">
            Tokens expire automatically. Revoke any token you no longer use.
            Revoked and expired tokens are listed for{" "}
            {INACTIVE_ACCESS_TOKEN_LIST_DAYS} days.
          </p>
        </>
      ) : status.enabled ? (
        <EmptyState
          icon={KeyRoundIcon}
          title="No access tokens yet"
          description="Create a token to connect an AI assistant, such as Claude Code, to your HR account."
          action={
            <ButtonLink href="/profile/access-tokens/new">
              Create token
            </ButtonLink>
          }
        />
      ) : null}
    </>
  );
}
