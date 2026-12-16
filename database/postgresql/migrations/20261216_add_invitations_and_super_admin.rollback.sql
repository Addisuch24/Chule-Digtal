-- ============================================================
-- Chule Digital — Local PostgreSQL Migration Rollback
-- Reverts: 20261216_add_invitations_and_super_admin.sql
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

DROP TABLE IF EXISTS public.account_audit_logs;
DROP TABLE IF EXISTS public.member_invitations;

DROP INDEX IF EXISTS public.uq_family_members_single_super_admin;
DROP INDEX IF EXISTS public.uq_family_members_email_lower;

ALTER TABLE public.family_members
    DROP CONSTRAINT IF EXISTS family_members_suspended_by_fkey,
    DROP CONSTRAINT IF EXISTS family_members_token_version_check,
    DROP CONSTRAINT IF EXISTS family_members_account_role_check;

ALTER TABLE public.family_members
    DROP COLUMN IF EXISTS token_version,
    DROP COLUMN IF EXISTS suspension_reason,
    DROP COLUMN IF EXISTS suspended_by,
    DROP COLUMN IF EXISTS suspended_at,
    DROP COLUMN IF EXISTS account_role;

COMMIT;
