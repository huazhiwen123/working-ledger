#!/usr/bin/env bash
# scripts/local-db-e2e.sh —— 一键：临时空库 → 七层迁移（L0—L6）→ RLS 越权门禁 → 自动清理
# 用法：npm run db:init:test:local
# 可选环境变量：
#   WL_RUNNER      docker（默认，宿主只需 Docker，Windows 用这个）| host（宿主已有 node+npm+psql，CI 用这个）
#   PG_IMAGE       PostgreSQL 镜像；默认自动选本机已有镜像（优先 postgres:15，其次 postgres:17-alpine），都没有则拉 postgres:15
#   RUNNER_IMAGE   docker 模式的测试运行镜像；默认 wl-node:24，不存在则用 infra/test/Dockerfile 构建
#   DEPS_VOLUME    docker 模式的依赖卷；默认 wl_node_modules（首次为空时自动 npm ci）
#   SKIP_INSTALL   docker 模式下置 1 时缺依赖直接报错，不自动 npm ci
set -euo pipefail

# Git Bash（MSYS）下禁止把容器内路径 /app 改写成 Windows 路径
export MSYS_NO_PATHCONV=1

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# 宿主机路径给 docker -v 用：Git Bash 下转成 D:/... 形式，Linux/macOS 原样
if command -v cygpath >/dev/null 2>&1; then
  ROOT_DOCKER="$(cygpath -m "$ROOT")"
else
  ROOT_DOCKER="$ROOT"
fi

[ -f "$ROOT/infra/db-init-test.sh" ] || { echo "找不到 infra/db-init-test.sh：请在仓库内运行该脚本" >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "Docker 未就绪：请先启动 Docker Desktop / dockerd，再重跑 npm run db:init:test:local" >&2; exit 1; }

RUNNER="${WL_RUNNER:-docker}"
case "$RUNNER" in
  docker|host) ;;
  *) echo "WL_RUNNER 只能是 docker 或 host（当前：$RUNNER）" >&2; exit 1 ;;
esac

# 1) 选 PostgreSQL 镜像：本机已有优先（离线可跑），否则拉取
PG_IMAGE="${PG_IMAGE:-}"
if [ -z "$PG_IMAGE" ]; then
  for img in postgres:15 postgres:17-alpine postgres:17 postgres:16-alpine; do
    if docker image inspect "$img" >/dev/null 2>&1; then PG_IMAGE="$img"; break; fi
  done
fi
if [ -z "$PG_IMAGE" ]; then
  PG_IMAGE="postgres:15"
  if ! docker pull "$PG_IMAGE" >/dev/null 2>&1; then
    echo "拉取 $PG_IMAGE 失败，回退 postgres:17-alpine" >&2
    PG_IMAGE="postgres:17-alpine"
  fi
fi
if ! docker image inspect "$PG_IMAGE" >/dev/null 2>&1; then docker pull "$PG_IMAGE"; fi
echo "== 运行方式：$RUNNER；PostgreSQL 镜像：$PG_IMAGE"

# 2) docker 模式：准备测试运行镜像（node + bash + psql + openssl）与依赖卷
if [ "$RUNNER" = "docker" ]; then
  RUNNER_IMAGE="${RUNNER_IMAGE:-wl-node:24}"
  if ! docker image inspect "$RUNNER_IMAGE" >/dev/null 2>&1; then
    echo "== 构建测试运行镜像 $RUNNER_IMAGE（infra/test/Dockerfile）"
    docker build -t "$RUNNER_IMAGE" -f "$ROOT_DOCKER/infra/test/Dockerfile" "$ROOT_DOCKER/infra/test" >/dev/null
  fi
  DEPS_VOLUME="${DEPS_VOLUME:-wl_node_modules}"
  docker volume inspect "$DEPS_VOLUME" >/dev/null 2>&1 || docker volume create "$DEPS_VOLUME" >/dev/null
else
  # host 模式：直接用宿主 node/npm/psql（CI 的 ubuntu-latest 均自带）
  for bin in node npm psql bash; do
    command -v "$bin" >/dev/null 2>&1 || { echo "host 模式缺少 $bin；请改用 WL_RUNNER=docker" >&2; exit 1; }
  done
fi

PG_NAME="wl-e2e-pg-$$-$RANDOM"
cleanup() {
  docker rm -f "$PG_NAME" >/dev/null 2>&1 || true
  echo "== 已清理临时实例 $PG_NAME"
}
trap cleanup EXIT INT TERM

# 3) 起临时空库（起完即删，不碰本机 wl_dev）
DB_PORT=5432
if [ "$RUNNER" = "docker" ]; then
  # 与运行容器共享网络命名空间，脚本内 -h localhost 直接命中，无需映射宿主端口
  docker run -d --name "$PG_NAME" \
    -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=postgres "$PG_IMAGE" >/dev/null
