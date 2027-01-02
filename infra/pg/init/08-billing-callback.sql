-- infra/pg/init/08-billing-callback.sql —— W7 支付回调租户解析（owner=postgres，最小 SECURITY DEFINER 口子）
-- 背景：支付回调 POST /v1/billing/pay-callback 免认证，进租户上下文前必须先由 orderId（= subscription.id）
--       解析出租户；subscription FORCE RLS，无 app.tenant_id 时 app_business 查不到任何行，
--       故提供本函数完成解析，随后回调用解析出的 tenantId 进入 withTenant() 事务（幂等见设计方案 §4.7）。
-- 约束：只返回 tenant_id（不返回订阅明细/金额/台账）、无动态 SQL、固定 search_path、
--       REVOKE ALL FROM PUBLIC 后只授 app_business EXECUTE（app_readonly 不可执行）。
-- 函数用 plpgsql（创建时不解析表名），可先于 L1 建表执行；CI/本地由 infra/db-init-test.sh 在 07 之后执行，
-- compose 新环境随 pg initdb 挂载为 05-billing-callback.sql，已有数据卷按 docker-compose.yml 注释手工执行一次。

CREATE OR REPLACE FUNCTION billing_tenant_for_order(p_order_id uuid)
RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_order_id IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN (SELECT s.tenant_id FROM subscription s WHERE s.id = p_order_id);
END;
$$;

REVOKE ALL ON FUNCTION billing_tenant_for_order(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_tenant_for_order(uuid) TO app_business;

-- 自检：owner=postgres、SECURITY DEFINER、固定 search_path、仅 app_business 可执行
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(p.proname, ', ') INTO bad
  FROM pg_proc p
  WHERE p.proname = 'billing_tenant_for_order'
    AND (p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
         OR p.proconfig IS NULL
         OR NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%'));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'BILLING_CALLBACK_FN_INCOMPLETE: %', bad;
  END IF;
  IF NOT has_function_privilege('app_business', 'billing_tenant_for_order(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'BILLING_CALLBACK_FN_GRANT_MISSING';
  END IF;
  IF has_function_privilege('app_readonly', 'billing_tenant_for_order(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'BILLING_CALLBACK_FN_GRANT_TOO_WIDE';
  END IF;
END $$;
