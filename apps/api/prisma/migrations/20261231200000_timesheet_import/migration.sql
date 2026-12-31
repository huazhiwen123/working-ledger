-- W3 工时导入：import_batch / import_row_error 两表 + ImportStatus 枚举 + timesheet_item.source_import_id 复合外键
-- （L1 结构，方案见 docs/W3工时导入设计方案.md §4；DDL 由 prisma migrate diff 生成，仅末尾部分唯一索引为手补）
-- 口径 D1：整批原子，任一行错误整批 0 行入库，REJECTED 批次留痕；同租户同文件 sha256 唯一。
-- 口径 D5：同租户同供应商同账期只允许一个 IMPORTED 批次——部分唯一索引 Prisma schema 无法声明，
--          由本迁移手写维护；只用 migrate deploy，不用 migrate dev。
-- RLS 策略在 infra/pg/init/02-rls.sql（import_batch / import_row_error ENABLE+FORCE RLS + 租户隔离）。

-- CreateEnum
CREATE TYPE "ImportStatus" AS ENUM ('IMPORTED', 'REJECTED');

-- CreateTable
CREATE TABLE "import_batch" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "period" VARCHAR(7) NOT NULL,
    "file_name" TEXT NOT NULL,
    "file_sha256" VARCHAR(64) NOT NULL,
    "template_version" TEXT NOT NULL DEFAULT 'v1',
    "mapping" JSONB NOT NULL,
    "status" "ImportStatus" NOT NULL,
    "total_rows" INTEGER NOT NULL,
    "imported_rows" INTEGER NOT NULL,
    "ignored_rows" INTEGER NOT NULL,
    "error_rows" INTEGER NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "import_batch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_row_error" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "row_no" INTEGER NOT NULL,
    "column_letter" VARCHAR(3),
    "column_key" VARCHAR(32),
    "error_code" VARCHAR(48) NOT NULL,
    "raw_value" VARCHAR(64),
    "message" VARCHAR(200) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "import_row_error_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "import_batch_tenant_id_supplier_id_period_idx" ON "import_batch"("tenant_id", "supplier_id", "period");

-- CreateIndex
CREATE UNIQUE INDEX "import_batch_tenant_id_id_key" ON "import_batch"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "import_batch_tenant_id_file_sha256_key" ON "import_batch"("tenant_id", "file_sha256");

-- CreateIndex
CREATE INDEX "import_row_error_tenant_id_batch_id_row_no_idx" ON "import_row_error"("tenant_id", "batch_id", "row_no");

-- CreateIndex
CREATE UNIQUE INDEX "import_row_error_tenant_id_id_key" ON "import_row_error"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "timesheet_item_tenant_id_source_import_id_idx" ON "timesheet_item"("tenant_id", "source_import_id");

-- AddForeignKey
ALTER TABLE "timesheet_item" ADD CONSTRAINT "timesheet_item_tenant_id_source_import_id_fkey" FOREIGN KEY ("tenant_id", "source_import_id") REFERENCES "import_batch"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_row_error" ADD CONSTRAINT "import_row_error_tenant_id_batch_id_fkey" FOREIGN KEY ("tenant_id", "batch_id") REFERENCES "import_batch"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 手补：同租户同供应商同账期只允许一个成功批次（口径 D5）
CREATE UNIQUE INDEX "ux_import_batch_period"
  ON "import_batch" ("tenant_id", "supplier_id", "period")
  WHERE "status" = 'IMPORTED';
