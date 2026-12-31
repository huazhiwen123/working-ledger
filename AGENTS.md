# AGENTS.md — 真工明账 · 项目宪法

## 0. 不可协商的六条
1. 金额一律以整数「分」存储与计算；禁止 float/double，禁止 `toFixed`，禁止用 Number 直接乘除金额。
   唯一入口：`packages/shared/src/money.ts`。
2. 禁止拼接 SQL；只用 Prisma 或 `$queryRaw` 参数化。`$queryRawUnsafe` 全局禁用。
3. 所有对外回调（支付、电子签、短信回执）必须幂等：按 `event_id` 去重，重复投递返回 200。
4. 禁止在日志、异常、埋点中出现：证件号、手机号、银行卡、住址、人脸图片 URL。
5. 单文件 ≤ 300 行，单函数 ≤ 50 行；超出即拆分，不接受“先这样”。
6. 禁止跨模块直读对方表或 repository；只能调用对方 service 暴露的方法。

## 1. 事实源（只认这四个位置）
- 数据表：`apps/api/prisma/schema.prisma`
- 接口契约：`apps/api/src/modules/**/dto/*.ts` 中的 Zod schema
- 枚举与状态机：`packages/shared/src`（前端只许从这里 import 枚举）
- 三端差异：`apps/mini/src/platform/*`；`pages/`、`components/` 内禁止平台判断

## 2. 每个请求必须经过（顺序不可调整）
认证 → 租户上下文（只从 token 取）→ 权限码 → 资源归属 → RLS
任何“为了性能跳过第 4 步”的写法一律拒绝。

## 3. 分工：AI 可以写 / 必须人工逐行
- **可放手**：CRUD、DTO、表单、列表页、单元测试、适配器 Fake、迁移草稿、样式。
- **必须人工逐行**：状态机迁移、账单与净额计算、权限策略、RLS 策略、加密与脱敏、导出逻辑。
  清单见 `docs/人工逐行复核清单.md`（14 个约束文件）。

## 4. 提交前必须通过
`npm run verify` = typecheck + lint + test + db:init:test:local（自起临时空库：七层迁移 L0—L6 + test:rls）+ depcruise + audit:check（依赖安全硬门禁：critical/high 须全部在 `scripts/audit-baseline.json` 豁免清单内）
红则修，不得注释掉测试或加 `@ts-ignore` 过关。

## 5. 生成代码的默认拒绝项
- 新增第三方依赖（需在 PR 说明理由与体积影响）
- `any`、`as unknown as`、`@ts-ignore`、`eslint-disable`
- 未处理的 Promise、吞掉的 catch、`console.log` 代替 logger
- 前端直连第三方 API（必须经后端适配器）
- 手改 `packages/sdk/src/*`（生成物）
- 用 mock 数据库替代 `test:rls` 的真实 PostgreSQL 用例，或手写 L1 迁移 DDL 冒充 Prisma Migrate 生成物

## 6. 每完成一张卡必须更新
- 若改变了表结构：同步 `prisma/sql/` 与 RLS 策略，并新增越权用例
- 若新增错误码：更新 `packages/shared/src/errors.ts` 与错误码表（见 `docs/端口接口清单.md` 附）
- 若发现 AI 犯了新错：把它追加到本文件第 5 节（宪法随项目生长）

## 7. W0 补注（2026-12-30 补入）
- 对象存储实现推荐 SeaweedFS（Apache 2.0）或云 COS（S3 兼容），不押注 MinIO；替换仅改 `adapters/storage/*` 一个实现，私有桶与签名 URL ≤10 分钟约束不变。
- 订阅计费统一「主动支付 + 手动续费」，不开委托代扣；业务代码不得出现自动扣款逻辑。
- 线上岗位搜索、公开投递与联系方式展示在取得《人力资源服务许可证》前一律禁止；招聘类字段与页面不得先建后锁。
- 「发薪」仅作汇总级结算完成凭证的只读核验（`SettlementEvidencePort`），不承担任何资金划转职责；个人结算明细不得进入本系统。
- 「涉税」仅作四类净额服务收入的最小必要数据外包交付（`TaxCompliancePort`），不在本系统内计算税额、生成申报表或代扣代缴。
- W0 五项留证（2026-12-31 起）：公司主体尚未注册，五项全部暂缓留空，注册完成后补齐；暂缓期间 W0 维持「未通过」，上述门禁持续有效，不得以技术侧成果、合成样本或占位文件顶替留证。

## 8. VS Code 第一批落地文件（宪法 · 数据表 · 端口 interface）

1. 项目宪法：`AGENTS.md`（本文件）。
2. 核心数据表设计：`apps/api/prisma/schema.prisma`（13 模型，L1 结构唯一事实源；RLS 与触发器在 `infra/pg/init/02-rls.sql`、`03-triggers.sql`）。
3. 端口 interface：`apps/api/src/adapters/ports/index.ts` 与 `apps/api/src/adapters/{pay,realname,esign,storage,notify,settlement,tax}/*.port.ts`。
   - 契约清单见 `docs/端口接口清单.md`；每个端口须补齐 `*.real.ts` 与 `*.fake.ts` 三件套后方可在业务模块注入。
   - 新增端口方法前先核对本文件第 0 节与第 7 节的合规边界，禁止把供应商专有字段写进 port 类型。

## 9. W1 落地文件（共享层 · 承重代码 · 模块骨架 · 用例）

- 共享事实源：`packages/shared/src/{errors,money,enums,state-machine,index}.ts`。
- 承重代码：`apps/api/src/common/{config,tenant-context,prisma.service,rbac.guard,ownership.guard,pii,audit.interceptor,auth.middleware,session-ticket}.ts`；`tenantId` 只从已签名票据取，`set_config` 第三参数固定 `true`。
- 模块骨架：`apps/api/src/modules/{auth,timesheet}/*`（P4 六文件），`apps/api/src/{app.module,main,health.controller}.ts`。
- 测试：`apps/api/test/unit/*`、`apps/api/src/common/audit.interceptor.spec.ts`、`apps/api/test/rls/*`（T-01—T-18，真实 PG）。门禁状态与口径差异见 `docs/W1业务模块交付与门禁状态.md`。
