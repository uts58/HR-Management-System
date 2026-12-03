-- AlterEnum (audit_action is append-only, schema-decisions.md §7)
ALTER TYPE "audit_action" ADD VALUE 'REVOKE';
ALTER TYPE "audit_action" ADD VALUE 'TOOL_CALL';

-- AlterEnum
ALTER TYPE "audit_target_type" ADD VALUE 'ACCESS_TOKEN';
ALTER TYPE "audit_target_type" ADD VALUE 'ORG_SETTINGS';
ALTER TYPE "audit_target_type" ADD VALUE 'MCP_TOOL';

-- AlterTable
ALTER TABLE "audit_logs" ADD COLUMN     "details" JSONB,
ADD COLUMN     "token_id" TEXT;

-- CreateTable
CREATE TABLE "access_tokens" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "scopes" TEXT[],
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "last_used_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "access_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "org_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "mcp_enabled" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" TEXT,

    CONSTRAINT "org_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "access_tokens_token_hash_key" ON "access_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "access_tokens_user_id_revoked_at_idx" ON "access_tokens"("user_id", "revoked_at");

-- CreateIndex
CREATE INDEX "audit_logs_token_id_idx" ON "audit_logs"("token_id");

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_token_id_fkey" FOREIGN KEY ("token_id") REFERENCES "access_tokens"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "access_tokens" ADD CONSTRAINT "access_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_settings" ADD CONSTRAINT "org_settings_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Hand-written (ADR-0010).

-- Exactly one access scope, optionally followed by pii, in that order.
ALTER TABLE "access_tokens" ADD CONSTRAINT "access_tokens_scopes_chk"
  CHECK ("scopes" IS NOT NULL AND "scopes" IN (
    ARRAY['read']::text[],
    ARRAY['read_write']::text[],
    ARRAY['read', 'pii']::text[],
    ARRAY['read_write', 'pii']::text[]
  ));

-- <id> of hrm_pat_<id>_<secret>: 8 lower-case base32 characters.
ALTER TABLE "access_tokens" ADD CONSTRAINT "access_tokens_id_chk"
  CHECK ("id" ~ '^[a-z2-7]{8}$');

-- Hex SHA-256 of the full token.
ALTER TABLE "access_tokens" ADD CONSTRAINT "access_tokens_token_hash_chk"
  CHECK ("token_hash" ~ '^[0-9a-f]{64}$');

ALTER TABLE "access_tokens" ADD CONSTRAINT "access_tokens_name_chk"
  CHECK (char_length("name") BETWEEN 1 AND 100);

-- Expiry is mandatory and at most 90 days after creation.
ALTER TABLE "access_tokens" ADD CONSTRAINT "access_tokens_expiry_chk"
  CHECK ("expires_at" > "created_at"
     AND "expires_at" <= "created_at" + interval '90 days');

-- org_settings holds exactly one row.
ALTER TABLE "org_settings" ADD CONSTRAINT "org_settings_single_row_chk"
  CHECK ("id" = 1);

INSERT INTO "org_settings" ("id", "mcp_enabled") VALUES (1, false);

-- A token id appears only on MCP entries. (The new audit_action values can't
-- be used inside this migration's transaction, so the check uses source.)
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_token_source_chk"
  CHECK ("token_id" IS NULL OR "source" = 'MCP');

ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_details_object_chk"
  CHECK ("details" IS NULL OR jsonb_typeof("details") = 'object');

