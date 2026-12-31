# W2 身份目录接 member 表 —— 迁移方案

- 状态：**已按方案 A 实施（2026-12-31，D1—D3 已确认）**：`member.openid` 迁移、L4 `04-auth.sql`、`PrismaAuthRepository`、`AUTH_DIRECTORY`/`AUTH_DEV_LOGIN` 开关、测试与文档均已落地，`npm run verify` 全绿；剩余为存量 openid 回填（§5 步骤 4）与已有数据卷手工执行 L4（§5 步骤 3）。
- 关联：`docs/W2登录与租户上下文交付状态.md` 第 4 节待办第 1 条；`docs/四层迁移与RLS执行步骤.md`
- 目标：把登录身份目录从内存 `InMemoryAuthRepository` 换成真实 PostgreSQL `member` 表，**不削弱现有 RLS 隔离**，`AuthService` 与 HTTP 接口保持兼容。

## 1. 现状与硬约束

| 事实 | 影响 |
|---|---|
| `member` 表字段：`id`、`tenant_id`、`user_id`、`phone_masked`、`role_codes TEXT[]`、`status`、`created_at`；**无 openid 列**；`(tenant_id, phone_masked)` 唯一，`user_id` 无唯一约束 | 需新增 openid 列与索引；账号登录按 `user_id` 查也可能命中多行 |
| 13 张业务表全部 `ENABLE + FORCE RLS`（`02-rls.sql`），`app_business` 为 `NOBYPASSRLS` | **登录发生在会话建立前，没有 `app.tenant_id`**；直接 `SELECT member` 恒为 0 行，不能靠 `withTenant()` 查身份 |
| 现有角色：`app_migrator`（表 owner，不绕过 RLS）、`app_business`、`app_readonly` | 表 owner 在 FORCE RLS 下同样受策略约束；普通函数/视图无法绕过 |
| 迁移分层：L0 角色 → L1 Prisma 建表 → L2 RLS → L3 触发器；L2 自检要求 public 下每张表都有 ENABLE+FORCE+策略 | 新增认证查询对象不能破坏该自检；不得新增无策略的表 |
| `AuthService` 只依赖 `findIdentity(userId)` / `findByOpenId(openId)` 两个方法，返回 `{ tenantId, userId, roles, openId }` | 替换实现即可，服务与接口不动 |
| 登录后 `tenantId` 只由服务端身份目录映射进票据（T-12），不取 body/query/header | 登录响应不引入任何客户端可控租户参数 |
| `POST /v1/auth/session` 当前仅凭 `userId` 即发会话，无凭证校验 | 开发/测试占位；接库前必须加环境开关，prod 禁用（见 §6） |

## 2. 目标与非目标

**目标**
1. `member` 表增 `openid` 列与约束，作为小程序登录映射；账号登录按 `user_id` 查 `member`。
2. 提供**唯一且最小**的无租户上下文读取通道（L4 认证查询层），不放开 `member` 表给 `app_business` 越权读。
3. 登录失败口径不泄漏身份存在性：未登记、成员停用、租户停用统一 `401 AUTH_REQUIRED`（内部日志区分原因）。
4. 角色白名单过滤：`role_codes` 中非法值丢弃，全部非法则空权限（默认拒绝）。
5. 新增真实 PG 端到端用例 + 函数权限自检；更新迁移文档为「五层（L0—L4）」。

**非目标（另立任务）**
- 真实微信 AppID/secret 联调（W0 第 2 项，公司注册 + 微信认证后）。
- 手机号/短信验证码/密码等真实账号登录凭证体系（当前 `/v1/auth/session` 仅为开发入口）。
- 会话存储持久化（Redis/会话表，接口已抽象，另项）。
- 一人多租户的「选择租户」两阶段登录（本期口径见 D1，升级路径见 §7）。
- 登录审计写 `audit_log`（W4 安全事件补齐，见 §8）。

