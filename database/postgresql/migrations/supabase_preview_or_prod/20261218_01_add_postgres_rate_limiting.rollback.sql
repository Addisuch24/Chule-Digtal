-- ============================================================
-- Chule Digital — Supabase Migration Rollback (Preview First; Explicit Approval for Prod)
-- Reverts: 20261218_01_add_postgres_rate_limiting.sql
-- Target DB: postgres (Supabase)
-- Preserves all business tables, account-management tables, and historical records.
--
-- IMPORTANT: Confirm the exact Supabase Project Ref in Dashboard before executing.
--   Uses RESTRICT (never CASCADE) so only objects created by 20261218_01 are removed.
-- ============================================================

BEGIN;

DO $$
BEGIN
    IF current_database() <> 'postgres' THEN
        RAISE EXCEPTION 'Wrong database: %. Expected Supabase database "postgres".', current_database();
    END IF;
END
$$;

DROP FUNCTION IF EXISTS public.cleanup_expired_rate_limits(integer) RESTRICT;
DROP FUNCTION IF EXISTS public.consume_rate_limit(text, integer, integer) RESTRICT;
DROP INDEX IF EXISTS public.idx_rate_limit_entries_reset_at RESTRICT;
DROP TABLE IF EXISTS public.rate_limit_entries RESTRICT;

COMMIT;
