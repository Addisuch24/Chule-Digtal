-- ============================================================
-- Chule Digital — Supabase Read-Only Postcheck (Preview / Production)
-- Strictly READ ONLY. Verifies rate-limiting schema, RLS, search_path, and privileges.
-- NOTE: Confirm the Supabase Project Ref manually; current_database() = 'postgres'
--       is identical across Preview and Production (cygayxvlclhsjamomkoi).
-- ============================================================

BEGIN READ ONLY;

SELECT
    current_database() AS database_name,
    'NOTE: Verify exact Supabase Project Ref visually' AS project_identity_warning,
    current_user AS connected_role,
    inet_server_addr() AS server_addr;

-- 1. Verify rate_limit_entries exists with RLS enabled and zero public policies
SELECT
    tablename,
    tableowner,
    rowsecurity
FROM pg_tables
WHERE schemaname = 'public'
  AND tablename = 'rate_limit_entries';

SELECT COUNT(*)::int AS rate_limit_policy_count
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename = 'rate_limit_entries';

SELECT
    indexname,
    indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename = 'rate_limit_entries'
ORDER BY indexname;

-- 2. Verify SECURITY DEFINER, owner, and pinned search_path on both rate-limit functions
SELECT
    p.proname AS function_name,
    pg_get_function_identity_arguments(p.oid) AS args,
    pg_get_userbyid(p.proowner) AS function_owner,
    p.prosecdef AS security_definer,
    p.proconfig AS function_config
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('consume_rate_limit', 'cleanup_expired_rate_limits')
ORDER BY p.proname;

-- 3. Verify PUBLIC / anon / authenticated / service_role cannot access table or execute RPCs,
--    and verify the connected backend role (current_user) CAN execute them.
SELECT
    'public' AS role_name,
    has_table_privilege('public', 'public.rate_limit_entries', 'SELECT') AS table_select,
    has_table_privilege('public', 'public.rate_limit_entries', 'INSERT') AS table_insert,
    has_table_privilege('public', 'public.rate_limit_entries', 'UPDATE') AS table_update,
    has_table_privilege('public', 'public.rate_limit_entries', 'DELETE') AS table_delete,
    has_function_privilege('public', 'public.consume_rate_limit(text, integer, integer)', 'EXECUTE') AS exec_consume,
    has_function_privilege('public', 'public.cleanup_expired_rate_limits(integer)', 'EXECUTE') AS exec_cleanup
UNION ALL
SELECT
    r.role_name,
    has_table_privilege(r.role_name, 'public.rate_limit_entries', 'SELECT'),
    has_table_privilege(r.role_name, 'public.rate_limit_entries', 'INSERT'),
    has_table_privilege(r.role_name, 'public.rate_limit_entries', 'UPDATE'),
    has_table_privilege(r.role_name, 'public.rate_limit_entries', 'DELETE'),
    has_function_privilege(r.role_name, 'public.consume_rate_limit(text, integer, integer)', 'EXECUTE'),
    has_function_privilege(r.role_name, 'public.cleanup_expired_rate_limits(integer)', 'EXECUTE')
FROM (VALUES ('anon'), ('authenticated'), ('service_role')) AS r(role_name)
WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r.role_name)
UNION ALL
SELECT
    current_user || ' (connected_role)',
    has_table_privilege(current_user, 'public.rate_limit_entries', 'SELECT'),
    has_table_privilege(current_user, 'public.rate_limit_entries', 'INSERT'),
    has_table_privilege(current_user, 'public.rate_limit_entries', 'UPDATE'),
    has_table_privilege(current_user, 'public.rate_limit_entries', 'DELETE'),
    has_function_privilege(current_user, 'public.consume_rate_limit(text, integer, integer)', 'EXECUTE'),
    has_function_privilege(current_user, 'public.cleanup_expired_rate_limits(integer)', 'EXECUTE');

ROLLBACK;
