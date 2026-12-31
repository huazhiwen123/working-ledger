# 真工明账 · 工程初始化包（V2.0 对齐）

- 生成日期：2026-12-30
- 上游依据：《平台技术架构与AI协作规范（V2.0·VS Code工程版）》（含 12 处口径修订 + 4 处补注 + 2026-12-31 两处口径回写：T-04 统一 404+安全事件审计、争议状态机统一 schema 枚举）、《平台开发报告（V2.0·初创精益版）》（已补注重建）
- 仓库名：`working-ledger`；Node `>=24 <25`（CI 固定 Node 24；本地验证用 Node 24）；TypeScript 5.4.5；npm workspaces
- 定位：**可直接落库开工的初始化骨架**。承重代码、RLS 策略、触发器、门禁均为 V2.0 原文；7 个适配器端口的 `port / real / fake` 三件套已补齐；W1 已落盘共享层、租户隔离与权限承重代码、`auth` / `timesheet` 模块骨架及 22 条单测与 T-01—T-18 越权用例，W2—W12 业务功能按 P0—P16 提示词继续生成。

## 与 V2.0 的两处对齐说明

1. **对象存储**：Compose 默认用 **SeaweedFS（Apache 2.0，S3 兼容）**，不押注 MinIO；换云 COS/OSS 只改 `adapters/storage/*` 一个实现，私有桶与签名 URL ≤10 分钟约束不变（对应补注 #2/#4）。
2. **适配器命名**：报告称 5 端口 `WechatPort · RealNamePort · ESignPort · StoragePort · NotifyPort`，架构规范代码 5-14 以 `PayPort` 示范支付注入。本包统一采用报告的 5 个目录，`WechatPort` 内含订单与回调方法（等价于示范中的 `PayPort`），详见 `docs/端口接口清单.md`。

## 目录速览

| 目录/文件 | 作用 | 来源 |
|---|---|---|
| `AGENTS.md` | 项目宪法 P0（不可协商六条、事实源、请求链、分工、verify 门禁） | 规范代码 4-1 全文 |
| `package.json` | workspaces 与唯一验证入口 `npm run verify` | 规范代码 3-2 全文 |
| `.eslintrc` / `eslint.config.js` | A1/A2/A5/A7 原则的自动报错规则 | 规范代码 3-4 |
| `.dependency-cruiser.js` | 五条依赖规则中的自动守卫 | 规范代码 3-3 |
| `.github/workflows/verify.yml` | CI 主流水线（`db:init:test:local` 自起临时 PG：七层迁移 L0—L6 + 真 PG 跑 RLS + 依赖安全门禁，无 service 容器；生成物 diff 拦截） | 规范代码 9-2 |
| `.github/workflows/rls-gate.yml` | RLS 越权门禁独立流水线（push / PR / 手动 / 每日定时） | 2026-12-31 拆分 |
| `.github/workflows/audit-upgrade.yml` | 生产依赖漏洞审计与自动升级（push main / 每周一 03:00 / 手动；摘要 + 非破坏性 `npm audit fix` + verify 回归 + 自动 PR） | 2026-12-31 新增 |
| `infra/docker-compose.yml` | 5 容器单机拓扑；PG/Redis 仅 `expose` | 规范代码 10-1（存储按补注替换） |
| `infra/pg/init/01-roles.sql` | 三角色分离、`NOBYPASSRLS`、`ALTER DEFAULT PRIVILEGES` | 规范代码 6-1 |
| `infra/pg/init/02-rls.sql` | 12 张业务表 `ENABLE + FORCE RLS` 与租户隔离策略 | 表 6-4 / 表 6-2 |
| `infra/pg/init/03-triggers.sql` | 四类净额科目断言、薪资字段拦截、审计哈希链、客户 ID | 表 6-2 |
| `apps/api/prisma/schema.prisma` | 12 张核心表的唯一结构事实源 | 表 6-4 / 表 5-10 / 表 8-2 |
| `docs/端口接口清单.md` | 5 核心 + 2 合规边界端口契约与三件套索引 | 报告 4.2 / 规范代码 5-14 |
| `apps/api/src/adapters/*/` | 7 端口 × 3 文件（port / real / fake）+ `_shared` 工具 | 规范 R6 / 补注边界 |
| `packages/shared/src/*`、`apps/api/src/common/*` | 金额/枚举/状态机/错误码、租户上下文、RLS 事务、守卫、审计与盲索引 | 代码 3-5 / 5-1—5-8 |
| `apps/api/src/modules/{auth,timesheet}/*` | P4 六文件骨架；五道请求链、@Perm 权限码、归属校验 | 规范 P4 / P6 |
| `apps/api/test/{unit,rls}/*` | 应用层 22 条单测 + 真实 PG 越权矩阵 T-01—T-18 | 报告 13.2 / 表 9-2 |
| `docs/W1业务模块交付与门禁状态.md` | W1 落盘清单、门禁结果、口径差异与环境阻塞 | 本批实测 |
| `docs/W2登录与租户上下文交付状态.md` | W2 登录（Cookie / code2Session）、CSRF、权限码交付状态与待办（2026-12-31 应用层落地 + 会话持久化/限流/安全头） | 12周验收表 W2 |
| `docs/W2身份目录接member表迁移方案.md` | 身份目录接 `member` 表方案（openid 列、L4 认证函数、回填/回滚、测试计划）；**已按方案 A 实施（D1—D3 已确认）** | W2 待办第 1 条 |
| `docs/四层迁移与RLS执行步骤.md` | 七层迁移（L0—L6）与 RLS 门禁的完整执行步骤、自检 SQL、自动触发与排错 | 表 6-1 / 代码 5-8 |
| `docs/L5L6安全加固与漏洞排查.md` | L5 审计与安全事件、L6 会话/传输加固、实测结果与遗留风险清单 | 12周验收表 W2 |
| `docs/W0留证与验收.md` | W0 五项留证状态、初验结论（未通过）、复验条件与复验包（`npm run w0:check`）；**2026-12-31 第 3 项已通过（原生小程序零第三方依赖），其余 4 项暂缓留空（公司主体未注册）** | 12周验收表 W0 |
| `THIRD_PARTY_NOTICES.md` | 第三方依赖许可清单（`npm run notices:gen` 生成；384 包 / 11 种许可，不含 uni-app） | W0 客户端依赖与许可核查 |
| `docs/adr/0008-对象存储选型-SeaweedFS与云COS.md` | 对象存储选型对比、许可与成本参考、替换影响面 | 报告 4.2 / 补注 #2/#4 |
| `docs/12周验收表.md` | W1—W14 交付物、提示词、Gate 与 W0 并行项 | 规范表 4-4 / 排期表 |
| `docs/人工逐行复核清单.md` | 14 个禁止 AI 独立完成的约束文件 | 规范表 8-6 |
| `docs/adr/0007-...md` | 金额整数分决策记录模板 | 规范代码 8-1 |
| `docs/git首次推送.md` | 首次配远端、push 与首轮 Actions 验收、失败排查 | 本批实测 |