## 3. 方案选型：无租户上下文如何读 `member`

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| **A. SECURITY DEFINER 最小函数（推荐）** | 新增 `04-auth.sql`，由超级用户 `postgres` 建 2 个 `SECURITY DEFINER` 函数（按 openid / user_id 精确查），只返回最小列；`REVOKE ALL FROM PUBLIC`，只 `GRANT EXECUTE TO app_business` | 不新增角色、不新增连接与凭证；暴露面仅为「按精确键查 ACTIVE 成员」的最小字段；`app_business` 对 `member` 的直接查询仍被 RLS 挡成 0 行；应用只多一个 `$queryRaw` 调用 | 函数 owner 为超级用户，是 RLS 之外唯一口子，须靠自检 SQL + 用例 + 评审守住（函数固定 `search_path`、无动态 SQL、无 PII 列） | **采用** |
| B. 认证专用角色 + 专用策略 | 新增 `app_auth` 角色，`member`/`tenant` 加 `CREATE POLICY ... FOR SELECT TO app_auth USING (true)`，应用第二条连接/第二个 PrismaClient | 无 definer 函数，职责直观 | 等于给一条凭证开放**全表所有租户**的 member 读取；新增角色、口令、连接池、env 与 compose 配置；凭证泄露面更大 | 备选，不采用 |
| C. 迁移里建函数（owner=`app_migrator`） | 由 L1 Prisma 迁移创建函数 | 少一个脚本 | FORCE RLS 下表 owner 仍受策略约束，函数内查不到行；给 `app_migrator` 加 `BYPASSRLS` 等于让 api 容器持有的迁移凭证可绕过全部 RLS，不可接受 | 否决 |

### 为什么 L4 由 `postgres` 执行、且函数用 `plpgsql`

- 函数必须 `owner = postgres`（超级用户）才能绕过 `FORCE RLS`；`app_migrator` 无权限 `ALTER FUNCTION OWNER TO postgres`，entrypoint 也不应持有超级用户凭证。
- `04-auth.sql` 挂在 pg 容器 `docker-entrypoint-initdb.d`（`00-init-roles.sql` 之后、字母序 `01-auth.sql`），此时 **L1 表还没建**。`LANGUAGE plpgsql` 创建时不解析表名，可先建函数；表由 api 容器 entrypoint 的 L1 随后建出。
- CI / 本地 `db-init-test.sh` 路径：在 L3 之后用 `postgres` 连接执行 `04-auth.sql`（此时表已存在），函数 `CREATE OR REPLACE` 幂等。
- 存量数据卷升级（本机 5 容器或任何已初始化过的环境）：initdb 不会重跑，需**手工以 postgres 执行一次 `04-auth.sql`**（见 §5 步骤 2）。

## 4. 详细设计

### 4.1 数据模型（L1，新增 Prisma 迁移）

```sql
-- migration.sql（create-only 后手改，部分唯一索引 Prisma 不识别）
ALTER TABLE "member" ADD COLUMN "openid" TEXT;

-- 口径 D1：一个微信 openid 同时只能绑定一条 ACTIVE 成员记录
CREATE UNIQUE INDEX "ux_member_openid_active"
  ON "member" ("openid")
  WHERE "openid" IS NOT NULL AND "status" = 'ACTIVE';

-- 账号登录按 user_id 查
CREATE INDEX "member_user_id_idx" ON "member" ("user_id");
```

- `schema.prisma` 的 `member` 增 `openid String?`（**不加 `@unique`**，避免 Prisma 生成全表唯一索引与部分索引冲突；部分索引由手写迁移维护）。
- 加列可空、无默认值、不改写存量行：PG15 下为元数据操作，不锁表长事务。
- 回填：存量 member 的 openid 为空 → 微信登录查不到（401），由运营/管理员按 `member.id` 回填；回填走 `app_business` + 租户上下文 `UPDATE member SET openid=... WHERE id=...`，RLS 自动限制在本租户（见 §5 步骤 4）。
- `status` 口径：仅 `'ACTIVE'` 可登录；其他值（如 `DISABLED`/`LEFT`）一律拒绝，不在迁移里新增枚举（`status` 现为 TEXT）。

