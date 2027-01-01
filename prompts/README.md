# 提示词体系 P0—P16（索引）

- **P0 = 仓库根目录 `AGENTS.md`**（项目宪法，全文已落盘，不放入本目录，以免被 `check-prompts.mjs` 误检）。
- P1—P16 按周次在开发中逐条补齐到 `prompts/P<NN>-<名称>.md`；每个模板必须包含四节：`【任务】`、`【产出】`、`【验收】`、`【禁止】`，由 `npm run prompt:check` 校验。

| ID | 名称 | 周次 | 产出文件 | 验收命令 |
|---|---|---|---|---|
| P1 | 会话启动与上下文注入 | 每日 | 只读 AGENTS.md 与相邻文件 | AI 复述约束，人工确认 |
| P2 | 数据模型与结构迁移 | W1 | `schema.prisma`、`migrations/*` | `npm -w apps/api run db:migrate` |
| P3 | 手写 SQL：RLS/触发器/分区 | W1 | `prisma/sql/0x-*.sql` | `npm -w apps/api run db:reset` + `test:rls` |
| P4 | NestJS 模块骨架 | W2 | `modules/<x>/` 六个文件 | `npm run typecheck` + 单测 |
| P5 | 金额与净额台账 | W7 | `money.ts`、`billing/net-fee.ts` | `vitest billing`（含反向用例） |
| P6 | 多租户与权限 | W2 | `tenant-context.ts`、`rbac.guard.ts` | `npm run test:rls`（T-01—T-14） |
| P7 | 审计哈希链 | W9 | `audit.interceptor.ts`、`03-triggers.sql` | 篡改一条 → 校验失败 |
| P8 | 幂等回调 | W8 | `billing/callback.controller.ts` | 重放 3 次只产生 1 条账单 |
| P9 | Excel 导入解析 | W3 | `timesheet/import/*` | 3 份真实样本导入成功 |
| P10 | 原生小程序页面 | W5 | `mini/src/pages/*`、`platform/*`、`utils/*` | 微信开发者工具导入 `apps/mini` 或 compose 联调（原生小程序，无构建命令） |
| P11 | 工作台表格组件 | W10 | `web/src/components/DiffTable.vue` | 200×12 滚动无卡顿 |
| P12 | SDK 生成与前端接入 | W4 | `gen-sdk.mjs`、`sdk/src/*` | `npm run sdk:gen` 后 typecheck |
| P13 | 测试与越权用例 | 全程 | `test/**` | `npm run test` |
| P14 | 缺陷修复（最小改动） | 全程 | 仅涉及缺陷所在文件 | 先补失败用例，再修 |
| P15 | 依赖升级 | 每季 | `package.json`、锁文件 | `npm run verify` 全绿 |
| P16 | 评审、ADR 与提示词迭代 | 每周五 | `docs/adr/*`、`prompts/*` | PR 模板勾选齐全 |

> 承重约束代码与 14 个约束文件见 `docs/人工逐行复核清单.md`，AI 出草稿后必须人工逐行复核。
