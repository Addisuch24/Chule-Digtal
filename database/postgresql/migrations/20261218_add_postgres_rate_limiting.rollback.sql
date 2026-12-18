-- ============================================================
-- Chule Digital — Local PostgreSQL Migration Rollback
-- Reverts: 20261218_add_postgres_rate_limiting.sql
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

DROP FUNCTION IF EXISTS public.cleanup_expired_rate_limits(integer);
DROP FUNCTION IF EXISTS public.consume_rate_limit(text, integer, integer);
DROP INDEX IF EXISTS public.idx_rate_limit_entries_reset_at;
DROP TABLE IF EXISTS public.rate_limit_entries;

COMMIT;
