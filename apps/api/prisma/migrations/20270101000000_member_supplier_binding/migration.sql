-- W5 供应商账号与差异响应：member↔supplier 绑定（L1，D1 口径见 docs/W5供应商账号与差异响应设计方案.md）
-- 一名成员至多绑定一家供应商（列可空，null=未绑定）；复合外键 (tenant_id, supplier_id) 防跨租户绑定（与 recon_* 同款）。
-- 只用 migrate deploy，不用 migrate dev；索引命名沿用 Prisma 默认风格。

ALTER TABLE "member" ADD COLUMN "supplier_id" UUID;

CREATE INDEX "member_tenant_id_supplier_id_idx" ON "member"("tenant_id", "supplier_id");

ALTER TABLE "member" ADD CONSTRAINT "member_tenant_id_supplier_id_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "supplier"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
