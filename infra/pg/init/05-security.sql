-- infra/pg/init/05-security.sql —— L5 安全事件与审计链校验（owner=postgres）
-- 审计链写入由 03-triggers.sql 的 trg_audit_chain 保证；本层提供只读校验函数与授权自检。
-- 用法：在租户上下文（app.tenant_id 已设）内调用 audit_chain_verify(tenant_id)，
--       逐行重算 hash 并核对 prev_hash 串联；任何一行被篡改/删除/重排都会返回 false。
-- 函数用 plpgsql（创建时不解析表名），可先于 L1 建表执行。

CREATE OR REPLACE FUNCTION audit_chain_verify(p_tenant_id uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  r record;
  expected_prev text := 'GENESIS';
  expected_hash text;
BEGIN
  -- 只能校验当前租户上下文对应的租户，防止跨租户探测
  IF p_tenant_id IS NULL
     OR p_tenant_id::text <> COALESCE(current_setting('app.tenant_id', true), '') THEN
    RETURN false;
  END IF;

  FOR r IN
    SELECT tenant_id, actor_id, action, resource_type, resource_id,
           payload_hash, prev_hash, hash, created_at
    FROM audit_log
    WHERE tenant_id = p_tenant_id
    ORDER BY created_at ASC, id ASC
  LOOP
    IF r.prev_hash <> expected_prev THEN
      RETURN false;
    END IF;
    expected_hash := encode(digest(
      expected_prev || r.tenant_id::text || r.actor_id::text || r.action ||
      r.resource_type || r.resource_id || r.payload_hash || r.created_at::text,
      'sha256'), 'hex');
    IF r.hash <> expected_hash THEN
      RETURN false;
    END IF;
    expected_prev := r.hash;
  END LOOP;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION audit_chain_verify(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit_chain_verify(uuid) TO app_business;

-- 自检：owner=postgres、固定 search_path、仅 app_business 可执行
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p
    WHERE p.proname = 'audit_chain_verify'
      AND (p.proowner <> 'postgres'::regrole OR p.proconfig IS NULL
           OR NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%'))
  ) THEN
    RAISE EXCEPTION 'AUDIT_FN_INCOMPLETE';
  END IF;
  IF NOT has_function_privilege('app_business', 'audit_chain_verify(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'AUDIT_FN_GRANT_MISSING';
  END IF;
  IF has_function_privilege('app_readonly', 'audit_chain_verify(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'AUDIT_FN_GRANT_TOO_WIDE';
  END IF;
END $$;
