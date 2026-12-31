-- infra/pg/init/03-triggers.sql
-- L3 逻辑层：净额红线、审计哈希链、幂等唯一索引（表 6-2 约束清单）
-- 与 apps/api/src/modules/billing/net-fee.ts 形成应用层 + 数据库层双拦截。

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1) 四类净额科目 + 两类付款方 + 禁止薪资字段（数据库层兜底）
CREATE OR REPLACE FUNCTION assert_net_service_fee() RETURNS trigger AS $$
BEGIN
  IF NEW.category NOT IN ('SAAS_SUBSCRIPTION','RPO_SERVICE_FEE','TXN_DATA_FEE','PERSONAL_TOOL_FEE') THEN
    RAISE EXCEPTION 'NON_NET_ITEM_FORBIDDEN: category=%', NEW.category USING ERRCODE = '23514';
  END IF;
  IF NEW.payer_type NOT IN ('FACTORY','INDIVIDUAL') THEN
    RAISE EXCEPTION 'PAYER_TYPE_FORBIDDEN: payer=%', NEW.payer_type USING ERRCODE = '23514';
  END IF;
  IF NEW.amount_cents < 0 THEN
    RAISE EXCEPTION 'NON_NET_ITEM_FORBIDDEN: negative amount' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_assert_net_service_fee ON billing_ledger;
CREATE TRIGGER trg_assert_net_service_fee BEFORE INSERT OR UPDATE ON billing_ledger
  FOR EACH ROW EXECUTE FUNCTION assert_net_service_fee();

-- 独立薪资/社保字段拦截（表 6-2 R3：PAYROLL_FIELD_FORBIDDEN）
CREATE OR REPLACE FUNCTION assert_no_payroll_columns() RETURNS trigger AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM jsonb_each(to_jsonb(NEW)) AS kv
    WHERE kv.key ~* '(salary|payroll|wage|social_?security|si_?contrib|gross_?pay|代发|工资|社保)'
  ) THEN
    RAISE EXCEPTION 'PAYROLL_FIELD_FORBIDDEN' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_no_payroll_columns ON billing_ledger;
CREATE TRIGGER trg_no_payroll_columns BEFORE INSERT OR UPDATE ON billing_ledger
  FOR EACH ROW EXECUTE FUNCTION assert_no_payroll_columns();

-- 2) 回调幂等入口：event_id 唯一，重复投递 ON CONFLICT DO NOTHING
CREATE UNIQUE INDEX IF NOT EXISTS ux_pay_event_id ON pay_event (event_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_ledger_source_event ON billing_ledger (source_event_id)
  WHERE source_event_id IS NOT NULL;

-- 3) 审计哈希链：按租户独立，哈希在数据库内计算，应用层无法伪造
CREATE OR REPLACE FUNCTION audit_chain() RETURNS trigger AS $$
DECLARE last_hash text;
BEGIN
  SELECT hash INTO last_hash FROM audit_log
   WHERE tenant_id = NEW.tenant_id ORDER BY created_at DESC, id DESC LIMIT 1;
  NEW.prev_hash := COALESCE(last_hash, 'GENESIS');
  NEW.hash := encode(digest(
      NEW.prev_hash || NEW.tenant_id::text || NEW.actor_id::text || NEW.action ||
      NEW.resource_type || NEW.resource_id || NEW.payload_hash ||
      NEW.created_at::text, 'sha256'), 'hex');
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_chain ON audit_log;
CREATE TRIGGER trg_audit_chain BEFORE INSERT ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_chain();

CREATE UNIQUE INDEX IF NOT EXISTS ux_audit_tenant_hash ON audit_log (tenant_id, hash);
REVOKE UPDATE, DELETE ON audit_log, billing_ledger FROM app_business, app_readonly;

-- 4) 工时按 0.5 小时步长（与导入校验代码 5-9 一致）
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_hours_half_step') THEN
    ALTER TABLE timesheet_item
      ADD CONSTRAINT ck_hours_half_step CHECK (hours_half_step >= 0);
  END IF;
END $$;
