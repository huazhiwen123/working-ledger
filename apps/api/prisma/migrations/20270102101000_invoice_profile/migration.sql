-- W7 步骤 1：发票信息登记表（D7 默认草案，见 docs/W7订阅计费与净额台账设计方案.md §4.6）
-- 最小化字段：抬头 / 税号 / 收票邮箱；不存开户行、账号、地址、电话（开票流程归 W8/另立）。
-- 一租户一档（tenant_id UNIQUE，upsert 口径）；tax_no/email 出参一律脱敏，不返回原文；
-- updated_by 取上下文 userId，写操作经 AuditInterceptor 记摘要（payload_hash），不落原文。

-- CreateTable
CREATE TABLE "invoice_profile" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "tax_no" VARCHAR(20) NOT NULL,
    "email" VARCHAR(120) NOT NULL,
    "updated_by" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3),

    CONSTRAINT "invoice_profile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "invoice_profile_tenant_id_key" ON "invoice_profile"("tenant_id");
CREATE UNIQUE INDEX "invoice_profile_tenant_id_id_key" ON "invoice_profile"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "invoice_profile" ADD CONSTRAINT "invoice_profile_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
