-- ============================================================
-- Chule Digital — Local PostgreSQL Migration Rollback
-- Reverts: 20261216_add_permanent_account_deletion.sql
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

ALTER TABLE public.account_audit_logs
    DROP COLUMN IF EXISTS subject_snapshot;

DROP INDEX IF EXISTS public.idx_family_members_deleted_at;

ALTER TABLE public.family_members
    DROP CONSTRAINT IF EXISTS family_members_deleted_must_be_inactive_check,
    DROP CONSTRAINT IF EXISTS family_members_deleted_by_fkey;

ALTER TABLE public.family_members
    DROP COLUMN IF EXISTS deletion_reason,
    DROP COLUMN IF EXISTS deleted_by,
    DROP COLUMN IF EXISTS deleted_at;

COMMIT;
