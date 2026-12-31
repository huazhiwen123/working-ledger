-- W4 差异比对引擎（L1 结构）：recon_run 新表 + ReconRunStatus 枚举 + recon_diff 扩展 + import_batch.kind
-- （DDL 由 prisma migrate diff 生成；删去与本次无关的 DROP INDEX member_user_id_idx；末尾部分唯一索引为手补）
-- 口径 D1/D2/D3：按「租户 + 供应商 + 账期」一次 run；旧 SUCCEEDED 置 SUPERSEDED 保留历史；
--              同 (tenant, supplier, period) 只允许一个 RUNNING——部分唯一索引 Prisma schema 无法声明，由本迁移手写维护。
-- 口径 D9（方案 A）：import_batch.kind 区分 TIMESHEET / ATTENDANCE，考勤导入复用 W3 管线；
--              同账期唯一性按 kind 拆分：ux_import_batch_period（TIMESHEET）/ ux_import_batch_attendance（ATTENDANCE）。
-- RLS 策略在 infra/pg/init/02-rls.sql（recon_run 纳入通用租户隔离循环；recon_diff 已在循环内）。

-- CreateEnum
CREATE TYPE "ReconRunStatus" AS ENUM ('RUNNING', 'SUCCEEDED', 'SUPERSEDED', 'FAILED');

-- AlterTable
ALTER TABLE "import_batch" ADD COLUMN     "kind" VARCHAR(16) NOT NULL DEFAULT 'TIMESHEET';

-- AlterTable
ALTER TABLE "recon_diff" ADD COLUMN     "detail" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "period" VARCHAR(7) NOT NULL,
ADD COLUMN     "run_id" UUID NOT NULL,
ADD COLUMN     "supplier_id" UUID NOT NULL,
ADD COLUMN     "work_date" DATE NOT NULL,
ADD COLUMN     "worker_id" UUID NOT NULL,
ALTER COLUMN "item_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "recon_run" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "period" VARCHAR(7) NOT NULL,
    "status" "ReconRunStatus" NOT NULL DEFAULT 'RUNNING',
    "timesheet_count" INTEGER NOT NULL DEFAULT 0,
    "attendance_count" INTEGER NOT NULL DEFAULT 0,
    "diff_count" INTEGER NOT NULL DEFAULT 0,
    "declared_total_cents" BIGINT NOT NULL DEFAULT 0,
    "attendance_base_total_cents" BIGINT NOT NULL DEFAULT 0,
    "total_delta_cents" BIGINT NOT NULL DEFAULT 0,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "recon_run_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "recon_run_tenant_id_supplier_id_period_created_at_idx" ON "recon_run"("tenant_id", "supplier_id", "period", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "recon_run_tenant_id_id_key" ON "recon_run"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "recon_diff_tenant_id_run_id_idx" ON "recon_diff"("tenant_id", "run_id");

-- CreateIndex
CREATE INDEX "recon_diff_tenant_id_supplier_id_period_status_idx" ON "recon_diff"("tenant_id", "supplier_id", "period", "status");

-- AddForeignKey
ALTER TABLE "recon_run" ADD CONSTRAINT "recon_run_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recon_run" ADD CONSTRAINT "recon_run_tenant_id_supplier_id_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "supplier"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recon_diff" ADD CONSTRAINT "recon_diff_tenant_id_run_id_fkey" FOREIGN KEY ("tenant_id", "run_id") REFERENCES "recon_run"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recon_diff" ADD CONSTRAINT "recon_diff_tenant_id_supplier_id_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "supplier"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recon_diff" ADD CONSTRAINT "recon_diff_tenant_id_worker_id_fkey" FOREIGN KEY ("tenant_id", "worker_id") REFERENCES "worker"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 手补：同租户同供应商同账期只允许一个执行中的比对批次（口径 D3）
CREATE UNIQUE INDEX "ux_recon_run_running"
  ON "recon_run" ("tenant_id", "supplier_id", "period")
  WHERE "status" = 'RUNNING';

-- 手补：导入批次按 kind 拆分同账期唯一性（口径 D9 方案 A）
DROP INDEX "ux_import_batch_period";
CREATE UNIQUE INDEX "ux_import_batch_period"
  ON "import_batch" ("tenant_id", "supplier_id", "period")
  WHERE "status" = 'IMPORTED' AND "kind" = 'TIMESHEET';
CREATE UNIQUE INDEX "ux_import_batch_attendance"
  ON "import_batch" ("tenant_id", "supplier_id", "period")
  WHERE "status" = 'IMPORTED' AND "kind" = 'ATTENDANCE';