### 4.2 L4 认证查询层（新增 `infra/pg/init/04-auth.sql`）

```sql
-- infra/pg/init/04-auth.sql —— L4 认证查询层（owner=postgres，唯一绕过 RLS 的最小口子）
-- 仅按精确键返回 ACTIVE 成员的最小字段；不返回 phone_masked 等 PII；不拼动态 SQL。
-- 函数用 plpgsql（创建时不解析表名），可先于 L1 建表执行。

CREATE OR REPLACE FUNCTION auth_lookup_member_by_openid(p_openid text)
RETURNS TABLE (tenant_id uuid, user_id uuid, role_codes text[], tenant_status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_openid IS NULL OR length(p_openid) = 0 THEN RETURN; END IF;
  RETURN QUERY
    SELECT m.tenant_id, m.user_id, COALESCE(m.role_codes, '{}'::text[]), t.status::text
    FROM member m
    JOIN tenant t ON t.id = m.tenant_id
    WHERE m.openid = p_openid AND m.status = 'ACTIVE'
    LIMIT 2;                       -- 应用侧 >1 行判歧义（防御分支）
END;
$$;

CREATE OR REPLACE FUNCTION auth_lookup_member_by_user(p_user_id uuid)
RETURNS TABLE (tenant_id uuid, user_id uuid, role_codes text[], tenant_status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_user_id IS NULL THEN RETURN; END IF;
  RETURN QUERY
    SELECT m.tenant_id, m.user_id, COALESCE(m.role_codes, '{}'::text[]), t.status::text
    FROM member m
    JOIN tenant t ON t.id = m.tenant_id
    WHERE m.user_id = p_user_id AND m.status = 'ACTIVE'
    LIMIT 2;
END;
$$;

REVOKE ALL ON FUNCTION auth_lookup_member_by_openid(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_lookup_member_by_user(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_lookup_member_by_openid(text) TO app_business;
GRANT EXECUTE ON FUNCTION auth_lookup_member_by_user(uuid) TO app_business;

-- 自检：owner=postgres、SECURITY DEFINER、固定 search_path、仅 app_business 可执行
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(p.proname, ', ') INTO bad
  FROM pg_proc p
  WHERE p.proname IN ('auth_lookup_member_by_openid', 'auth_lookup_member_by_user')
    AND (p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
         OR p.proconfig IS NULL
         OR NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%'));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'AUTH_FN_INCOMPLETE: %', bad;
  END IF;
  IF NOT has_function_privilege('app_business', 'auth_lookup_member_by_openid(text)', 'EXECUTE')
     OR NOT has_function_privilege('app_business', 'auth_lookup_member_by_user(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'AUTH_FN_GRANT_MISSING';
  END IF;
  IF has_function_privilege('app_readonly', 'auth_lookup_member_by_openid(text)', 'EXECUTE')
     OR has_function_privilege('app_readonly', 'auth_lookup_member_by_user(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'AUTH_FN_GRANT_TOO_WIDE';
  END IF;
END $$;
```

- **不新增表**，`02-rls.sql` 的表级自检不受影响。
- `app_business` 仍保留 `member` 的普通 DML 授权（业务功能需要），但无 `app.tenant_id` 时仍查不到任何行。
- 角色解析留在应用层（`ROLE_PERMS` 白名单），避免在函数里硬编码业务角色。

### 4.3 应用层改造

