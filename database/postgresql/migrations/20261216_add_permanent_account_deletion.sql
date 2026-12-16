-- ============================================================
-- Chule Digital — Local PostgreSQL Migration
-- Permanent Account Deletion (Audit-Preserving Tombstone & PII Scrubbing)
-- Target DB: chule_digital_local
-- ============================================================

\set ON_ERROR_STOP on

BEGIN;

DO $$
BEGIN
    IF current_database() <> 'chule_digital_local' THEN
        RAISE EXCEPTION 'Wrong database: %. Expected chule_digital_local', current_database();
    END IF;
END
$$;

-- 1. Add soft-tombstone metadata columns to family_members so historical
--    business FKs (customers, orders, financial_movements, notes, activities)
--    remain intact without fabricating replacement actors.
ALTER TABLE public.family_members
    ADD COLUMN IF NOT EXISTS deleted_at timestamptz NULL,
    ADD COLUMN IF NOT EXISTS deleted_by bigint NULL,
    ADD COLUMN IF NOT EXISTS deletion_reason text NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'family_members_deleted_by_fkey'
          AND conrelid = 'public.family_members'::regclass
    ) THEN
        ALTER TABLE public.family_members
            ADD CONSTRAINT family_members_deleted_by_fkey
            FOREIGN KEY (deleted_by)
            REFERENCES public.family_members(id)
            ON UPDATE CASCADE
            ON DELETE SET NULL;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'family_members_deleted_must_be_inactive_check'
          AND conrelid = 'public.family_members'::regclass
    ) THEN
        ALTER TABLE public.family_members
            ADD CONSTRAINT family_members_deleted_must_be_inactive_check
            CHECK (deleted_at IS NULL OR (is_active = 0 AND account_role = 'NORMAL_MEMBER'));
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_family_members_deleted_at
    ON public.family_members (deleted_at);

-- 2. Add non-sensitive historical subject snapshot to account_audit_logs
ALTER TABLE public.account_audit_logs
    ADD COLUMN IF NOT EXISTS subject_snapshot jsonb NULL;

COMMIT;