## 第一天四步起环境（规范代码 2-5）

```bash
npm install
cp infra/.env.prod.example infra/.env.prod   # 填入角色口令/JWT/PII 等（infra/.env.prod 已 gitignore，禁止提交）
openssl rand -hex 20 > infra/secrets/pg_pwd.txt
openssl req -x509 -nodes -newkey rsa:2048 -days 365 -subj "/CN=localhost" \
  -keyout infra/nginx/certs/privkey.pem -out infra/nginx/certs/fullchain.pem
docker compose -f infra/docker-compose.yml up -d --build
npm run verify                    # typecheck → lint → test → db:init:test:local（临时空库：七层迁移+test:rls）→ depcruise → audit:check
```

> 顺序严格按四层迁移（表 6-1），已内置到容器入口：pg 首启由 `00-init-roles.sql` 用 `\getenv` 读取 `PG_*_PASSWORD` 执行 `01-roles.sql`（L0）→ api 容器入口 `infra/api-entrypoint.sh` 等 pg 就绪后依次 `prisma migrate deploy`（L1）→ `02-rls.sql`（L2）→ `03-triggers.sql`（L3）→ 启动 API。`PG_*_PASSWORD` 须与 `infra/.env.prod` 两条 `DATABASE_URL` 的口令一致；`MIGRATE_DATABASE_URL` 用 `app_migrator`，`DATABASE_URL` 用 `app_business`（受 RLS）。切勿在表未建好时手工跑 RLS 脚本。
> 本地一键自检（不碰本机 `wl_dev`，临时空库跑完即删）：`npm run db:init:test:local` —— `scripts/local-db-e2e.sh` 起临时 PG 容器 → 建 `wl_test` → `infra/db-init-test.sh` 七层 → `npm run test:rls` → 自动清理；运行镜像默认 `wl-node:24`（无则按 `infra/test/Dockerfile` 构建），依赖走 `wl_node_modules` 卷（空或与 `package-lock.json` 指纹不一致时容器内自动 `npm ci`）。
> `npm run verify` 已内置这一步（不再要求本机先有 `wl_dev` 或 PG 服务），CI 与本地跑的是同一条 `npm run verify`；仅当宿主自带 node/npm/psql（如 CI 的 ubuntu-latest）时设 `WL_RUNNER=host`，Windows 本机默认走容器。
> 当前 7 个适配器端口已按三件套落盘（`*.real.ts` 须人工逐行复核，尤其 `wxpay.real.ts` 验签与解密）；W1 的共享层、承重代码、`auth` / `timesheet` 模块与单测、T-01—T-18 越权用例已落盘并跑通，W2—W12 业务功能按 P0—P16 提示词继续生成。
> `package.json` 已补 `@types/node` 与 `"type": "module"`；未执行 `npm install` 前单独做 TS 检查会报 `node:*` / `Buffer` 缺类型（TS2591），装依赖后即消。

