-- ============================================================
-- Chule Digital — Supabase Read-Only Precheck (Preview First; Approval Required for Prod)
-- Run inside Supabase SQL Editor BEFORE applying 20261218_01_add_postgres_rate_limiting.sql.
-- Strictly READ ONLY (zero mutations).
--
-- IMPORTANT IDENTITY WARNING:
--   Both Supabase Preview and Supabase Production (ref: cygayxvlclhsjamomkoi)
--   report current_database() = 'postgres'. That check does NOT distinguish
--   Preview from Production. Confirm the exact Supabase Project Ref in the
--   Supabase Dashboard header/URL before proceeding with any migration.
-- ============================================================

BEGIN READ ONLY;

-- 1. Environment & connection identity (verify Project Ref visually + check backend DB role)
SELECT
    current_database() AS database_name,
    'NOTE: current_database()=postgres applies to BOTH Preview and Production; verify Project Ref manually' AS project_identity_warning,
    current_user AS connected_role,
    session_user AS session_role,
    inet_server_addr() AS server_addr,
    version() AS postgres_version;

SELECT
    rolname,
    rolsuper,
    rolbypassrls,
    has_schema_privilege(rolname, 'public', 'CREATE') AS can_create_in_public
FROM pg_roles
WHERE rolname = current_user;

-- 2. Verify prerequisite core & account-management tables exist
SELECT
    expected.table_name,
    CASE
        WHEN to_regclass('public.' || expected.table_name) IS NOT NULL THEN 'EXISTS'
        ELSE 'MISSING'
    END AS status
FROM (
    VALUES
        ('family_members'),
        ('member_invitations'),
        ('account_audit_logs'),
        ('customers'),
        ('orders'),
        ('financial_movements'),
        ('notifications'),
        ('activities')
) AS expected(table_name)
ORDER BY expected.table_name;

SELECT
    expected.column_name,
    CASE
        WHEN cols.column_name IS NOT NULL THEN 'EXISTS'
        ELSE 'MISSING'
    END AS family_members_column_status
FROM (
    VALUES
        ('account_role'),
        ('is_active'),
        ('token_version'),
        ('deleted_at')
) AS expected(column_name)
LEFT JOIN information_schema.columns cols
  ON cols.table_schema = 'public'
 AND cols.table_name = 'family_members'
 AND cols.column_name = expected.column_name
ORDER BY expected.column_name;

SELECT
    tablename,
    tableowner,
    rowsecurity
FROM pg_tables
WHERE schemaname = 'public'
ORDER BY tablename;

-- 3. Check whether rate_limit_entries or rate-limit functions already exist
SELECT
    to_regclass('public.rate_limit_entries') AS existing_rate_limit_table,
    to_regprocedure('public.consume_rate_limit(text, integer, integer)') AS existing_consume_fn,
    to_regprocedure('public.cleanup_expired_rate_limits(integer)') AS existing_cleanup_fn;

-- 4. Inspect Supabase Realtime private channel authorization readiness
SELECT
    n.nspname AS schema_name,
    c.relname AS table_name,
    c.relrowsecurity AS rls_enabled
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'realtime'
  AND c.relname = 'messages';

SELECT
    schemaname,
    tablename,
    policyname,
    cmd,
    roles
FROM pg_policies
WHERE schemaname = 'realtime'
  AND tablename = 'messages'
ORDER BY policyname;

ROLLBACK;
