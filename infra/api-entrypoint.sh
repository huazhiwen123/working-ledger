#!/usr/bin/env bash
# infra/api-entrypoint.sh —— api 容器入口：等 PG 就绪 → 四层迁移的 L1/L2/L3 → 启动 API
# L0（角色）由 pg 容器首启执行 infra/pg/init/00-init-roles.sql → 01-roles.sql 完成。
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

echo "[entrypoint] 启动 API（NODE_ENV=${NODE_ENV:-prod}，PORT=${PORT:-3000}）"
exec node dist/api/main.js
