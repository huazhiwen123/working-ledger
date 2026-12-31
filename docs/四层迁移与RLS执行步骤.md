# 七层迁移（L0—L6）与 RLS 越权门禁执行步骤（完整可复制）

- 适用范围：本地开发、CI（GitHub Actions）、生产 Compose 三条路径。
- 依据：《架构规范（V2.0）》表 6-1（四层迁移顺序）、代码 5-8（RLS 策略）、报告 13.2（T-01—T-18 越权矩阵）；L4 认证查询层见 `docs/W2身份目录接member表迁移方案.md`（方案 A）；L5/L6 安全加固见 `docs/L5L6安全加固与漏洞排查.md`。
- 核心原则：**严格按 L0 → L1 → L2 → L3 → L4 → L5 → L6 顺序执行**；`02-rls.sql` / `03-triggers.sql` 必须在 L1 建表之后跑，否则表不存在必报错；`01-roles.sql` 的 `CREATE ROLE` 非幂等，只能对**空集群**执行一次。
- L4/L5/L6 例外：`04-auth.sql`、`05-security.sql`、`06-session.sql` 的函数都用 `LANGUAGE plpgsql`（创建时不解析表名），Compose 首启时随 pg initdb 先于 L1 建函数也可；测试/手工路径在 L3 之后执行。

## 0. 总览

| 层 | 脚本/命令 | 作用 | 执行身份 |
|---|---|---|---|
| L0 角色 | `infra/pg/init/01-roles.sql` | 建 `app_migrator / app_business / app_readonly` 三角色，授最小权限，`NOBYPASSRLS` | 超级用户 `postgres` |
| L1 结构 | `npx prisma migrate deploy --schema apps/api/prisma/schema.prisma` | 应用迁移：`20261231103000_init`（13 张业务表 + 5 枚举 + 复合外键）、`20261231163000_member_openid`（member.openid）、`20261231180000_app_session`（L6 会话表）、`20261231200000_timesheet_import`（W3：`import_batch` / `import_row_error` 两表 + `ImportStatus` 枚举 + `timesheet_item.source_import_id` 复合外键 + 部分唯一索引 `ux_import_batch_period`） | `app_migrator` |
| L2 策略 | `infra/pg/init/02-rls.sql` | 15 张业务表 `ENABLE + FORCE ROW LEVEL SECURITY` 并建隔离策略（含 W3 `import_batch` / `import_row_error`）；`app_session` 单独 deny-all + `REVOKE ALL`（`_prisma_migrations` 豁免） | 超级用户 |
| L3 逻辑 | `infra/pg/init/03-triggers.sql` | 3 个触发器（净额红线 / 薪资字段拦截 / 审计哈希链）+ 幂等唯一索引 + `REVOKE UPDATE, DELETE` | 超级用户 |
| L4 认证查询 | `infra/pg/init/04-auth.sql` | 2 个 `SECURITY DEFINER` 最小函数（`auth_lookup_member_by_openid` / `auth_lookup_member_by_user`，owner=postgres、固定 `search_path`、只返回 4 列、仅 `app_business` 可 EXECUTE）+ 末尾自检（owner/definer/search_path/授权） | 超级用户 `postgres`（**不能**用 `app_migrator`，FORCE RLS 下 owner 也查不到行） |
| L5 审计与安全事件 | `infra/pg/init/05-security.sql` | `audit_chain_verify(tenant_id)` 审计链逐行重算校验（SECURITY INVOKER，只能校验当前租户上下文）+ 自检；应用层越权写记 `CROSS_TENANT_WRITE` 事件入审计链 | 超级用户 `postgres` |
| L6 会话加固 | `infra/pg/init/06-session.sql` | 3 个 `SECURITY DEFINER` 最小函数（`session_bind` / `session_state` / `session_revoke`，读写 `app_session`，仅 `app_business` 可 EXECUTE）+ 自检 | 超级用户 `postgres` |
| 门禁 | `npm run test:rls` | 用 `app_business` 连接真实 PostgreSQL 跑 T-01—T-18 共 16 条 + W2 登录/身份目录 9 条 + L5/L6 4 条；未设 `TEST_DATABASE_URL` 时自动起临时库先跑七层（`scripts/rls-gate.sh`） | `app_business` |

