-- W4 D9 考勤导入：import_batch 文件指纹唯一按 kind 拆分
-- 同一份文件（如同时含工时列与考勤列）允许分别作为 TIMESHEET 与 ATTENDANCE 各留一批；
-- 同 kind 内同文件仍幂等（DUPLICATE_IMPORT 返回原批次）。
DROP INDEX "import_batch_tenant_id_file_sha256_key";

-- CreateIndex
CREATE UNIQUE INDEX "import_batch_tenant_id_kind_file_sha256_key" ON "import_batch"("tenant_id", "kind", "file_sha256");
