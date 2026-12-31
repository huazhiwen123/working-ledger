# P09 · Excel 导入解析（W3）

- 依据：《12周验收表》W3 行；`docs/W3工时导入设计方案.md`（唯一口径，先读再动手）；`docs/W3工时导入交付状态.md`（落地状态与实测明细）；`AGENTS.md` 第 0/2/3/5/6 节。
- 产出目录：`apps/api/src/modules/timesheet/import/*`。
- 状态：步骤 1—7 已落地（2026-12-31）；W3 验收待 W0 第 5 项真实样本到位后复验。

## 【任务】

1. 按 `docs/W3工时导入设计方案.md` 实现工时导入：模板 v1（6 列）、表头别名自动识别 + 显式列映射覆盖、行级归一化与校验、整批原子入库、幂等与并发兜底、错误定位到「行号 + 列字母 + 列键 + 错误码」。
2. 解析库只用 `read-excel-file@9.3.35`（精确版本）；上传用 `FileInterceptor("file", { limits: { fileSize: 5MB, files: 1 } })`（默认内存存储），文件参数用结构化接口 `UploadedXlsx { originalname, buffer, size }`，不引 `@types/multer`。
3. 新增 `import_batch`、`import_row_error` 两张表与 `ImportStatus` 枚举：L1 迁移由 Prisma Migrate 生成，手补 `ux_import_batch_period` 部分唯一索引；`02-rls.sql` 补两张表策略；`timesheet_item` 增 `importBatch` 关系与 `(tenant_id, source_import_id)` 索引。
4. 新增 `PermCode.TIMESHEET_IMPORT`（授予 `factory_admin`、`operator`、`supplier`）；四个接口 `POST /v1/timesheet/imports/preview`、`POST /v1/timesheet/imports`、`GET /v1/timesheet/imports/:batchId`、`GET /v1/timesheet/imports/template`（`GET template` 声明在 `GET :batchId` 之前）；preview / import 用 `@Perm(TIMESHEET_IMPORT)`，template / getBatch 用 `@Perm(TIMESHEET_READ)`；改完跑 `npm run sdk:gen`。
5. 错误响应严格按设计 §6：行级错误 HTTP 200 `IMPORT_ROW_INVALID`；文件/列级 HTTP 422 `VALIDATION_FAILED`；幂等 HTTP 200 `DUPLICATE_IMPORT`；不新增共享错误码。落地补充口径：
   - `preview` 在 `missingRequired` 非空时仍返回 200（前端引导补映射）；显式 `sheet` 不存在 → 422 `detail.reason="SHEET_NOT_FOUND"`。
   - `import` 表头下无有效行且无错误行（空模板 / 全部忽略行）→ 422 `detail.reason="NO_DATA_ROWS"`（避免 0 行 `IMPORTED` 占用账期唯一索引）。
   - multer 413 由全局 `AppExceptionFilter` 映射 422 `detail.reason="FILE_TOO_LARGE"`；过滤器输出受控 `detail`（`AppError.detail` 原样 / `ZodError` 只给首条 `{field,message}` 不含输入原值 / 未知异常 500 不外泄堆栈）。
   - `import_batch.created_by` 取当前会话 `userId`；`mapping` 以 Json 快照落库。
6. 纯函数（`template.ts`、`normalize.ts`、`row-rules.ts`）与存储/服务/控制器分离；金额只经 `Money`（`fromCents(...).mulRate(BigInt(hoursHalfStep), 2n)`）。

## 【产出】