## 1. 前置条件

- 空 PostgreSQL 实例（**空集群**：不能已有同名角色，不能已有同名库）。推荐 `postgres:15`，CI 固定 `postgres:15`；本机无 15 时脚本会回退 `postgres:17-alpine`，RLS/触发器/pgcrypto 行为一致。
- Node 24（`engines.node: ">=24 <25"`）与仓库依赖已安装（`npm ci`，会触发 `postinstall: prisma generate`）。
- `psql` 客户端（本地走 Docker 模式时在 `wl-node:24` 容器内，宿主不需要装）。
- 业务连接串用户名必须是 `app_business`（`apps/api/src/common/config.ts` 启动时强制校验）；迁移连接串用户名必须是 `app_migrator`。

## 2. 一键执行（推荐）

### 2.1 只跑七层 + RLS 门禁（约 20 秒）

```bash
npm run db:init:test:local      # = bash scripts/local-db-e2e.sh
```

脚本内部依次完成（`scripts/local-db-e2e.sh`）：

1. 选 PostgreSQL 镜像：优先本机已有 `postgres:15` → `postgres:17-alpine` → `postgres:17` → `postgres:16-alpine`，都没有则拉 `postgres:15`。
2. 起临时空实例 `wl-e2e-pg-<pid>-<rand>`（起完即删，`trap` 兜底清理，不碰本机 `wl_dev`）。
   - 默认 `WL_RUNNER=docker`（Windows 用这个）：临时库不映射宿主端口，测试运行容器 `--network container:$PG_NAME` 共享网络命名空间，脚本内 `-h localhost` 直接命中。
   - `WL_RUNNER=host`（CI 用）：临时库映射 `127.0.0.1:<随机 20000—39999>:5432`，并导出 `PGPORT` 给后续命令。
3. `CREATE DATABASE wl_test`。
4. 以 `app_migrator` 连接串执行 `infra/db-init-test.sh`：L0 → L1 → L2 → L3 → L4 → L5 → L6（04/05/06 用 postgres 连接执行）。
5. 以 `app_business` 连接串执行 `npm run test:rls`（`TEST_DATABASE_URL`），29 条用例（16 + 9 + 4）必须全过。
6. 打印 `== 通过：七层迁移 + RLS 门禁全绿` 并删除临时实例。

常用环境变量：`WL_RUNNER=docker|host`、`PG_IMAGE=postgres:15`、`RUNNER_IMAGE=wl-node:24`、`DEPS_VOLUME=wl_node_modules`、`SKIP_INSTALL=1`（依赖卷不完整时直接报错，不自动 `npm ci`）。

### 2.2 全量门禁（本地与 CI 同一条命令）

```bash
npm run verify
# = typecheck && lint && test && db:init:test:local && depcruise
```

第 4 步就是上面的七层迁移 + RLS 门禁，**不需要另外手动跑**。Windows 宿主默认 `WL_RUNNER=docker`，CI 设 `WL_RUNNER=host`。

## 3. 手工逐层执行（等价，便于排障与生产对照）

以下命令以「本机 Docker + `wl-node:24` 运行镜像 + 临时库 `wl_test`」为例，`<repo>` 换成本机仓库绝对路径。

```bash
# 0) 起一个空 PostgreSQL 实例
docker run -d --name wl-pg-fresh -e POSTGRES_PASSWORD=postgres postgres:15
docker exec wl-pg-fresh pg_isready -U postgres    # 等到 accepting connections
docker exec wl-pg-fresh psql -U postgres -d postgres -c 'CREATE DATABASE wl_test'

# 定义进入运行容器的快捷方式（与 local-db-e2e.sh 的 docker 模式一致）
run() { docker run --rm --network container:wl-pg-fresh \
  -v "<repo>:/app" -v wl_node_modules:/app/node_modules -w /app \
  -e PGPASSWORD=postgres "$@"; }
```

### L0 角色

```bash
run wl-node:24 psql -h localhost -U postgres -d wl_test -v ON_ERROR_STOP=1 \
  -v migrator_password='test_migrator_only' \
  -v business_password='test_business_only' \
  -v readonly_password='test_readonly_only' \
  -f infra/pg/init/01-roles.sql
```

