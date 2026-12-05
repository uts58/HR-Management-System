-- AlterEnum (audit_action is append-only, schema-decisions.md §7)
ALTER TYPE "audit_action" ADD VALUE 'IMPORT';
ALTER TYPE "audit_action" ADD VALUE 'EXPORT';

-- AlterEnum
ALTER TYPE "audit_target_type" ADD VALUE 'DATASET';

-- Hand-written (ADR-0012): nothing else changes. IMPORT and EXPORT entries
-- keep changes = {} and put their summary in details. The append-only
-- trigger from 20261202000000_audit_log is untouched.