| 文件 | 改动 |
|---|---|
| `apps/api/src/modules/auth/auth.repository.ts` | 保留 `AuthRepository` 接口与 `IdentityRecord`；新增 `PrismaAuthRepository`：注入 `PrismaService`，`$queryRaw` 调 `auth_lookup_member_by_*`（**不走 `withTenant()`**，只读、不设会话变量）；行映射：`tenant_status` 非 `TRIAL/ACTIVE` → 返回 null（内部记录原因）；>1 行 → 返回歧义标记（`AuthService` 统一 401）；`role_codes` 过滤为合法 `RoleCode[]`。保留 `InMemoryAuthRepository` 供单测 |
| `apps/api/src/modules/auth/auth.service.ts` | 注入改为接口 token `AUTH_REPOSITORY`；`findByOpenId`/`findIdentity` 返回 null 或歧义 → `401 AUTH_REQUIRED`（响应不区分原因）；`issue()` 不变；`expandPerms` 不变 |
| `apps/api/src/modules/auth/auth.module.ts` | 按配置选择实现：`AUTH_DIRECTORY=db`（prod 默认/强制）用 `PrismaAuthRepository`；`AUTH_DIRECTORY=memory`（本地单测）用 `InMemoryAuthRepository` |
| `apps/api/src/common/config.ts` | 新增 `AUTH_DIRECTORY`（`db`\|`memory`，默认 `db`，prod 只允许 `db`）、`AUTH_DEV_LOGIN`（布尔，默认 `false`；仅 local/test 可 `true`，prod 为 `true` 时启动即报 `CONFIG_INVALID`） |
| `apps/api/src/modules/auth/auth.controller.ts` | `POST /v1/auth/session` 在 `AUTH_DEV_LOGIN=false` 时返回 `404`（或 403，二选一，见 D2）；`/v1/auth/wechat`、`/logout`、`/me` 不变 |
| `infra/.env.prod.example` / 本地 `infra/.env.prod` | 补 `AUTH_DIRECTORY=db`、`AUTH_DEV_LOGIN=false` |
| `infra/docker-compose.yml` | pg 服务 volumes 增挂 `./pg/init/04-auth.sql:/docker-entrypoint-initdb.d/01-auth.sql:ro` |
| `infra/db-init-test.sh` | 在 L3 之后增 `$PSQL -f infra/pg/init/04-auth.sql`（postgres 连接） |
| `infra/api-entrypoint.sh` | 仅更新注释（L4 由 pg initdb 执行；不再让 entrypoint 持有超级用户凭证）；启动日志打印 `AUTH_DIRECTORY` |

- **接口与 SDK 不变**：响应体仍是 `{ token, expiresInSeconds, csrfToken }`，无需 `sdk:gen`。
- `AuthService` 不感知数据库细节；`PrismaAuthRepository` 放在 auth 模块内（不违反 depcruise 的跨模块 repository 规则）。

### 4.4 登录判定顺序（小程序）

1. `code` → `WECHAT_PORT.code2Session` → `openId`（失败按现口径 `UPSTREAM_*`）。
2. `auth_lookup_member_by_openid(openId)`：
   - 0 行 → `401 AUTH_REQUIRED`；
   - 2 行 → `401 AUTH_REQUIRED`（内部日志 `IDENTITY_AMBIGUOUS`）；
   - 1 行且 `tenant_status` ∉ `{TRIAL, ACTIVE}` → `401 AUTH_REQUIRED`（内部日志 `TENANT_INACTIVE`）；
   - 1 行且合法 → 过滤 `role_codes` → `issue(identity)`（票据内 `tenantId` 只来自此行，T-12 不变）。
3. 后续业务请求与 W1/W2 一致：跨租户 404、缺权限码 403、CSRF 403、换绑/撤销 401。

## 5. 迁移与上线步骤（方案确认后执行）