要点：
- 口令通过 `psql -v` 传入，脚本内用 `:'migrator_password'` 引用；**不要**直接把 `01-roles.sql` 挂进 `docker-entrypoint-initdb.d`（变量未定义会失败），Compose 走 `infra/pg/init/00-init-roles.sql` 用 `\getenv` 转变量后再 `\i 01-roles.sql`。
- 库名不写死：用 `current_database()`，测试库 `wl_test` 与生产库 `working_ledger` 通用。
- 已删掉 L0 阶段对 `audit_log / billing_ledger` 的 `REVOKE`（此时表未建），统一在 L3 建表后执行。
- 已补 `GRANT CREATE ON SCHEMA public TO app_migrator` 与 `ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator ...`，否则 `app_migrator` 建的表不会自动授权给业务角色。

预期：`CREATE ROLE` ×3、`GRANT`、`ALTER ROLE`、`ALTER DEFAULT PRIVILEGES` 无报错。

### L1 结构（Prisma Migrate）

```bash
run wl-node:24 env \
  DATABASE_URL='postgresql://app_migrator:test_migrator_only@localhost:5432/wl_test?schema=public' \
  npx prisma migrate deploy --schema apps/api/prisma/schema.prisma
```

预期输出：`All migrations have been successfully applied.`；`apps/api/prisma/migrations/20261231103000_init/migration.sql` 应用成功，15 张业务表属主为 `app_migrator`。

### L2 策略（RLS）

```bash
run wl-node:24 psql -h localhost -U postgres -d wl_test -v ON_ERROR_STOP=1 -f infra/pg/init/02-rls.sql
```

预期：`CREATE EXTENSION`（pgcrypto，已存在则跳过）、每张表 `DROP POLICY`（首次运行时 NOTICE `policy ... does not exist, skipping` 属正常）+ `CREATE POLICY`、末尾两个自检 `DO` 块通过（任一表漏 `ENABLE/FORCE` 或漏策略会直接 `RAISE EXCEPTION`）。

### L3 逻辑（触发器与索引）

```bash
run wl-node:24 psql -h localhost -U postgres -d wl_test -v ON_ERROR_STOP=1 -f infra/pg/init/03-triggers.sql
```

预期：3 个触发器 `trg_assert_net_service_fee` / `trg_no_payroll_columns` / `trg_audit_chain` 创建成功，4 个索引创建，末尾 `REVOKE UPDATE, DELETE ON audit_log, billing_ledger FROM app_business` 与 `DO` 块完成。

### L4 认证查询（`04-auth.sql`）

```bash
run wl-node:24 psql -h localhost -U postgres -d wl_test -v ON_ERROR_STOP=1 -f infra/pg/init/04-auth.sql
```

预期：2 个 `CREATE FUNCTION` + 2 个 `REVOKE` + 2 个 `GRANT` + 末尾自检 `DO` 块通过。要点：
- 必须由超级用户 `postgres` 执行（owner=postgres 才能绕过 `FORCE RLS`）；函数只按精确键查 `ACTIVE` 成员并返回 `tenant_id / user_id / role_codes / tenant_status` 4 列，不含 `phone_masked` 等 PII。
- `REVOKE ALL FROM PUBLIC` 后只授 `app_business` EXECUTE；`app_readonly` 不可执行；自检不满足即 `RAISE EXCEPTION`（`AUTH_FN_INCOMPLETE` / `AUTH_FN_GRANT_MISSING` / `AUTH_FN_GRANT_TOO_WIDE`）。
- 函数可重复执行（`CREATE OR REPLACE`）；`member.openid` 列由 L1 迁移 `20261231163000_member_openid` 添加。

### L5 审计与安全事件（`05-security.sql`）

```bash
run wl-node:24 psql -h localhost -U postgres -d wl_test -v ON_ERROR_STOP=1 -f infra/pg/init/05-security.sql
```

