#!/usr/bin/env bash
# infra/api-entrypoint.sh —— api 容器入口：等 PG 就绪 → 迁移 L1/L2/L3 → 启动 API
# L0（角色）与 L4—L7（认证查询/审计校验/会话/争议超期扫描/支付回调解析函数，owner=postgres）由 pg 容器首启执行
# 00-init-roles.sql → 01-roles.sql / 04-auth.sql / 05-security.sql / 06-session.sql / 07-dispute-sweep.sql / 08-billing-callback.sql 完成；
# 已有数据卷不会重跑 initdb，升级时需手工以 postgres 执行一次 04—08（步骤见 docker-compose.yml 的 pg 注释）。
# 迁移用 app_migrator（MIGRATE_DATABASE_URL，仅本脚本使用）；运行时用 app_business（DATABASE_URL，受 RLS）。
set -euo pipefail

SCHEMA="apps/api/prisma/schema.prisma"
PG_HOST="${PGHOST:-pg}"
PG_PORT="${PGPORT:-5432}"
MIGRATE_URL="${MIGRATE_DATABASE_URL:?MIGRATE_DATABASE_URL 未配置}"
# libpq 不认 Prisma 的 ?schema=public 查询参数，psql 用去掉查询串的连接串
PSQL_URL="${MIGRATE_URL%%\?*}"

echo "[entrypoint] 等待 PostgreSQL ${PG_HOST}:${PG_PORT} 可连接 ..."
until pg_isready -h "$PG_HOST" -p "$PG_PORT" -q; do sleep 1; done

echo "[entrypoint] L1: prisma migrate deploy"
DATABASE_URL="$MIGRATE_URL" node_modules/.bin/prisma migrate deploy --schema "$SCHEMA"

echo "[entrypoint] L2: 02-rls.sql"
psql "$PSQL_URL" -v ON_ERROR_STOP=1 -q -f infra/pg/init/02-rls.sql

echo "[entrypoint] L3: 03-triggers.sql"
psql "$PSQL_URL" -v ON_ERROR_STOP=1 -q -f infra/pg/init/03-triggers.sql

echo "[entrypoint] 启动 API（NODE_ENV=${NODE_ENV:-prod}，PORT=${PORT:-3000}，AUTH_DIRECTORY=${AUTH_DIRECTORY:-db}）"
exec node apps/api/dist/main.js
