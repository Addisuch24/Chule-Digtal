-- ============================================================
-- Chule Digital — Local PostgreSQL Migration
-- Distributed PostgreSQL Rate Limiting (Replaces Redis / Upstash)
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

-- 1. Persistent bounded sliding/fixed-window counter table
CREATE TABLE IF NOT EXISTS public.rate_limit_entries (
    key         text PRIMARY KEY,
    count       integer NOT NULL DEFAULT 1,
    window_ms   integer NOT NULL,
    reset_at    timestamptz NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT rate_limit_entries_key_nonempty CHECK (btrim(key) <> ''),
    CONSTRAINT rate_limit_entries_count_check CHECK (count >= 0),
    CONSTRAINT rate_limit_entries_window_ms_check CHECK (window_ms >= 1000)
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_entries_reset_at
    ON public.rate_limit_entries (reset_at);

-- 2. Atomic single-statement rate-limit check & increment with bounded stale cleanup
CREATE OR REPLACE FUNCTION public.consume_rate_limit(
    p_key text,
    p_max integer,
    p_window_ms integer
)
RETURNS TABLE (
    allowed boolean,
    current_count integer,
    limit_max integer,
    remaining integer,
    reset_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_now       timestamptz := clock_timestamp();
    v_window    interval;
    v_count     integer;
    v_reset_at  timestamptz;
BEGIN
    IF p_key IS NULL OR btrim(p_key) = '' THEN
        RAISE EXCEPTION 'Rate limit key must not be empty';
    END IF;
    IF p_max IS NULL OR p_max < 1 THEN
        RAISE EXCEPTION 'Rate limit max must be >= 1';
    END IF;
    IF p_window_ms IS NULL OR p_window_ms < 1000 THEN
        RAISE EXCEPTION 'Rate limit window_ms must be >= 1000';
    END IF;

    v_window := make_interval(secs => (p_window_ms::double precision / 1000.0));

    -- Opportunistic bounded cleanup of stale expired keys (max 25 non-locked rows)
    DELETE FROM public.rate_limit_entries
    WHERE key IN (
        SELECT r.key
        FROM public.rate_limit_entries AS r
        WHERE r.reset_at < (v_now - interval '5 minutes')
        ORDER BY r.reset_at ASC
        LIMIT 25
        FOR UPDATE SKIP LOCKED
    );

    INSERT INTO public.rate_limit_entries (key, count, window_ms, reset_at, updated_at)
    VALUES (p_key, 1, p_window_ms, v_now + v_window, v_now)
    ON CONFLICT (key) DO UPDATE
    SET
        count = CASE
            WHEN public.rate_limit_entries.reset_at <= v_now THEN 1
            ELSE public.rate_limit_entries.count + 1
        END,
        window_ms = p_window_ms,
        reset_at = CASE
            WHEN public.rate_limit_entries.reset_at <= v_now THEN v_now + v_window
            ELSE public.rate_limit_entries.reset_at
        END,
        updated_at = v_now
    RETURNING
        public.rate_limit_entries.count,
        public.rate_limit_entries.reset_at
    INTO v_count, v_reset_at;

    allowed := (v_count <= p_max);
    current_count := v_count;
    limit_max := p_max;
    remaining := GREATEST(0, p_max - v_count);
    reset_at := v_reset_at;
    RETURN NEXT;
END;
$$;

-- 3. Explicit bounded maintenance cleanup function
CREATE OR REPLACE FUNCTION public.cleanup_expired_rate_limits(
    p_batch_limit integer DEFAULT 1000
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_deleted integer := 0;
    v_limit   integer := LEAST(GREATEST(COALESCE(p_batch_limit, 1000), 1), 10000);
BEGIN
    DELETE FROM public.rate_limit_entries
    WHERE key IN (
        SELECT r.key
        FROM public.rate_limit_entries AS r
        WHERE r.reset_at <= clock_timestamp()
        ORDER BY r.reset_at ASC
        LIMIT v_limit
        FOR UPDATE SKIP LOCKED
    );

    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    RETURN v_deleted;
END;
$$;

-- 4. RLS & least-privilege grants
ALTER TABLE public.rate_limit_entries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON FUNCTION public.consume_rate_limit(text, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cleanup_expired_rate_limits(integer) FROM PUBLIC;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.rate_limit_entries TO chule_app;
GRANT EXECUTE ON FUNCTION public.consume_rate_limit(text, integer, integer) TO chule_app;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_rate_limits(integer) TO chule_app;

COMMIT;