预期：1 个 `CREATE FUNCTION`（`audit_chain_verify`）+ `REVOKE`/`GRANT` + 末尾自检 `DO` 块通过。要点：
- `audit_chain_verify(p_tenant_id)` 用 `SECURITY INVOKER`（受 RLS 约束），只能校验 `current_setting('app.tenant_id')` 对应的租户，传别的租户 id 返回 `false`；逐行按 `created_at, id` 重算 sha256 并核对 `prev_hash` 串联。
- 应用层：写操作命中不到本租户资源时，`TimesheetService` 在当前租户 `audit_log` 记一条 `CROSS_TENANT_WRITE` 事件（`resource_id` 为目标 id、`actor_id` 为发起人、`payload_hash` 为请求体 sha256），响应仍统一 404（不引入存在性探针，避免跨租户探测）。
- 事件写入失败只记服务端日志 `SECURITY_EVENT_WRITE_FAILED`，不掩盖 404。

### L6 会话加固（`06-session.sql`）

```bash
run wl-node:24 psql -h localhost -U postgres -d wl_test -v ON_ERROR_STOP=1 -f infra/pg/init/06-session.sql
```

预期：3 个 `CREATE FUNCTION`（`session_bind` / `session_state` / `session_revoke`）+ `REVOKE`/`GRANT` + 末尾自检 `DO` 块通过。要点：
- 依赖 L1 迁移 `20261231180000_app_session` 已建 `app_session` 表；`02-rls.sql` 已对该表 `ENABLE + FORCE RLS` + deny-all + `REVOKE ALL FROM app_business, app_readonly`，业务角色直连一律被拒。
- 三个函数 owner=postgres、`SECURITY DEFINER`、固定 `search_path`，只授 `app_business` EXECUTE；`session_state` 只返回 `user_id / revoked / expired` 三列。
- 应用：`DbSessionStore`（默认，`SESSION_STORE=db`）经函数读写，重启不丢；`SESSION_STORE=memory` 仅本地单测。

> 等价入口：`infra/db-init-test.sh` 把 L0—L6 串起来（`DATABASE_URL` 指向 `app_migrator` 即可；L4/L5/L6 用其内置的 postgres 连接），一键脚本与 CI 都调它。

### 七层完成后自检（建议每次迁移后核对）

```bash
# 16 张表（15 业务表 + app_session）全部 ENABLE + FORCE RLS
docker exec wl-pg-fresh psql -U postgres -d wl_test -tAc "
  select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname='public' and c.relkind='r' and c.relname <> '_prisma_migrations'
    and c.relrowsecurity and c.relforcerowsecurity"          -- 期望 16

# 三个角色均非超级用户、不可绕过 RLS
docker exec wl-pg-fresh psql -U postgres -d wl_test -tAc "
  select rolname||':'||rolsuper||':'||rolbypassrls from pg_roles
  where rolname like 'app_%' order by 1"                     -- 期望 3 行，均 false:false

# 业务触发器 3 个
docker exec wl-pg-fresh psql -U postgres -d wl_test -tAc "
  select count(*) from pg_trigger where not tgisinternal"   -- 期望 3

# L4/L5/L6 函数：owner=postgres、SECURITY DEFINER、固定 search_path
docker exec wl-pg-fresh psql -U postgres -d wl_test -tAc "
  select proname||':'||pg_get_userbyid(proowner)||':'||prosecdef||':'||coalesce(proconfig::text,'')
  from pg_proc where proname like 'auth_lookup_member_by_%'
     or proname in ('audit_chain_verify','session_bind','session_state','session_revoke') order by 1"
# 期望 6 行：auth_lookup_* ×2、session_* ×3 为 postgres:true；audit_chain_verify 为 postgres:false（SECURITY INVOKER）；proconfig 均含 search_path=public, pg_temp
```

### RLS 越权门禁

```bash
run wl-node:24 env \
  TEST_DATABASE_URL='postgresql://app_business:test_business_only@localhost:5432/wl_test?schema=public' \
  npm run -s test:rls
```

预期：`t01-t14.test.ts (16)`、`w2-auth.test.ts (9)`、`l5l6-security.test.ts (4)` 全部通过（T-01/02 401、T-03/04 404、T-05—T-10 403、T-11 TTL ≤600s、T-12 body 越权被忽略 200、T-13 会话换绑 401、T-14 并发不串租户、T-15 无会话变量 0 行、T-16 跨租户 INSERT 被 WITH CHECK 拒绝、T-17 `audit_log` 禁改、T-18 非法 PAYROLL 科目被拒绝）。

