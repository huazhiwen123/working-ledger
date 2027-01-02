# P04 · NestJS 模块骨架（W2 起，全程适用）

- 依据：`AGENTS.md` 第 0/2/3/5/6 节；《架构规范（V2.0）》5.5 模块分层；落地范例 `docs/W3工时导入交付状态.md`（`modules/timesheet/import/*`）、`docs/W4差异比对交付状态.md`（`modules/recon/*`，含 `@Perm` 三权限码与导出审计）、`docs/W5供应商账号与差异响应交付状态.md`（`modules/tenant/binding.*` 绑定/解绑、`modules/timesheet/entry/*` 逐日申报、`modules/recon/recon-respond.*` 差异响应与批量原子回滚）、`docs/W6争议状态机与证据超期升级交付状态.md`（`modules/dispute/*` 争议状态机/证据/查询与签名 URL/超期升级/关闭回写、`STORAGE_PORT` 接线、`DISPUTE_CONFIG`、系统审计与 `EXPORT` 审计、`POST /v1/admin/disputes/sweep`）；`docs/人工逐行复核清单.md`（承重墙代码人工逐行）。
- 状态：已按本模板落地 W1（auth/timesheet）、W2（会话与租户上下文）、W3（工时导入）、W4（差异比对 + 考勤导入）、W5（账号绑定 + 逐日申报 + 差异响应）、W6（争议状态机 + 证据 + 超期升级 + 关闭回写）；后续周次模块照此执行。
- 适用范围：每个业务模块（`modules/<x>/`）的骨架与纪律；纯函数解析层（如 Excel 导入）另见 P09。

## 【任务】

1. 按设计稿（`docs/<周>设计方案.md`，唯一口径，先读再动手）实现模块，六件套落点固定：`dto/<x>.dto.ts`（Zod 契约，唯一事实源）、`<x>.repository.ts`（全部经 `withTenant` 事务读写）、`<x>.service.ts`（唯一业务入口，编排与异常映射）、`<x>.controller.ts`（路由方法各 ≤3 行，只做转发）、`<x>.module.ts`（注册并挂进 `AppModule`）、必要时 `<x>-mappers.ts` / `<x>-records.ts`（纯映射从 service/repository 拆出，控单文件 ≤300 行）。
2. 权限：新接口用 `packages/shared/src/enums.ts` 的 `PermCode` + `@Perm(...)` 守卫，不读 role 字符串；新增权限码同步 `ROLE_PERMS`（五角色最小授予）；改接口契约必须 `npm run sdk:gen` 并提交生成物。
3. 错误口径：统一响应信封 `ok(data)` / `fail(code, detail)`；跨租户读/写一律 404 `RESOURCE_NOT_FOUND`（防资源探测），缺权限码 403 `PERM_DENIED`，参数问题 422 `VALIDATION_FAILED`（`detail.reason` 或 ZodError 首条 `{field,message}`，不含输入原值）；不新增共享错误码除非设计稿明确列出。
4. 审计：写接口经全局 `AuditInterceptor` 自动留痕；安全事件（跨租户写 `CROSS_TENANT_WRITE`、导出 `EXPORT:*`、登录安全事件）经 `SecurityEventService` 显式记录，导出类审计失败必须 fail-closed（写不上审计就不给导出）。
5. 金额与 PII：金额只经 `Money`（整数分，禁 float / `toFixed`）；证件原文 / 手机号不落库、不落日志、不进响应与错误 detail（只给掩码或盲索引）。
6. 测试：单测用 FakeRepo 内存夹具覆盖服务编排与纯函数；真实 PG 用例（`test/rls/`）用 Bearer 票据走 HTTP 断言权限、RLS 与跨租户行为；测试文件 ≤300 行、单个 describe 回调 ≤50 行，超了就拆文件/拆 describe。

## 【产出】

- `apps/api/src/modules/<x>/`：`dto/<x>.dto.ts`、`<x>.repository.ts`、`<x>.service.ts`、`<x>.controller.ts`、`<x>.module.ts`（及纯函数/映射辅助文件）；`app.module.ts` 或父模块挂载。
- `packages/shared/src/enums.ts`（权限码与角色映射，如涉及）；`packages/sdk/src/types.ts`（`sdk:gen` 生成物）。
- `apps/api/test/unit/<x>-*.test.ts`（含夹具）与 `apps/api/test/rls/<x>.test.ts`（真实 PG）；新表迁移 `prisma/migrations/*` 与 `infra/pg/init/02-rls.sql` 策略（如涉及）。
- `docs/<周>交付状态.md`（含门禁实测与冒烟记录）。

## 【验收】

- `npm run verify` 全绿：typecheck / lint / test:unit / depcruise（0 violations）/ `db:init:test:local`（新表 RLS 自检 + 真实 PG 用例）/ `audit:check --strict` 0 漏洞。
- `npm run sdk:gen` 后 `git diff --exit-code packages/sdk` 无差异（生成物已提交）；`npm run prompt:check` 通过。
- 越权矩阵：本租户正常读写 200；跨租户读/写 404 且对方租户留 `CROSS_TENANT_WRITE` 审计（写）；缺权限码 403 `PERM_DENIED`；未登录 401；无租户变量直连新表 0 行（RLS）。
- 金额断言与 SQL 独立复算一致（如适用）；审计哈希链 `audit_chain_verify` 在租户事务上下文内为 true。

## 【禁止】

- 禁止 controller 写业务逻辑（方法体 >3 行即重构回 service）；禁止 service 直用 Prisma client 绕过 repository 的 `withTenant`。
- 禁止用 `any`、`as unknown as`、`@ts-ignore`、`eslint-disable`；禁止 `$queryRawUnsafe`；禁止在业务代码读 `role` 字符串做权限判断（一律 `@Perm` + `PermCode`）。
- 禁止跳过 `sdk:gen` 或手改 `packages/sdk/src/types.ts` 生成物；禁止改接口不跑 typecheck。
- 禁止把跨租户访问返回 403（统一 404 防探测）；禁止新增错误码不经设计稿确认；禁止审计写入失败仍放行导出/写操作。
- 禁止 mock 数据库冒充真实 PG 用例；禁止测试断言只看 HTTP 状态码不看响应体字段。