1. **备份**：`pg_dump`（compose 环境 `docker compose exec pg pg_dump -U postgres working_ledger > backup.sql`）。
2. **L1 迁移**：`npx prisma migrate dev --create-only --name member_openid` → 手改 `migration.sql` 为 §4.1 内容 → `prisma migrate deploy`；`npx prisma generate`。
3. **L4 函数**：
   - 新环境：pg 容器首次 initdb 自动执行（compose 挂载 `01-auth.sql`）；
   - 已有数据卷：`docker compose exec -T pg psql -U postgres -d working_ledger -v ON_ERROR_STOP=1 < infra/pg/init/04-auth.sql`（或 `psql "$SUPERUSER_URL" -f infra/pg/init/04-auth.sql`）。
4. **回填 openid**：按 `member.id` 以 `app_business` + 租户上下文更新（RLS 自动限租户）：
   ```sql
   BEGIN;
   SELECT set_config('app.tenant_id', '<tenant_uuid>', true),
          set_config('app.user_id', '<operator_user_uuid>', true);
   UPDATE member SET openid = '<openid>' WHERE id = '<member_uuid>' AND openid IS NULL;
   COMMIT;
   ```
   运营操作入口（管理员绑定接口）未建，本期用受控 SQL/脚本并留操作记录；批量导入前先核对 openid 与成员对应关系。
5. **切换配置**：`AUTH_DIRECTORY=db`、`AUTH_DEV_LOGIN=false`，重启 api 容器。
6. **冒烟**：已绑定 openid 登录 200 并下 Cookie；未绑定 401；`/v1/auth/me` 返回正确 `tenantId/roleCodes/perms`；跨租户 404；`/v1/auth/session` 在 `AUTH_DEV_LOGIN=false` 下不可用。
7. **回滚**：
   - 应用回滚：`AUTH_DIRECTORY=memory`（仅开发环境有意义；prod 回滚需回退镜像版本）。
   - 数据库：`openid` 列与 L4 函数保留不影响旧代码（旧代码不读）；如需彻底回退，`DROP FUNCTION` 两个函数 + `DROP INDEX` + `ALTER TABLE member DROP COLUMN openid`（**会丢回填数据**，非必要不做）。

## 6. 测试与门禁计划

| 层 | 用例 | 断言 |
|---|---|---|
| 单元（memory，`w2-session.test.ts`） | 角色白名单过滤；未知角色不赋权；歧义返回 null；租户停用拒绝 | 不连库，保持现有 7 条 + 新增 3—4 条 |
| RLS 端到端（真实 PG，`w2-auth.test.ts` 改造） | seed `member`（openid + ACTIVE）后登录 | 200 + Cookie；`me` 的 `tenantId` 正确 |
| 同上 | 未登记 openid / `status<>'ACTIVE'` / `tenant.status='SUSPENDED'` | 均 401，响应体一致不泄漏原因 |
| 同上 | 跨租户访问仍 404；`INDIVIDUAL` 角色 403；CSRF 403；登出后 401 | 沿用现有断言 |
| 同上（新增） | `app_business` 无租户上下文直接 `SELECT count(*) FROM member` | 0 行（证明 RLS 未被函数破坏） |
| 同上（新增） | `SELECT * FROM auth_lookup_member_by_openid('fake-openid-code-a')` | 仅返回 1 行、列仅为约定 4 列、无 `phone_masked` |
| 同上（新增） | 参数化调用 `auth_lookup_member_by_openid($1)` 传 `"' OR 1=1 --"` | 0 行（无动态 SQL/注入） |
| 数据库自检（`04-auth.sql` 末尾） | owner/SECURITY DEFINER/search_path/EXECUTE 授权 | 不满足即 `RAISE EXCEPTION`，L4 执行失败即门禁红 |
| 门禁 | `npm run verify`（含 `db:init:test:local` 五层迁移 + `test:rls`） | 全绿；depcruise 无新违规 |

`apps/api/test/rls/helpers.ts` 增 `makeMember(tenantId, { openid, roles, status })`，在租户事务内插入（受 RLS 约束，不绕过）。

## 7. 已知限制与升级路径（D1 口径）

