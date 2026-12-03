import "server-only";

import { Role } from "@/contracts/auth";
import type { Actor } from "@/contracts/common";
import type {
  AccessTokenApi,
  McpAccessService,
  McpStatus,
} from "@/contracts/mcp";
import { isMcpEnvEnabled } from "@/env";
import { recordAudit } from "../audit/record";
import { accessTokens } from "../auth-seam";
import { db, type Tx } from "../db";
import { forbiddenError } from "../errors-core";
import { assertRole } from "../shared";

const SETTINGS_ID = 1;

export const MCP_OFF_MESSAGE =
  "AI assistant access is turned off for your organisation.";
export const MCP_UNAVAILABLE_MESSAGE =
  "AI assistant access is not available on this server.";

/** The in-app switch. A missing row (e.g. after a test reset) means off. */
async function readMcpEnabled(client: Pick<Tx, "orgSettings">) {
  const row = await client.orgSettings.findUnique({
    where: { id: SETTINGS_ID },
    select: { mcpEnabled: true },
  });
  return row?.mcpEnabled ?? false;
}

export interface McpAccessDeps {
  /** The env hard gate (`MCP_ENABLED`). */
  envEnabled: () => boolean;
  tokens: AccessTokenApi;
}

export function createMcpAccessService(deps: McpAccessDeps) {
  async function status(): Promise<McpStatus> {
    const available = deps.envEnabled();
    // While the env gate is off the switch has no effect, so skip the read.
    const enabled = available ? await readMcpEnabled(db) : false;
    return { available, enabled, active: available && enabled };
  }

  async function requireActive(): Promise<void> {
    const s = await status();
    if (!s.available) throw forbiddenError(MCP_UNAVAILABLE_MESSAGE);
    if (!s.enabled) throw forbiddenError(MCP_OFF_MESSAGE);
  }

  /**
   * Effective MCP state for /api/mcp: env gate AND in-app switch, read fresh
   * on every call (one primary-key read).
   */
  async function isMcpActive(): Promise<boolean> {
    return (await status()).active;
  }

  const service: McpAccessService = {
    async getMcpStatus(actor: Actor) {
      void actor;
      return status();
    },

    async setMcpEnabled(actor, enabled) {
      assertRole(actor, Role.HR_ADMIN);
      if (!deps.envEnabled()) throw forbiddenError(MCP_UNAVAILABLE_MESSAGE);
      await db.$transaction(async (tx) => {
        // Lock the row so concurrent toggles audit the real before value.
        const rows = await tx.$queryRaw<{ mcp_enabled: boolean }[]>`
          SELECT mcp_enabled FROM org_settings WHERE id = ${SETTINGS_ID} FOR UPDATE`;
        const before = rows[0]?.mcp_enabled ?? false;
        await tx.orgSettings.upsert({
          where: { id: SETTINGS_ID },
          create: {
            id: SETTINGS_ID,
            mcpEnabled: enabled,
            updatedById: actor.userId,
          },
          update: { mcpEnabled: enabled, updatedById: actor.userId },
        });
        await recordAudit(tx, {
          actor,
          action: "UPDATE",
          target: { type: "ORG_SETTINGS", id: SETTINGS_ID },
          before: { mcpEnabled: before },
          after: { mcpEnabled: enabled },
        });
      });
      return status();
    },

    async createMyAccessToken(actor, input) {
      await requireActive();
      return deps.tokens.createAccessToken(actor.userId, input);
    },

    async listMyAccessTokens(actor) {
      return deps.tokens.listAccessTokens(actor.userId);
    },

    async revokeMyAccessToken(actor, id) {
      await deps.tokens.revokeAccessToken(actor.userId, id);
    },

    async listAllAccessTokens(actor) {
      assertRole(actor, Role.HR_ADMIN);
      return deps.tokens.listAllAccessTokens();
    },

    async revokeAnyAccessToken(actor, id) {
      assertRole(actor, Role.HR_ADMIN);
      await db.$transaction(async (tx) => {
        const { alreadyRevoked } = await deps.tokens.revokeAccessTokenById(
          tx,
          id,
        );
        if (alreadyRevoked) return;
        const row = await tx.accessToken.findUniqueOrThrow({
          where: { id },
          select: { revokedAt: true },
        });
        await recordAudit(tx, {
          actor,
          action: "REVOKE",
          target: { type: "ACCESS_TOKEN", id },
          before: { revokedAt: null },
          after: { revokedAt: row.revokedAt },
        });
      });
    },
  };

  return { service, isMcpActive };
}

const live = createMcpAccessService({
  envEnabled: isMcpEnvEnabled,
  tokens: accessTokens,
});

export const mcpAccessService: McpAccessService = live.service;

/** For /api/mcp: true only when the env gate and the in-app switch are on. */
export const isMcpActive: () => Promise<boolean> = live.isMcpActive;
