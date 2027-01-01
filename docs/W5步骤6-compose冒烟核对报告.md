# W5 步骤 6 compose 冒烟核对报告（2027-01-01）

- 依据：`docs/W5供应商账号与差异响应设计方案.md` §7（冒烟链路）与 §9 步骤 6；`docs/W4差异比对交付状态.md` §4（W4 冒烟做法）；《12周验收表》W5 行（验收：供应商自助提交并回写差异状态；Gate：闭环）。
- 结论：**核对通过。** 2027-01-01 21:36 在 compose 5 容器环境复跑 `smoke-harness.mjs`，**40/40 断言通过、0 失败**，链路（工厂绑定 → 供应商自助申报 → 考勤导入 → 比对 → 差异响应 → 库内核对 → 清理）与首次冒烟（2027-01-01，commit `68039d3`）结论一致；临时租户清理后 11 张表 0 残留，审计哈希链校验 `true`。
- 说明：本次核对为**复跑验证**，未改仓库代码；仅刷新 `D:/WBdata/smoke-w5/` 下 `report.json`、`run.log`、`db-verify.txt`。

## 1. 运行环境与方法

| 项 | 内容 |
|---|---|
| 时间 | 2027-01-01 21:36:46—21:36:50（北京时间，`report.json` 的 `startedAt/finishedAt` 为 13:36:46Z/13:36:50Z），单次全链路约 4 秒 |
| 环境 | compose 5 容器 `infra-pg-1` / `infra-redis-1` / `infra-storage-1` / `infra-api-1` / `infra-nginx-1` 均运行；入口 `https://localhost/api`（自签证书，仅本地冒烟），`/api/health` 200 |
| 脚本 | `D:/WBdata/smoke-w5/smoke-harness.mjs`（全链路 API 冒烟，可重入：开头先执行 `cleanup.sql` 再执行 `seed.sql`） |
| 造数边界 | `seed.sql` 仅用 SQL 造临时租户 `0a000000-0000-4000-8000-0000000000d1` 与供应商 `…00d2`（W5 无供应商建档接口）；**绑定、申报、考勤导入、比对、响应全部走真实 API 经 nginx→api→pg** |
| 登录票据 | compose 为 real 微信适配器且无真实 AppID，`/v1/auth/wechat` 无法用假 code 换票；按 W4/步骤 5 同法以 `JWT_SECRET` 自签会话票据代替（`session-ticket.ts` 同算法，等价登录换票结果）。供应商成员由绑定接口真实建档 |
| 产物 | `D:/WBdata/smoke-w5/`：`report.json`（40 项断言 + 请求/响应原文）、`run.log`、`db-verify.txt`、`attendance-w5.xlsx`、`seed.sql`、`cleanup.sql`、`xlsx-builder.mjs`、`smoke-harness.mjs` |

## 2. 断言结果（40/40）