- `apps/api/src/modules/timesheet/import/{template,normalize,row-rules,import-errors,xlsx-reader,preview-format,worker-resolve,import-flow}.ts`、`dto/import.dto.ts`（`ImportPreviewFormDto` / `ImportSubmitFormDto` / `ImportBatchIdDto` 与响应类型）、`import.repository.ts`、`import.service.ts`、`import.controller.ts`；`timesheet.module.ts` 注册；`common/exception.filter.ts` 输出 `detail`。
- `apps/api/prisma/schema.prisma` + `prisma/migrations/20261231200000_timesheet_import/`；`infra/pg/init/02-rls.sql` 两表策略。
- `scripts/gen-timesheet-template.mjs` + `apps/api/resources/templates/timesheet-import-v1.xlsx`。
- 用例：`apps/api/test/unit/w3-import-template.test.ts`（10）、`w3-import-rules.test.ts`（18）、`w3-import-samples.test.ts`（14，三份合成样本逐行预期见设计 §8）、`w3-import-xlsx-reader.test.ts`（10）、`w3-import-dto-filter.test.ts`（12）、`w3-import-preview.test.ts`（5）、`w3-import-submit.test.ts`（7），夹具 `w3-import-fixtures.ts`（内存 FakeRepo + `node:zlib` 最小 xlsx 构造）；`apps/api/test/rls/w3-import.test.ts`（7，真实 PG）。
- `packages/shared/src/enums.ts` 权限码；`packages/sdk/src/types.ts`（生成物，已加入 `eslint.config.js` ignores）；`THIRD_PARTY_NOTICES.md`（`npm run notices:gen`）。
- `docs/W3工时导入交付状态.md`（含 compose 5 容器冒烟记录）。

## 【验收】

- `npm run verify` 全绿（typecheck / lint / test / db:init:test:local 含新表策略自检 / depcruise / audit:check 全量 0 漏洞）；`npm run sdk:gen` 后 `git diff --exit-code packages/sdk` 无差异；`npm run prompt:check` 通过；`npm run w0:check` 仍为 1/5（不得上升）。
- 三份合成样本的「有效 / 错误 / 忽略」行数与错误 `row`、`column`、`columnKey`、`code` 与设计 §8 完全一致（A 11=5+3+3、B 9=5+3+1、C 9=7+1+1 或未预置工人 9=1+8+0）；错误批次 `timesheet_item` 0 行入库。
- 真实 PG 用例覆盖：成功落库（行数、金额、`period`、`source_import_id`、worker 自动建档）、错误批次 0 行、同文件重传 `DUPLICATE_IMPORT`、同供应商同账期二次导入 `DUPLICATE_IMPORT`、并发同文件一个成功一个 `DUPLICATE_IMPORT`、跨租户 404、无租户变量读新表 0 行、无权限 403。
- 冒烟记录：compose 5 容器下用 `synthetic-factory-a.xlsx` 走 `preview` → `imports` → `imports/:batchId`，输出写入 `docs/W3工时导入交付状态.md`。
- **3 份真实样本（`factory-{a,b,c}-*.xlsx`）导入成功且错误定位到列** 才算 W3 验收通过；真实样本未到位时不得判通过（当前：W0 第 5 项未到位，`w0:check` 1/5；2026-12-31 按设计 §10 复验结论为**不通过（验收条件未满足）**，见 `docs/W3工时导入交付状态.md` §6）。

## 【禁止】

- 禁止用合成样本冒充真实样本验收，禁止改 `w0:check` 或放宽其判定。
- 禁止引入 `exceljs`、`xlsx`（SheetJS）或其他未过 `audit:check --strict` 的解析库；禁止升级/降级 `read-excel-file` 版本。
- 禁止把身份证号原文写入数据库、日志、错误 `rawValue`、`preview.sampleRows`（一律 `maskId` / 不落）。
- 禁止部分行入库、禁止覆盖已有 `IMPORTED` 批次、禁止跨账期合并导入。
- 禁止用 `any`、`as unknown as`、`@ts-ignore`、`eslint-disable`；禁止手写 L1 迁移 DDL 冒充 Prisma Migrate 生成物；禁止 `$queryRawUnsafe`；禁止跳过 `test:rls` 的真实 PostgreSQL 用例或 mock 数据库。
- 禁止对金额做浮点运算或 `toFixed`；禁止在业务代码里计算税额、薪资、社保字段。
