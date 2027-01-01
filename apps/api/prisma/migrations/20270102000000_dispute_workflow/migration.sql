-- W6 争议状态机、证据与超期升级（L1，D1/D3/D4 口径见 docs/W6争议状态机与证据超期升级设计方案.md §4.1）
-- dispute 扩列 + 一 diff 一单唯一索引 + 复合外键 + 存量 DISPUTED 差异回填（SLA 默认 72h）；
-- 新表 dispute_evidence（证据元数据事实源，evidence_refs 仅兼容保留）。
-- RLS 策略在 infra/pg/init/02-rls.sql（dispute_evidence 纳入通用租户隔离循环）；只用 migrate deploy。

-- 1) dispute 扩列（可空列先加，待回填后设置 NOT NULL）
ALTER TABLE "dispute" ADD COLUMN "supplier_id" UUID;
ALTER TABLE "dispute" ADD COLUMN "opened_by" UUID;
ALTER TABLE "dispute" ADD COLUMN "reason" VARCHAR(500);
ALTER TABLE "dispute" ADD COLUMN "escalated_at" TIMESTAMP(3);
ALTER TABLE "dispute" ADD COLUMN "closed_by" UUID;
ALTER TABLE "dispute" ADD COLUMN "closed_at" TIMESTAMP(3);
ALTER TABLE "dispute" ADD COLUMN "close_remark" VARCHAR(500);

-- 2) 既有争议单回填 supplier_id（来自关联差异）
UPDATE "dispute" d
SET "supplier_id" = r."supplier_id"
FROM "recon_diff" r
WHERE r."tenant_id" = d."tenant_id" AND r."id" = d."diff_id" AND d."supplier_id" IS NULL;

-- 3) 一 diff 一单唯一索引（D1 幂等建单锚点）
CREATE UNIQUE INDEX "ux_dispute_tenant_diff" ON "dispute"("tenant_id", "diff_id");

-- 4) 存量 DISPUTED 差异回填争议单（幂等；时间点取响应/建单时间 + 72h）
INSERT INTO "dispute" ("id", "tenant_id", "diff_id", "supplier_id", "opened_by", "reason", "status", "escalate_at", "created_at", "updated_at")
SELECT gen_random_uuid(), d."tenant_id", d."id", d."supplier_id", d."responded_by", d."respond_remark",
       'OPEN'::"DisputeStatus",
       COALESCE(d."responded_at", d."created_at") + interval '72 hours',
       COALESCE(d."responded_at", d."created_at"),
       COALESCE(d."responded_at", d."created_at")
FROM "recon_diff" d
WHERE d."status" = 'DISPUTED'
ON CONFLICT ("tenant_id", "diff_id") DO NOTHING;

-- 5) 供应商归属必填 + 供应商列表索引
ALTER TABLE "dispute" ALTER COLUMN "supplier_id" SET NOT NULL;
CREATE INDEX "dispute_tenant_id_supplier_id_status_idx" ON "dispute"("tenant_id", "supplier_id", "status");

-- 6) 复合外键防跨租户引用（与 recon_* 同款）
ALTER TABLE "dispute" ADD CONSTRAINT "dispute_tenant_id_diff_id_fkey" FOREIGN KEY ("tenant_id", "diff_id") REFERENCES "recon_diff"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "dispute" ADD CONSTRAINT "dispute_tenant_id_supplier_id_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "supplier"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 7) 证据元数据表（不存原文件名、不落 OCR 文本；object_key 仅服务端可见）
CREATE TABLE "dispute_evidence" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "dispute_id" UUID NOT NULL,
    "uploaded_by" UUID NOT NULL,
    "object_key" VARCHAR(512) NOT NULL,
    "content_type" VARCHAR(64) NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dispute_evidence_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "dispute_evidence_tenant_id_id_key" ON "dispute_evidence"("tenant_id", "id");
CREATE INDEX "dispute_evidence_tenant_id_dispute_id_created_at_idx" ON "dispute_evidence"("tenant_id", "dispute_id", "created_at");

ALTER TABLE "dispute_evidence" ADD CONSTRAINT "dispute_evidence_tenant_id_dispute_id_fkey" FOREIGN KEY ("tenant_id", "dispute_id") REFERENCES "dispute"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