| 分组 | 项数 | 结果 | 关键证据 |
|---|---|---|---|
| 环境预检 | 2 | ✅ | 5 容器全运行；`/api/health` 200 |
| 工厂绑定 | 2 | ✅ | `POST /v1/admin/suppliers/:id/bindings` `{phoneMasked:"138****0606"}` → 200 `supplierId=…00d2`、`userId=511ccb2c-109f-4346-8786-3aa5726ff984`、`memberCreated:true`、`rebound:false`；重复绑定 → `memberCreated:false`、`rebound:true`（幂等） |
| 供应商 me | 2 | ✅ | `supplierBinding = {supplierId:…00d2, supplierName:"W5冒烟供应商"}`；`perms = [timesheet.read, timesheet.write, timesheet.import, recon.read, recon.respond]`（含 `recon.respond`，仅 supplier） |
| 自助申报 | 7 | ✅ | 4 条成功：张三 01-05 8h×¥25.50=¥204.00（20400 分）、李四 01-06 / 王五 01-07 / 赵六 01-08 各 8h×¥20=¥160.00（16000 分），`period=2027-01`；同工人同日重复 → 200 `DUPLICATE_ENTRY` 返回既有 `itemId` 与 20400 分；未建档且无证件后四位 → 422 `VALIDATION_FAILED` / `reason=WORKER_UNRESOLVED`；工厂会话直调 → 422 `VALIDATION_FAILED` / `reason=SUPPLIER_REQUIRED` |
| 考勤导入 | 3 | ✅ | 预览 3 行 0 错误，样本证件号脱敏为 `********1001` / `********4004` / `********5005`（响应无证件原文）；导入 200 `IMPORTED` 3 行（batch `e2f46341-…`）；同文件重传 200 `DUPLICATE_IMPORT` 返回既有批次；钱七由考勤导入自动建档 |
| 比对 | 3 | ✅ | `POST /v1/recon/runs` → `SUCCEEDED`：申报 4 / 考勤 3 / 差异 4（R-01×1、R-03×2、R-04×1，其余 0）；守恒恒等式 68,400 − 31,300 = 37,100 分；`GET /v1/recon/summary` `balanced:true` 且净额 37,100 一致 |
| 差异清单与响应 | 9 | ✅ | 清单 4 条均 `OPEN`，不含已对平的赵六；命中 R-01 张\*（`2b6750d3-…`）、R-03 李\*+王\*（`0ff955c2-…`、`5142d192-…`）、R-04 钱\*（`8bbc351a-…`）；R-01 单条 ACCEPT → `ACCEPTED` + `respondedAt`；已处置再响应 → 409 `STATE_TRANSITION_ILLEGAL` / `reason=DIFF_NOT_OPEN`；R-04 缺备注 → 422 `reason=REMARK_REQUIRED`，带备注 → `DISPUTED` 并回显理由；批量确认 2 条 R-03 → `{accepted:2, failed:[]}`；回读 4 条均已处置、`respondedAt` 非空、R-04 带备注 |
| 库内核对 | 11 | ✅ | 见 §4：`member` 绑定、人工申报 4 条合计 68,400 分且 `source_import_id IS NULL`、考勤 3 条、`import_batch` 1 条、工人 5 名、`recon_run` 汇总、4 条差异响应回写、审计 14 条分布、`audit_chain_verify=true`、清理 0 残 |
| 清理 | 1 | ✅ | `residual = 0\|0\|0\|0\|0\|0\|0\|0\|0\|0\|0`（11 张表全 0 残） |

## 3. 金额逐笔复核（与 `recon_run` / `summary` 自洽）

| 差异 | 规则 | 工人 | 日期 | 差异金额（分） | 计算说明 |
|---|---|---|---|---:|---|
| `2b6750d3-…` | R-01 工时不一致 | 张\* | 2027-01-05 | 5,100 | 申报 8h×25.50=20,400 − 考勤 6h×25.50=15,300 |
| `0ff955c2-…` | R-03 有申报无考勤 | 李\* | 2027-01-06 | 16,000 | 申报 8h×20.00=16,000，无考勤 |
| `5142d192-…` | R-03 有申报无考勤 | 王\* | 2027-01-07 | 16,000 | 申报 8h×20.00=16,000，无考勤 |
| `8bbc351a-…` | R-04 有考勤无申报 | 钱\* | 2027-01-09 | 0 | 仅考勤 8h，无申报单价可计价 |
| **合计** | | | | **37,100** | = 申报合计 68,400 − 考勤基准 31,300，与 `deltaNetCents=37100` 一致 |

- 赵六 01-08 申报 8h 与考勤 8h 一致，确实未生成差异（`diffCount=4`，清单无赵\*）。
- `byRule` 金额分布：R-01 delta 5,100 + R-03 delta 32,000 + R-04 delta 0 = 37,100；提示类 R-02/R-05—R-08 计数与 delta 均为 0。

## 4. 库内核对明细（`db-verify.txt`，租户 `…00d1`）

