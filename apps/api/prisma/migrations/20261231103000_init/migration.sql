-- CreateEnum
CREATE TYPE "TenantStatus" AS ENUM ('TRIAL', 'ACTIVE', 'SUSPENDED', 'CLOSED');

-- CreateEnum
CREATE TYPE "BillingCategory" AS ENUM ('SAAS_SUBSCRIPTION', 'RPO_SERVICE_FEE', 'TXN_DATA_FEE', 'PERSONAL_TOOL_FEE');

-- CreateEnum
CREATE TYPE "PayerType" AS ENUM ('FACTORY', 'INDIVIDUAL');

-- CreateEnum
CREATE TYPE "DiffStatus" AS ENUM ('OPEN', 'ACCEPTED', 'DISPUTED', 'RESOLVED');

-- CreateEnum
CREATE TYPE "DisputeStatus" AS ENUM ('OPEN', 'EVIDENCE', 'ESCALATED', 'CLOSED');

-- CreateTable
CREATE TABLE "tenant" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "plan_code" TEXT NOT NULL,
    "status" "TenantStatus" NOT NULL DEFAULT 'TRIAL',
    "trial_ends_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tenant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "member" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "phone_masked" TEXT NOT NULL,
    "role_codes" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "member_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "credit_code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "worker" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "pii_index" VARCHAR(64) NOT NULL,
    "name_masked" TEXT NOT NULL,
    "id_last4" VARCHAR(4) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "worker_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_record" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "worker_id" UUID NOT NULL,
    "work_date" DATE NOT NULL,
    "shift_code" TEXT NOT NULL,
    "hours_half_step" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "timesheet_item" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "worker_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "period" VARCHAR(7) NOT NULL,
    "work_date" DATE NOT NULL,
    "hours_half_step" INTEGER NOT NULL,
    "rate_cents" BIGINT NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "source_import_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "timesheet_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recon_rule" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "config" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recon_rule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recon_diff" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "rule_code" TEXT NOT NULL,
    "amount_delta_cents" BIGINT NOT NULL,
    "status" "DiffStatus" NOT NULL DEFAULT 'OPEN',
    "resolved_by" UUID,
    "resolved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recon_diff_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispute" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "diff_id" UUID NOT NULL,
    "status" "DisputeStatus" NOT NULL DEFAULT 'OPEN',
    "evidence_refs" TEXT[],
    "escalate_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscription" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "plan_code" TEXT NOT NULL,
    "period" VARCHAR(7) NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "prepay_ratio_bp" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "paid_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_ledger" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "payer_type" "PayerType" NOT NULL,
    "category" "BillingCategory" NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "order_id" UUID,
    "source_event_id" VARCHAR(128),
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "memo" TEXT,

    CONSTRAINT "billing_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_log" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "actor_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "resource_type" TEXT NOT NULL,
    "resource_id" TEXT NOT NULL,
    "payload_hash" VARCHAR(64) NOT NULL,
    "prev_hash" VARCHAR(64) NOT NULL,
    "hash" VARCHAR(64) NOT NULL,
    "request_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pay_event" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "event_id" VARCHAR(128) NOT NULL,
    "provider" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pay_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "member_tenant_id_idx" ON "member"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "member_tenant_id_id_key" ON "member"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "member_tenant_id_phone_masked_key" ON "member"("tenant_id", "phone_masked");

-- CreateIndex
CREATE INDEX "supplier_tenant_id_idx" ON "supplier"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_tenant_id_id_key" ON "supplier"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_tenant_id_credit_code_key" ON "supplier"("tenant_id", "credit_code");

-- CreateIndex
CREATE INDEX "worker_tenant_id_idx" ON "worker"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "worker_tenant_id_id_key" ON "worker"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "worker_tenant_id_supplier_id_pii_index_key" ON "worker"("tenant_id", "supplier_id", "pii_index");

-- CreateIndex
CREATE INDEX "attendance_record_tenant_id_work_date_idx" ON "attendance_record"("tenant_id", "work_date");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_record_tenant_id_worker_id_work_date_key" ON "attendance_record"("tenant_id", "worker_id", "work_date");

-- CreateIndex
CREATE INDEX "timesheet_item_tenant_id_period_idx" ON "timesheet_item"("tenant_id", "period");

-- CreateIndex
CREATE INDEX "timesheet_item_tenant_id_supplier_id_period_idx" ON "timesheet_item"("tenant_id", "supplier_id", "period");

-- CreateIndex
CREATE UNIQUE INDEX "timesheet_item_tenant_id_id_key" ON "timesheet_item"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "recon_rule_tenant_id_idx" ON "recon_rule"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "recon_rule_tenant_id_id_key" ON "recon_rule"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "recon_rule_tenant_id_code_key" ON "recon_rule"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "recon_diff_tenant_id_status_idx" ON "recon_diff"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "recon_diff_tenant_id_id_key" ON "recon_diff"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "dispute_tenant_id_status_escalate_at_idx" ON "dispute"("tenant_id", "status", "escalate_at");

-- CreateIndex
CREATE UNIQUE INDEX "dispute_tenant_id_id_key" ON "dispute"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "subscription_tenant_id_status_idx" ON "subscription"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "subscription_tenant_id_id_key" ON "subscription"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "subscription_tenant_id_period_key" ON "subscription"("tenant_id", "period");

-- CreateIndex
CREATE UNIQUE INDEX "billing_ledger_source_event_id_key" ON "billing_ledger"("source_event_id");

-- CreateIndex
CREATE INDEX "billing_ledger_tenant_id_occurred_at_idx" ON "billing_ledger"("tenant_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "billing_ledger_tenant_id_id_key" ON "billing_ledger"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "audit_log_tenant_id_created_at_idx" ON "audit_log"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "audit_log_tenant_id_id_key" ON "audit_log"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "audit_log_tenant_id_hash_key" ON "audit_log"("tenant_id", "hash");

-- CreateIndex
CREATE UNIQUE INDEX "pay_event_event_id_key" ON "pay_event"("event_id");

-- CreateIndex
CREATE INDEX "pay_event_tenant_id_received_at_idx" ON "pay_event"("tenant_id", "received_at");

-- CreateIndex
CREATE UNIQUE INDEX "pay_event_tenant_id_id_key" ON "pay_event"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "member" ADD CONSTRAINT "member_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier" ADD CONSTRAINT "supplier_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "worker" ADD CONSTRAINT "worker_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "worker" ADD CONSTRAINT "worker_tenant_id_supplier_id_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "supplier"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_tenant_id_worker_id_fkey" FOREIGN KEY ("tenant_id", "worker_id") REFERENCES "worker"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "timesheet_item" ADD CONSTRAINT "timesheet_item_tenant_id_worker_id_fkey" FOREIGN KEY ("tenant_id", "worker_id") REFERENCES "worker"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription" ADD CONSTRAINT "subscription_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_ledger" ADD CONSTRAINT "billing_ledger_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

