#!/usr/bin/env bash
# scripts/rls-gate.sh —— RLS 越权门禁（自动触发入口）
# 用法：npm run test:rls
#   - 已设置 TEST_DATABASE_URL（由 local-db-e2e.sh / CI 传入）：直接对已有测试库跑用例
#   - 未设置：自动走 scripts/local-db-e2e.sh（临时空库 → 七层迁移 L0—L6 → test:rls → 清理）
# 这样本地只跑一条 `npm run test:rls` 即可，无需手工建库或预置连接串。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [ -n "${TEST_DATABASE_URL:-}" ]; then
  cd "$ROOT"
  exec npx vitest run --config apps/api/test/rls/vitest.rls.config.ts "$@"
fi

exec bash "$ROOT/scripts/local-db-e2e.sh" "$@"