| 表 / 项 | 核对结果 |
|---|---|
| `member`（绑定） | `511ccb2c-… \| …00d2 \| supplier \| openid=NULL`：绑定到目标供应商、角色 `supplier`、openid 待首次登录映射 |
| `timesheet_item`（人工申报） | 4 条、`source_import_id IS NULL` 4/4、合计 68,400 分；明细：张\* 1001 01-05 工时 16 半时×2550=20400；李\* 2002 01-06 2000×16=16000；王\* 3003 01-07 2000×16=16000；赵\* 4004 01-08 2000×16=16000（工时列存半时步长，16 = 8h） |
| `attendance_record`（考勤导入） | 3 条：张\* 01-05 白班 6h（12 半时）；赵\* 01-08 白班 8h；钱\* 01-09 白班 8h |
| `import_batch` | 仅 1 条：`ATTENDANCE \| IMPORTED \| 3 \| 3 \| 0`（总数/导入/忽略/错误） |
| `worker` | 5 名：张\* 1001、李\* 2002、王\* 3003、赵\* 4004、钱\* 5005（各自动/绑定申报建档一次，无重复） |
| `recon_run` | 最新 run `891bad84-…`：`SUCCEEDED \| 4 \| 3 \| 4 \| 68400 \| 31300 \| 37100` |
| `recon_diff` 状态 | `R-01:ACCEPTED, R-03:ACCEPTED, R-03:ACCEPTED, R-04:DISPUTED` |
| `recon_diff` 响应回写 | 4/4 行 `responded_by`=绑定成员 userId `511ccb2c-…`、`responded_at` 非空；R-04 `respond_remark`=「2027-01-05 当日未排班，考勤记录有误，请工厂核对」 |
| `recon_diff` 金额明细 | R-01 5100 / R-03 16000 / R-03 16000 / R-04 0 |
| `audit_log`（14 条） | `POST:BindingController.bind` 2、`POST:EntryController.create` 5（4 成功 + 1 重复业务结果）、`POST:AttendanceController.preview` 1、`POST:AttendanceController.submit` 2（导入 + 重传）、`POST:ReconController.createRun` 1、`POST:ReconController.respond` 2、`POST:ReconController.respondBatch` 1 |
| 审计哈希链 | `audit_chain_verify('…00d1') = true` |
| 清理后残留 | `tenant\|member\|supplier\|worker\|item\|batch\|row_error\|attendance\|run\|diff\|audit` 11 项全 0；另单独 SQL 复核 `tenant/audit_log/recon_diff` 均 0 |

## 5. 边界说明与遗留

| # | 事项 | 说明 |
|---|---|---|
| 1 | 登录换票使用会话票据桩 | compose 为 real 微信适配器且无真实 AppID，`/v1/auth/wechat` 无法用假 code 换票；以 `JWT_SECRET` 自签会话票据代替（算法同 `apps/api/src/common/session-ticket.ts`，服务端 `assertBinding` 允许未登记 sessionId），属等价登录结果，不影响申报/比对/响应链路验证。真机 code2Session 联调归 W11 |
| 2 | 临时租户与供应商由 SQL 造数 | W5 无供应商建档接口（供应商由主数据/运营侧录入），`seed.sql` 仅造 `tenant` + `supplier` 两行；脚本开头先 `cleanup.sql`，可重复执行 |
| 3 | 断言修正记录 | 首次冒烟（2027-01-01，commit `68039d3`）39/40，失败项为回读断言中中文排序期望写反（李 U+674E < 王 U+738B），修正字面量后 40/40；本次复跑结论一致 |
| 4 | 冒烟环境迁移记录 | 步骤 5 联调时已重建 `wl-api` 镜像并修复 compose 库 `_prisma_migrations` 中步骤 1 手工落地迁移的失败记录（`migrate resolve --applied` + 清理失败行），entrypoint 自动应用 `20270101010000_recon_diff_respond`；步骤 6 及本次复跑直接沿用该环境，详见项目日志 2027-01-01 |
| 5 | 与 W5 设计稿关系 | 本报告为 §9 步骤 6 的复跑核对证据，结论与设计稿首行状态行、`§9 步骤 6` 记录一致；正式交付文档见后续步骤 7 `docs/W5供应商账号与差异响应交付状态.md` |

## 6. 复跑方式

```bash
# 前置：compose 5 容器运行中（pg/redis/storage/api/nginx），/api/health 200
cd D:/WBdata/smoke-w5
node smoke-harness.mjs > run.log 2>&1; echo "exit=$?"
grep -E "^FAIL|^SUMMARY" run.log        # 期望：SUMMARY passed=40 failed=0
node -e "const r=require('./report.json'); console.log(r.passed, r.failed, r.residual)"
```

脚本可重入：每次运行先 `cleanup.sql` 再 `seed.sql`，结束后再 `cleanup.sql` 并回读 11 张表残留计数。
