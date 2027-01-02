-- W7 步骤 1：订阅计费约束收紧（D1—D4 默认草案，见 docs/W7订阅计费与净额台账设计方案.md §4.1—§4.4）
-- 1) 新枚举 SubscriptionStatus（PENDING / PAID / CANCELLED），status 由 VARCHAR 迁移为枚举列，默认 PENDING；
-- 2) 四条 CHECK：plan_code 三档白名单、prepay_ratio_bp ∈ [5000,10000]、amount_cents >= 0、period 月度格式。
-- 不新增列；既有 @@unique([tenant_id, period]) 继续保证「一租户一账期一单」。
-- 合规红线（不变）：只接受主动支付 + 手动续费，禁止自动扣款；PAYROLL 类科目由 03-triggers.sql 拦截。

-- 新枚举（先建类型，再转列；既有数据仅为 'PENDING' 默认值，新空库无历史行）
DO $$ BEGIN
  CREATE TYPE "SubscriptionStatus" AS ENUM ('PENDING', 'PAID', 'CANCELLED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "subscription" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "subscription"
  ALTER COLUMN "status" TYPE "SubscriptionStatus"
  USING "status"::"SubscriptionStatus";
ALTER TABLE "subscription" ALTER COLUMN "status" SET DEFAULT 'PENDING';

-- D1：三档套餐白名单（价目快照存 amount_cents，调价不改结构）
ALTER TABLE "subscription" ADD CONSTRAINT "ck_subscription_plan_code"
  CHECK ("plan_code" IN ('BASIC', 'STANDARD', 'PRO'));

-- D4：预收比例 ≥50%（5000 bp），上限 100%（全额预收）
ALTER TABLE "subscription" ADD CONSTRAINT "ck_subscription_prepay_ratio_bp"
  CHECK ("prepay_ratio_bp" BETWEEN 5000 AND 10000);

-- 金额非负（分）
ALTER TABLE "subscription" ADD CONSTRAINT "ck_subscription_amount_nonneg"
  CHECK ("amount_cents" >= 0);

-- D2：账期格式 YYYY-MM（月份 01—12）
ALTER TABLE "subscription" ADD CONSTRAINT "ck_subscription_period_format"
  CHECK ("period" ~ '^\d{4}-(0[1-9]|1[0-2])$');