- 本期口径：**一个 openid 同时只绑定一条 ACTIVE 成员（即一个微信当前只属于一个租户）**，由部分唯一索引强制；跨租户重复绑定会被数据库拒绝。
- 若后续需要「一人多租户」：新增 `user_wechat(openid PK, user_id, status)` 全局映射表（或 `app_user`），登录命中多租户时改为两阶段——先发短期「选择票据」返回可选租户列表，再 `POST /v1/auth/wechat/select` 用票据 + 租户换正式会话（服务端校验租户 ∈ 票据列表，仍不接受任意 tenantId）。届时 `auth_lookup_member_by_openid` 改为按 `user_id` 查全部 ACTIVE 成员。
- 升级前需先去掉 `ux_member_openid_active` 唯一索引，保留 `(tenant_id, openid)` 普通索引。

## 8. 风险与缓解

| 风险 | 缓解 |
|---|---|
| definer 函数成为 RLS 旁路 | 只读、只按精确键、只返回 4 列最小字段、无动态 SQL、固定 `search_path`、owner=postgres、只授 `app_business` EXECUTE；`04-auth.sql` 末尾自检 + 真实 PG 用例；任何列扩展须评审 |
| 开发登录 `/v1/auth/session` 无凭证 | `AUTH_DEV_LOGIN` 默认 false，prod 置 true 拒绝启动；上线前确认 `AUTH_DEV_LOGIN=false` |
| 存量数据卷不重跑 initdb，L4 缺失 | 部署清单写明手工执行步骤；api 启动可探测函数是否存在并打错误日志（建议实施时加启动自检 `SELECT 1 FROM pg_proc WHERE proname=...`，缺失即启动失败） |
| openid 回填错误导致登录到错误成员 | 回填按 `member.id` 精确更新并双人核对；唯一索引防止一码多绑；登录成功/失败写应用日志（W4 补 `audit_log` 事件） |
| Prisma 与手写部分索引 drift | 只用 `migrate deploy`；`schema.prisma` 不声明 `@unique`；迁移文件注释说明部分索引来源；如启用 `migrate dev` 需重新评估 |
| 账号登录按 `user_id` 命中多行 | 同 openid 口径，>1 行即 401；升级路径同上 |

## 9. 文件改动清单（实施时）

- 新增：`infra/pg/init/04-auth.sql`、`apps/api/prisma/migrations/<ts>_member_openid/migration.sql`
- 修改：`apps/api/prisma/schema.prisma`、`apps/api/src/modules/auth/{auth.repository.ts,auth.service.ts,auth.module.ts,auth.controller.ts}`、`apps/api/src/common/config.ts`、`infra/docker-compose.yml`、`infra/db-init-test.sh`、`infra/api-entrypoint.sh`、`infra/.env.prod.example`、`apps/api/test/rls/{helpers.ts,w2-auth.test.ts}`、`apps/api/test/unit/w2-session.test.ts`、`docs/四层迁移与RLS执行步骤.md`（改五层）、`docs/W2登录与租户上下文交付状态.md`、`docs/12周验收表.md`、`README.md`
- 不改：HTTP 路径与响应体、`packages/sdk`（无需 `sdk:gen`）、`AuthService` 对外方法签名

## 10. 待确认决策点

- **D1 openid 归属口径**：是否接受「一个微信同时只属于一个租户（全局唯一）」作为本期口径？若必须支持一人多租户，需改为 `user_wechat` 映射表 + 两阶段选择登录，工作量增加约 1 倍（方案 §7）。
- **D2 开发登录开关**：`AUTH_DEV_LOGIN=false` 时 `POST /v1/auth/session` 返回 `404`（隐藏接口）还是 `403 PERM_DENIED`？建议 `404`。
- **D3 L4 执行方式**：接受「pg initdb 建函数（owner=postgres）+ 已有数据卷手工执行一次」吗？若要求完全由 entrypoint 自动完成，则需给 api 容器提供超级用户连接，不建议。
