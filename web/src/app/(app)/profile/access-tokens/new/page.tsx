import { ArrowLeftIcon } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Role, requireSession } from "@/auth";
import {
  ACCESS_TOKEN_EXPIRY_DAYS,
  MAX_ACTIVE_ACCESS_TOKENS,
  MCP_ENDPOINT_PATH,
} from "@/contracts/mcp";
import { McpOffAlert } from "@/components/access-tokens/mcp-off-alert";
import {
  countActiveTokens,
  requestTime,
} from "@/components/access-tokens/token-status";
import { PageHeader } from "@/components/common/page-header";
import { formatInstant } from "@/components/date-format";
import { ButtonLink } from "@/components/ui/button";
import { env } from "@/env";
import { toActor } from "@/server/action";
import { mcpAccessService } from "@/server/mcp-access/service";

import { CreateTokenClient } from "./create-token-client";

export const metadata: Metadata = { title: "Create access token" };

const DAY_MS = 24 * 60 * 60 * 1000;

export default async function CreateAccessTokenPage() {
  const session = await requireSession({ onFail: "redirect" });
  const actor = toActor(session);
  const status = await mcpAccessService.getMcpStatus(actor);
  if (!status.available) notFound();
  const hrAdmin = session.user.role === Role.HR_ADMIN;

  if (!status.enabled) {
    return (
      <div className="mx-auto w-full max-w-lg">
        <PageHeader
          title="Create access token"
          breadcrumbs={[
            { label: "Dashboard", href: "/dashboard" },
            { label: "My profile", href: "/profile" },
            { label: "AI assistant access", href: "/profile/access-tokens" },
            { label: "Create token" },
          ]}
        />
        <McpOffAlert hrAdmin={hrAdmin} />
        <ButtonLink variant="outline" href="/profile/access-tokens">
          <ArrowLeftIcon aria-hidden="true" />
          Back to AI assistant access
        </ButtonLink>
      </div>
    );
  }

  const tokens = await mcpAccessService.listMyAccessTokens(actor);
  const now = requestTime();
  const atCap = countActiveTokens(tokens, now) >= MAX_ACTIVE_ACCESS_TOKENS;
  const expiryOptions = ACCESS_TOKEN_EXPIRY_DAYS.map((days) => ({
    value: days,
    label: `${days} days (${formatInstant(new Date(now + days * DAY_MS), {
      timeZone: "UTC",
      dateOnly: true,
    })})`,
  }));

  return (
    <CreateTokenClient
      hrAdmin={hrAdmin}
      atCap={atCap}
      expiryOptions={expiryOptions}
      endpoint={new URL(MCP_ENDPOINT_PATH, env.BETTER_AUTH_URL).toString()}
    />
  );
}