else
  # host 模式经宿主回环访问：随机高端口，避免撞上开发机已有的 5432
  started=0
  for _ in 1 2 3 4 5; do
    DB_PORT=$(( 20000 + RANDOM % 20000 ))
    if docker run -d --name "$PG_NAME" -p "127.0.0.1:${DB_PORT}:5432" \
         -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=postgres "$PG_IMAGE" >/dev/null 2>&1; then
      started=1; break
    fi
    docker rm -f "$PG_NAME" >/dev/null 2>&1 || true
  done
  [ "$started" = "1" ] || { echo "临时 PostgreSQL 启动失败（端口 20000—40000 均不可用）" >&2; exit 1; }
  export PGPORT="$DB_PORT"
fi
for i in $(seq 1 60); do
  docker exec "$PG_NAME" pg_isready -U postgres -q 2>/dev/null && break
  if [ "$i" = 60 ]; then echo "PostgreSQL 启动超时" >&2; exit 1; fi
  sleep 1
done

# 4) 统一命令入口：docker 模式进运行容器，host 模式直接在本机仓库根执行
if [ "$RUNNER" = "docker" ]; then
  run_cmd() {
    docker run --rm --network "container:$PG_NAME" \
      -v "$ROOT_DOCKER:/app" -v "$DEPS_VOLUME:/app/node_modules" -w /app \
      "$RUNNER_IMAGE" "$@"
  }
else
  run_cmd() { ( cd "$ROOT" && "$@" ); }
fi

# 5) docker 模式依赖检查（缺/与 package-lock.json 不一致则 npm ci + prisma generate）；host 模式用宿主已装依赖
if [ "$RUNNER" = "docker" ]; then
  if command -v sha256sum >/dev/null 2>&1; then
    LOCK_SHA="$(sha256sum "$ROOT/package-lock.json" | awk '{print $1}')"
  else
    LOCK_SHA="$(shasum -a 256 "$ROOT/package-lock.json" | awk '{print $1}')"
  fi
  NEED_INSTALL=0
  run_cmd sh -c 'test -x node_modules/.bin/vitest && test -d node_modules/.prisma/client && test -x node_modules/@prisma/engines/schema-engine-linux-musl-openssl-3.0.x' 2>/dev/null || NEED_INSTALL=1
  if [ "$NEED_INSTALL" = "0" ]; then
    STAMP="$(run_cmd sh -c 'cat node_modules/.wl-lock-sha 2>/dev/null' 2>/dev/null || true)"
    [ "$STAMP" = "$LOCK_SHA" ] || NEED_INSTALL=1
  fi
  if [ "$NEED_INSTALL" = "1" ]; then
    if [ "${SKIP_INSTALL:-0}" = "1" ]; then echo "依赖卷 $DEPS_VOLUME 为空/与 package-lock.json 不一致，且 SKIP_INSTALL=1" >&2; exit 1; fi
    echo "== 依赖卷 $DEPS_VOLUME 为空/与 package-lock.json 不一致，容器内安装依赖（约 1—3 分钟）"
    run_cmd sh -c "npm ci --no-audit --no-fund && npx prisma generate --schema apps/api/prisma/schema.prisma && printf '%s' '$LOCK_SHA' > node_modules/.wl-lock-sha"
  fi
fi

# 6) 建库 + 七层迁移（角色 → 迁移建表 → RLS → 触发器 → L4 认证函数 → L5 审计校验 → L6 会话函数）
MIGRATOR_URL="postgresql://app_migrator:test_migrator_only@localhost:${DB_PORT}/wl_test?schema=public"
BUSINESS_URL="postgresql://app_business:test_business_only@localhost:${DB_PORT}/wl_test?schema=public"

echo "== 建空库 wl_test"
run_cmd env PGPASSWORD=postgres psql -h localhost -U postgres -d postgres -v ON_ERROR_STOP=1 -q -c 'CREATE DATABASE wl_test'

echo "== 七层迁移（infra/db-init-test.sh）"
run_cmd env PGPASSWORD=postgres DATABASE_URL="$MIGRATOR_URL" bash infra/db-init-test.sh

# 7) 用刚建好的库跑 RLS 越权门禁（真实 PostgreSQL，禁止 mock）
echo "== 越权门禁（npm run test:rls）"
run_cmd env TEST_DATABASE_URL="$BUSINESS_URL" npm run -s test:rls

echo "== 通过：七层迁移 + RLS 门禁全绿（库 $PG_IMAGE / 临时实例已清理）"