清理：`docker rm -f wl-pg-fresh`。

## 4. 生产 / Compose 路径（与本地等价）

- `infra/pg/init/00-init-roles.sql` 在 PG 首启（空数据卷）时由 `docker-entrypoint-initdb.d` 执行：超级用户建 `pgcrypto` → `\getenv` 读 `PG_MIGRATOR_PASSWORD / PG_BUSINESS_PASSWORD / PG_READONLY_PASSWORD` → `\i /opt/wl/01-roles.sql`（即 L0）。
- `infra/pg/init/04-auth.sql`、`05-security.sql`、`06-session.sql` 同时挂载为 `docker-entrypoint-initdb.d/01-auth.sql`、`02-security.sql`、`03-session.sql`（排在 00 之后）：以 postgres 建 L4/L5/L6 函数（plpgsql 延迟解析表名，可先于 L1 建表）。
- `api` 容器入口 `infra/api-entrypoint.sh`：等 pg 可连接 → `prisma migrate deploy`（`MIGRATE_DATABASE_URL`，即 L1）→ `psql` 执行 `02-rls.sql`（L2）→ `psql` 执行 `03-triggers.sql`（L3）→ `node apps/api/dist/main.js`。entrypoint **不执行 L4**（不持有超级用户凭证）。
- **已有数据卷升级**（initdb 不会重跑）：需手工以 postgres 执行一次 L4/L5/L6（04/05/06），并跑 L1 新迁移（由 api 容器入口自动完成）；**完整步骤（执行 → 函数自检 → 授权核对）已写在 `infra/docker-compose.yml` 的 `pg` 服务注释里**，可直接照抄：
  ```bash
  for f in 04-auth.sql 05-security.sql 06-session.sql; do
    docker compose -f infra/docker-compose.yml exec -T pg \
      psql -U postgres -d working_ledger -v ON_ERROR_STOP=1 < "infra/pg/init/$f"
  done
  ```
- 注意：`psql` 用 `MIGRATE_DATABASE_URL` 时要去掉 `?schema=public`（libpq 不认该查询参数），entrypoint 已做处理。
- 首启命令：`docker compose -f infra/docker-compose.yml up -d`（详见 `docs/W1业务模块交付与门禁状态.md` 第 7 节）。

## 5. 自动触发（不需要手动跑）

- **CI 主流水线**：`.github/workflows/verify.yml` 在 `push`（main）、`pull_request`、`workflow_dispatch` 以及每日定时（`schedule`，北京时间 02:00）自动执行 `npm run verify`，其中第 4 步就是 `db:init:test:local`（临时空库 → 七层迁移 → `test:rls` 29 条 → 删实例）。任何一次推送都会跑，失败即红。
- **CI 独立门禁**：`.github/workflows/rls-gate.yml`（`rls-gate`）在同样四种触发下单独跑 `npm run test:rls`（临时空库 → 七层迁移 → 越权门禁），Actions 页面可直接看到独立的 RLS 门禁结果。
- **本地**：`npm run test:rls` 已改为自动触发入口（`scripts/rls-gate.sh`）：
  - 未设置 `TEST_DATABASE_URL`：自动走 `scripts/local-db-e2e.sh` 起临时空库 → 七层迁移 → 29 条用例 → 清理，一条命令即可，无需手工建库或预置连接串；
  - 已设置 `TEST_DATABASE_URL`（由 `local-db-e2e.sh`、CI 或手工指定）：直接对该库跑 vitest 用例。
  - 想只跑「七层 + 门禁」也可以 `npm run db:init:test:local`；跑全量门禁用 `npm run verify`。

## 6. 常见错误与处理

