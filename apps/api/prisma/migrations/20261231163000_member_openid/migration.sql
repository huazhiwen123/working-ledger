-- W2 身份目录接 member 表：openid 映射（L1 结构，方案见 docs/W2身份目录接member表迁移方案.md）
-- 口径 D1：一个微信 openid 同时只绑定一条 ACTIVE 成员记录。
-- 部分唯一索引 Prisma schema 无法声明（不写 @unique），由本迁移手写维护；只用 migrate deploy，不用 migrate dev。

ALTER TABLE "member" ADD COLUMN "openid" TEXT;

CREATE UNIQUE INDEX "ux_member_openid_active"
  ON "member" ("openid")
  WHERE "openid" IS NOT NULL AND "status" = 'ACTIVE';

CREATE INDEX "member_user_id_idx" ON "member" ("user_id");
