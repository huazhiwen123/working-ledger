#!/usr/bin/env bash
# CI 测试库初始化：按文件名顺序执行角色 → 结构 → RLS → 触发器 → L4 认证函数 → L5 安全校验 → L6 会话函数
set -euo pipefail
export PGPASSWORD="${PGPASSWORD:-postgres}"
PSQL="psql -h localhost -U postgres -d wl_test -v ON_ERROR_STOP=1"

$PSQL -v migrator_password='test_migrator_only' \
      -v business_password='test_business_only' \
      -v readonly_password='test_readonly_only' \
      -f infra/pg/init/01-roles.sql

# L1 结构由 Prisma Migrate 生成（首次需 npx prisma migrate deploy）
npx prisma migrate deploy --schema apps/api/prisma/schema.prisma

$PSQL -f infra/pg/init/02-rls.sql
$PSQL -f infra/pg/init/03-triggers.sql
# L4 认证查询层（owner=postgres；函数创建后自检 owner/SECURITY DEFINER/授权）
$PSQL -f infra/pg/init/04-auth.sql
# L5 安全事件与审计链校验（audit_chain_verify）
$PSQL -f infra/pg/init/05-security.sql
# L6 会话持久化函数（session_bind / session_state / session_revoke）
$PSQL -f infra/pg/init/06-session.sql
# W6 超期升级跨租户扫描函数（dispute_due_tenants，owner=postgres 的 SECURITY DEFINER）
$PSQL -f infra/pg/init/07-dispute-sweep.sql
# W7 支付回调租户解析函数（billing_tenant_for_order，owner=postgres 的 SECURITY DEFINER）
$PSQL -f infra/pg/init/08-billing-callback.sql
