-- infra/pg/init/04-auth.sql —— L4 认证查询层（owner=postgres，唯一绕过 RLS 的最小口子）
-- 登录发生在会话建立前，没有 app.tenant_id；member 表 FORCE RLS 下普通查询恒为 0 行。
-- 本文件由 postgres（超级用户）执行：新环境随 pg 容器 initdb（挂载为 01-auth.sql）建函数，
-- 已有数据卷/托管 PG 需手工执行一次；CI 与本地由 infra/db-init-test.sh 在 L3 之后执行。
-- 约束：只按精确键查 ACTIVE 成员、只返回 4 列最小字段（不含 phone_masked 等 PII）、无动态 SQL、
--       固定 search_path、REVOKE PUBLIC 只授 app_business EXECUTE。
-- 函数用 plpgsql（创建时不解析表名），可先于 L1 建表执行。

CREATE OR REPLACE FUNCTION auth_lookup_member_by_openid(p_openid text)
RETURNS TABLE (tenant_id uuid, user_id uuid, role_codes text[], tenant_status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_openid IS NULL OR length(p_openid) = 0 THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT m.tenant_id, m.user_id, COALESCE(m.role_codes, '{}'::text[]), t.status::text
    FROM member m
    JOIN tenant t ON t.id = m.tenant_id
    WHERE m.openid = p_openid AND m.status = 'ACTIVE'
    LIMIT 2;   -- 应用侧 >1 行判歧义（防御分支）
END;
$$;

CREATE OR REPLACE FUNCTION auth_lookup_member_by_user(p_user_id uuid)
RETURNS TABLE (tenant_id uuid, user_id uuid, role_codes text[], tenant_status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT m.tenant_id, m.user_id, COALESCE(m.role_codes, '{}'::text[]), t.status::text
    FROM member m
    JOIN tenant t ON t.id = m.tenant_id
    WHERE m.user_id = p_user_id AND m.status = 'ACTIVE'
    LIMIT 2;
END;
$$;

REVOKE ALL ON FUNCTION auth_lookup_member_by_openid(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_lookup_member_by_user(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_lookup_member_by_openid(text) TO app_business;
GRANT EXECUTE ON FUNCTION auth_lookup_member_by_user(uuid) TO app_business;

-- 自检：owner=postgres、SECURITY DEFINER、固定 search_path、仅 app_business 可执行
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(p.proname, ', ') INTO bad
  FROM pg_proc p
  WHERE p.proname IN ('auth_lookup_member_by_openid', 'auth_lookup_member_by_user')
    AND (p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
         OR p.proconfig IS NULL
         OR NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%'));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'AUTH_FN_INCOMPLETE: %', bad;
  END IF;
  IF NOT has_function_privilege('app_business', 'auth_lookup_member_by_openid(text)', 'EXECUTE')
     OR NOT has_function_privilege('app_business', 'auth_lookup_member_by_user(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'AUTH_FN_GRANT_MISSING';
  END IF;
  IF has_function_privilege('app_readonly', 'auth_lookup_member_by_openid(text)', 'EXECUTE')
     OR has_function_privilege('app_readonly', 'auth_lookup_member_by_user(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'AUTH_FN_GRANT_TOO_WIDE';
  END IF;
END $$;
