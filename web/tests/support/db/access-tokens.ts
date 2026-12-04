import { createHash, randomBytes } from "node:crypto";
import pg from "pg";

import { DATABASE_URL } from "../env";
import { assertTestDatabase } from "./reset";

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

function tokenId(): string {
  return Array.from(randomBytes(8), (b) => BASE32[b % 32]).join("");
}

/**
 * Tops a user's active (unrevoked, unexpired) access tokens up to `count`
 * with read-only rows that have no usable secret. Faster and more
 * deterministic than creating them through the UI one by one.
 */
export async function topUpActiveAccessTokens(
  username: string,
  count: number,
  namePrefix: string,
): Promise<void> {
  assertTestDatabase(DATABASE_URL);
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query<{ id: string; active: number }>(
      `SELECT u.id,
              (SELECT count(*)::int FROM access_tokens t
                WHERE t.user_id = u.id AND t.revoked_at IS NULL
                  AND t.expires_at > now()) AS active
         FROM users u WHERE u.username = $1`,
      [username],
    );
    const user = rows[0];
    if (!user) throw new Error(`No user ${username}`);
    for (let i = user.active; i < count; i++) {
      await client.query(
        `INSERT INTO access_tokens (id, user_id, name, token_hash, scopes, created_at, expires_at)
         VALUES ($1, $2, $3, $4, ARRAY['read'], now(), now() + interval '30 days')`,
        [
          tokenId(),
          user.id,
          `${namePrefix} ${i + 1}`,
          createHash("sha256").update(randomBytes(32)).digest("hex"),
        ],
      );
    }
  } finally {
    await client.end();
  }
}

/** Revokes every token a user has, so a spec starts with none active. */
export async function revokeAllAccessTokens(username: string): Promise<void> {
  assertTestDatabase(DATABASE_URL);
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `UPDATE access_tokens SET revoked_at = now()
        WHERE revoked_at IS NULL
          AND user_id = (SELECT id FROM users WHERE username = $1)`,
      [username],
    );
  } finally {
    await client.end();
  }
}
