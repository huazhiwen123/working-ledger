-- infra/pg/init/02-rls.sql
-- L2 策略层：全部业务表 ENABLE + FORCE RLS，不进 Prisma（表 6-1）；L6 app_session 另用 deny-all
-- 会话变量由 PrismaService.withTenant() 在事务内注入：
--   SELECT set_config('app.tenant_id', ${tenantId}, true), set_config('app.user_id', ${userId}, true);
-- 第三参数 true = 事务级，防止连接池串租户。

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1) tenant 自身即租户：按 id 隔离
ALTER TABLE tenant ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant FORCE  ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_tenant_self ON tenant;
CREATE POLICY p_tenant_self ON tenant
  USING (id::text = current_setting('app.tenant_id', true))
  WITH CHECK (id::text = current_setting('app.tenant_id', true));

-- 2) 其余业务表统一按 tenant_id 隔离（含 W3 新增 import_batch / import_row_error、W4 新增 recon_run、
--    W6 新增 dispute_evidence、W7 新增 invoice_profile）
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'member', 'supplier', 'worker', 'attendance_record', 'timesheet_item',
    'recon_rule', 'recon_run', 'recon_diff', 'dispute', 'dispute_evidence', 'subscription', 'billing_ledger',
    'audit_log', 'pay_event', 'import_batch', 'import_row_error', 'invoice_profile'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE  ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS p_tenant_isolation ON %I', t);
    EXECUTE format($p$
      CREATE POLICY p_tenant_isolation ON %I
        USING (tenant_id::text = current_setting('app.tenant_id', true))
        WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true))
    $p$, t);
  END LOOP;
END $$;

-- 3) L6 app_session（不属任何租户）：ENABLE+FORCE RLS + deny-all + 收回表权限，
--    只允许经 06-session.sql 的 SECURITY DEFINER 函数读写（app_business 直连一律拒绝）
ALTER TABLE app_session ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_session FORCE  ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_session_deny_all ON app_session;
CREATE POLICY p_session_deny_all ON app_session USING (false) WITH CHECK (false);
REVOKE ALL ON app_session FROM app_business, app_readonly;

-- 4) 自检：任何业务表缺 ENABLE/FORCE/策略即报错（CI 与部署前执行）
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(c.relname, ', ') INTO bad
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind = 'r'
    AND c.relname <> ALL (ARRAY['_prisma_migrations'])
    AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity
         OR NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.tablename = c.relname));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'RLS_INCOMPLETE: %', bad;
  END IF;
END $$;
