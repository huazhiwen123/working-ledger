-- W5 差异响应（L1，D3/D6 口径见 docs/W5供应商账号与差异响应设计方案.md §4.3）
-- recon_diff 增供应商响应留痕三列（可空）：谁（member.user_id）/何时/争议或确认备注。
-- 状态机仅 OPEN → ACCEPTED | DISPUTED（W6 争议闭环与 RESOLVED 写入归 W6）；只用 migrate deploy。

ALTER TABLE "recon_diff" ADD COLUMN "responded_by" UUID;
ALTER TABLE "recon_diff" ADD COLUMN "responded_at" TIMESTAMP(3);
ALTER TABLE "recon_diff" ADD COLUMN "respond_remark" VARCHAR(500);
