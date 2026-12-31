-- infra/pg/init/06-session.sql —— L6 会话持久化（owner=postgres，SECURITY DEFINER 最小函数）
-- app_session 表由 L1 迁移 20261231180000_app_session 创建；02-rls.sql 对其启用 FORCE RLS + deny-all，
-- 并 REVOKE 表权限，app_business 只能经本文件的三个函数读写（不依赖租户上下文）。
-- 函数用 plpgsql（创建时不解析表名），可先于 L1 建表执行。

CREATE OR REPLACE FUNCTION session_bind(p_session_id uuid, p_user_id uuid, p_ttl_seconds integer)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_session_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'SESSION_BIND_INVALID' USING ERRCODE = '22023';
  END IF;
  INSERT INTO app_session (id, user_id, revoked, expires_at)
  VALUES (p_session_id, p_user_id, false,
          LOCALTIMESTAMP + make_interval(secs => GREATEST(COALESCE(p_ttl_seconds, 1), 1)))
  ON CONFLICT (id) DO UPDATE
    SET user_id = EXCLUDED.user_id, revoked = false, expires_at = EXCLUDED.expires_at;
END;
$$;

CREATE OR REPLACE FUNCTION session_state(p_session_id uuid)
RETURNS TABLE (user_id uuid, revoked boolean, expired boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_session_id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT s.user_id, s.revoked, (s.expires_at <= LOCALTIMESTAMP)
    FROM app_session s
    WHERE s.id = p_session_id
    LIMIT 1;
END;
$$;

CREATE OR REPLACE FUNCTION session_revoke(p_session_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE app_session SET revoked = true WHERE id = p_session_id;
END;
$$;

REVOKE ALL ON FUNCTION session_bind(uuid, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION session_state(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION session_revoke(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION session_bind(uuid, uuid, integer) TO app_business;
GRANT EXECUTE ON FUNCTION session_state(uuid) TO app_business;
GRANT EXECUTE ON FUNCTION session_revoke(uuid) TO app_business;

-- 自检：owner=postgres、SECURITY DEFINER、固定 search_path、仅 app_business 可执行
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(p.proname, ', ') INTO bad
  FROM pg_proc p
  WHERE p.proname IN ('session_bind', 'session_state', 'session_revoke')
    AND (p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
         OR p.proconfig IS NULL
         OR NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%'));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'SESSION_FN_INCOMPLETE: %', bad;
  END IF;
  IF NOT has_function_privilege('app_business', 'session_bind(uuid, uuid, integer)', 'EXECUTE')
     OR NOT has_function_privilege('app_business', 'session_state(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_business', 'session_revoke(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'SESSION_FN_GRANT_MISSING';
  END IF;
  IF has_function_privilege('app_readonly', 'session_state(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'SESSION_FN_GRANT_TOO_WIDE';
  END IF;
END $$;
