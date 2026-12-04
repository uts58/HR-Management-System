import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Role, requireRole } from "@/auth";
import {
  requestTime,
  sortTokens,
} from "@/components/access-tokens/token-status";
import { PageHeader } from "@/components/common/page-header";
import { toActor } from "@/server/action";
import { mcpAccessService } from "@/server/mcp-access/service";

import { AllTokens, McpSwitchCard } from "./ai-access-client";

export const metadata: Metadata = { title: "AI assistant access" };

export default async function AiAccessSettingsPage() {
  const session = await requireRole(Role.HR_ADMIN, { onFail: "redirect" });
  const actor = toActor(session);
  const status = await mcpAccessService.getMcpStatus(actor);
  if (!status.available) notFound();

  const list = await mcpAccessService.listAllAccessTokens(actor);
  const now = requestTime();

  return (
    <>
      <PageHeader
        title="AI assistant access"
        breadcrumbs={[{ label: "Settings" }, { label: "AI assistant access" }]}
      />
      <div className="flex flex-col gap-6">
        <McpSwitchCard enabled={status.enabled} />
        <AllTokens
          tokens={sortTokens(list, now)}
          now={now}
          currentUserId={actor.userId}
        />
      </div>
    </>
  );
}
