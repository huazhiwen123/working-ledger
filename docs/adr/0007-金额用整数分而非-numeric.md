# ADR 0007：金额用整数分而非 numeric

- 状态：已采纳（2026-12-30）
- 决策人：技术负责人
- 关联：AGENTS.md 第 0 节第 1 条

## 背景
对账需要在 2 核 4G 上批处理 5000 行；前端三端需展示一致金额；数据库为 PostgreSQL 15。

## 决策
金额统一为 bigint「分」，通过 `packages/shared/src/money.ts` 封装；数据库列为 `bigint`。

## 备选与放弃原因
1. `numeric(14,2)` + Prisma Decimal：跨端 JSON 序列化需二次转换，前端易误用 `Number()`。
2. `decimal.js`：批处理需字符串转换，实测慢 3—5 倍。
3. `float`：禁止（浮点误差导致对账差异）。

## 影响面
- `money.ts`、所有 `*_cents` 字段、`MoneyText.vue`、导入校验
- 新增金额字段必须走 P2 提示词的第 3 条规则

## 回滚方式
不可回滚（涉及历史数据语义）。如需变更，走 ADR 0007-A 并写数据迁移脚本。
