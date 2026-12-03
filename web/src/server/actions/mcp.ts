"use server";

import { Role } from "@/contracts/auth";
import {
  accessTokenIdInputSchema,
  createAccessTokenSchema,
  setMcpEnabledSchema,
} from "@/lib/validation/access-tokens";
import { noInputSchema } from "@/lib/validation/common";
import { defineAction } from "@/server/action";
import { mcpAccessService } from "@/server/mcp-access/service";
import { revalidateApp } from "@/server/revalidate";

// AI assistant access (ADR-0010, docs/design/mcp-access-tokens.md).

export const getMcpStatus = defineAction({
  role: "ANY",
  schema: noInputSchema,
  handler: (actor) => mcpAccessService.getMcpStatus(actor),
});

export const setMcpEnabled = defineAction({
  role: Role.HR_ADMIN,
  schema: setMcpEnabledSchema,
  handler: async (actor, { enabled }) => {
    const status = await mcpAccessService.setMcpEnabled(actor, enabled);
    revalidateApp();
    return status;
  },
});

/** The result carries the secret once; never log or cache it. */
export const createMyAccessToken = defineAction({
  role: "ANY",
  schema: createAccessTokenSchema,
  handler: (actor, input) => mcpAccessService.createMyAccessToken(actor, input),
});

export const listMyAccessTokens = defineAction({
  role: "ANY",
  schema: noInputSchema,
  handler: (actor) => mcpAccessService.listMyAccessTokens(actor),
});

export const revokeMyAccessToken = defineAction({
  role: "ANY",
  schema: accessTokenIdInputSchema,
  handler: async (actor, { id }) => {
    await mcpAccessService.revokeMyAccessToken(actor, id);
    revalidateApp();
  },
});

export const listAllAccessTokens = defineAction({
  role: Role.HR_ADMIN,
  schema: noInputSchema,
  handler: (actor) => mcpAccessService.listAllAccessTokens(actor),
});

export const revokeAnyAccessToken = defineAction({
  role: Role.HR_ADMIN,
  schema: accessTokenIdInputSchema,
  handler: async (actor, { id }) => {
    await mcpAccessService.revokeAnyAccessToken(actor, id);
    revalidateApp();
  },
});