## 实测门禁状态（2026-12-30 初测，2026-12-31 越权门禁转绿）

已在本机 Node v22.23.4 / npm 10.9.9 完成 `npm install`（248 包；`engines` 对 v22 有 EBADENGINE 警告，不影响运行），并修复 V2.0 原文的三处配置冲突：

1. `typescript-eslint` 7.7.0 → **8.0.0**（7.7.0 peer 仅接受 ESLint 8，与 ESLint 9 flat config 冲突）。
2. 补根 `tsconfig.json`（solution）与 `apps/api/tsconfig.json`（`composite`，含 `types: ["node"]`），使 `tsc -b` 可用。
3. `eslint.config.js` 补 `projectService`、忽略 `dist/**`、类型感知规则仅作用于 `**/*.ts`；`.dependency-cruiser.js` 由 `module.exports` 改为 ESM `export default`。

4. W1 按既定技术栈安装 NestJS 10.3.10 / Prisma 5.14.0 / Zod 3.23.8 / `@vitest/coverage-v8` 1.6.0（合计 394 包）；补 `experimentalDecorators`、`emitDecoratorMetadata`、`@wl/shared` workspace dist 导出与 TS references；Vitest 在 Windows 下启用 `fileParallelism: false` 规避并发 SSR 缓存 EPERM。

> 2026-12-31 依赖升级与漏洞清零：`@nestjs/{common,core,platform-express}` 10.3.10 → 12.8.0、`@nestjs/swagger` ^7.4.2 → ^12.2.0、`zod` 3.23.8 → 4.6.7（`npm audit --omit=dev` 51 → 36）；随后移除 uni-app/vue/vite，`apps/mini` 改用**原生微信小程序**（零第三方依赖），`npm audit --omit=dev` **36 → 0**，删除 `scripts/audit-baseline.json`、`audit:check` 切 `--strict` 全量硬门禁；同日再把开发依赖 `vitest`/`@vitest/coverage-v8` 1.6.0 → 5.1.2（`vite` 8.4.6）、`typescript-eslint` 8.0.0 → 8.79.0，**全量 `npm audit`（含开发依赖）12 → 0**，`audit:check` 与 `audit-upgrade.yml` 均改为全量覆盖，`THIRD_PARTY_NOTICES.md` 重生成（384 包 / 11 种许可）。`apps/api/tsconfig.json` 的 `outDir` 随之改为 `./dist`（Nest 12 在 npm workspace 下部分嵌套于 `apps/api/node_modules`，`node dist/api/main.js` 无法解析 `@nestjs/swagger`）；入口与 SDK 生成链同步为 `apps/api/dist/...`，Dockerfile runtime 增拷 `apps/api/dist` 与 `apps/api/node_modules`。

当前结果（2026-12-31，Linux 容器 + 真实 PostgreSQL 实测）：`npm run verify` 五道门禁全绿 — `typecheck` ✅、`lint` ✅（0 errors / 0 warnings）、`test` ✅（6 文件 / 22 用例）、`test:rls` ✅（1 文件 / 16 用例，T-01—T-18）、`depcruise` ✅（77 modules / 173 dependencies / 0 violations）。

> 宿主机为 Windows：本机应用控制策略拦截 Prisma 原生引擎（`query_engine-windows.dll.node` / `schema-engine-windows.exe`），宿主直连数据库跑 RLS 用例会如实失败（不 mock、不跳过）。现 `npm run test:rls` 已改为自动触发入口（`scripts/rls-gate.sh`）：未设 `TEST_DATABASE_URL` 时自动走 `scripts/local-db-e2e.sh` 在 Linux 容器起临时空库跑七层迁移（L0—L6）+ 29 条用例，也可直接跑 `npm run verify`；CI 由 `verify.yml` 与独立 `rls-gate.yml` 自动执行。本轮所做修复与复跑命令见 `docs/W1业务模块交付与门禁状态.md` 第 3、5 节与 `docs/四层迁移与RLS执行步骤.md`。

## 红线提醒

- 上线前 20 项检查第 1—5 项任一不过 → 不得对外收费；第 6—9 项任一不过 → 不得接入真实客户数据。
- W0-2 费率截图与 W0-1 律师书面意见未取得 → 不得收款、不得开放线上招聘信息发布。**（W0 五项自 2026-12-31 起因公司主体未注册暂缓留空，注册完成前上述门禁持续有效。）**