| 现象 | 原因 | 处理 |
|---|---|---|
| `role "app_migrator" already exists` | `01-roles.sql` 非幂等，实例非空 | 换空实例/空数据卷，或先手工 `DROP ROLE` 三个角色并 `DROP DATABASE` |
| L0 报 `relation "audit_log" does not exist` | 把旧版 `01-roles.sql` 挂进了 `initdb.d` 或脚本被改回旧版 | 确认 `01-roles.sql` 已删除 L0 的 `REVOKE`，Compose 走 `00-init-roles.sql` |
| `permission denied for schema public`（L1 建表） | `app_migrator` 缺 schema `CREATE` | 确认 `01-roles.sql` 含 `GRANT CREATE ON SCHEMA public TO app_migrator` |
| 建表成功但 `app_business` 查表 `permission denied` | 缺 `ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator` | 确认 `01-roles.sql` 末尾四条 `ALTER DEFAULT PRIVILEGES` 齐全 |
| L2 自检 `DO` 块抛异常 | 有表漏 `ENABLE/FORCE RLS` 或漏策略 | 看异常消息里的表名，检查是否新增表未加入 `02-rls.sql` |
| `psql: ... :"migrator_password" not defined` | 直接用 psql 跑 `01-roles.sql` 未传 `-v` 变量 | 按 L0 命令补 `-v migrator_password=... -v business_password=... -v readonly_password=...` |
| `invalid URI query parameter: "schema"`（entrypoint 的 psql） | libpq 不认 Prisma 的 `?schema=public` | psql 连接串去掉查询参数（entrypoint 已处理；手工命令同理） |
| 宿主 `npm run test:rls` 报 `RLS_TEST_DB_UNAVAILABLE`（Windows） | WDAC 拦截 Prisma 原生引擎（旧行为：宿主直连已有库） | 用默认 `WL_RUNNER=docker` 跑（`npm run test:rls` 自动走容器，已实测通过）或 CI |
| `npm run db:init:test:local` 报 Docker 未就绪 | Docker Desktop 未启动 | 启动 Docker 后重跑，或 CI 用 `WL_RUNNER=host` |
| 拉 `postgres:15` 卡住 | Docker Hub 网络慢 | 换镜像源或预拉本地；脚本会优先使用本机已有镜像 |
| L4 报 `AUTH_FN_INCOMPLETE` / `AUTH_FN_GRANT_*` | 函数 owner 不是 postgres、缺 SECURITY DEFINER/search_path，或授权给错角色 | 确认以 `postgres` 连接执行 `04-auth.sql`；脚本末尾自检会指出具体项 |
| 登录报 `function auth_lookup_member_by_openid(text) does not exist` | 已有数据卷没重跑 initdb，L4 未建；或 pg 是外部托管未执行 04 | 按第 4 节手工以 postgres 执行一次 `infra/pg/init/04-auth.sql` |
| 微信登录 401（成员明明存在） | `member.openid` 未回填、`status<>'ACTIVE'`、租户 `SUSPENDED/CLOSED`，或 openid 命中多条（唯一索引防止新增） | 按 `docs/W2身份目录接member表迁移方案.md` §5 步骤 4 回填；查服务日志 `LOGIN_REJECTED` 原因 |
| L5 报 `AUDIT_FN_INCOMPLETE` / `AUDIT_FN_GRANT_*` | `audit_chain_verify` owner 不是 postgres、缺 search_path 或授权错 | 以 `postgres` 重跑 `05-security.sql` |
| L6 报 `SESSION_FN_INCOMPLETE` / `SESSION_FN_GRANT_*` | 会话函数 owner/search_path/授权不符 | 以 `postgres` 重跑 `06-session.sql` |
| 会话报 `function session_bind(uuid,uuid,integer) does not exist` 或 `permission denied for table app_session` | 已有数据卷未执行 06；或 L1 迁移 `20261231180000_app_session` 未应用 | 先让 api 入口跑 L1 迁移，再按第 4 节手工执行 06 |
| 登录报 429 `RATE_LIMITED` | 同一 IP 60 秒内登录请求超过 `LOGIN_RATE_LIMIT_PER_MIN`（默认 20）；窗口存 Redis（`RATE_LIMIT_STORE=redis`，key `wl:rl:<ip>:<路由>`） | 等待窗口滑过；按需调整该环境变量（测试可设小值验证）；可用 `redis-cli --scan --pattern 'wl:rl:*'` 查看或清理 |
