-- infra/pg/init/07-dispute-sweep.sql —— W6 超期升级跨租户扫描（owner=postgres，最小 SECURITY DEFINER 口子）
-- 背景：dispute / dispute_evidence 均 FORCE RLS，无 app.tenant_id 时 app_business 查不到任何租户，
--       进程内定时 sweep 需要先拿到「有到期争议单的租户名单」，再逐租户 withTenant() 条件更新并写审计。
-- 约束：只返回到期租户 id（不返回争议明细/金额/供应商信息）、无动态 SQL、固定 search_path、
--       REVOKE ALL FROM PUBLIC 后只授 app_business EXECUTE（app_readonly 不可执行）。
-- 函数用 plpgsql（创建时不解析表名），可先于 L1 建表执行；CI/本地由 infra/db-init-test.sh 在 L6 之后执行，
-- compose 新环境随 pg initdb 挂载为 04-dispute-sweep.sql，已有数据卷按 docker-compose.yml 注释手工执行一次。

CREATE OR REPLACE FUNCTION dispute_due_tenants(p_limit integer)
RETURNS TABLE (tenant_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_limit IS NULL OR p_limit < 1 THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT DISTINCT d.tenant_id
    FROM dispute d
    WHERE d.status IN ('OPEN', 'EVIDENCE')
      AND d.escalate_at IS NOT NULL
      AND d.escalate_at <= now()
    LIMIT p_limit;
END;
$$;

REVOKE ALL ON FUNCTION dispute_due_tenants(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dispute_due_tenants(integer) TO app_business;

-- 自检：owner=postgres、SECURITY DEFINER、固定 search_path、仅 app_business 可执行
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(p.proname, ', ') INTO bad
  FROM pg_proc p
  WHERE p.proname = 'dispute_due_tenants'
    AND (p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
         OR p.proconfig IS NULL
         OR NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%'));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'DISPUTE_SWEEP_FN_INCOMPLETE: %', bad;
  END IF;
  IF NOT has_function_privilege('app_business', 'dispute_due_tenants(integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'DISPUTE_SWEEP_FN_GRANT_MISSING';
  END IF;
  IF has_function_privilege('app_readonly', 'dispute_due_tenants(integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'DISPUTE_SWEEP_FN_GRANT_TOO_WIDE';
  END IF;
END $$;
