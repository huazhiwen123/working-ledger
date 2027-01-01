// apps/api/src/modules/recon/dto/recon.dto.ts —— W4 差异比对契约（Zod，接口唯一事实源）
// 口径见 docs/W4差异比对设计方案.md §6（接口契约）、§7（代码落点）；改后 `npm run sdk:gen`。
import { z } from "zod";
import type { DiffStatus, ReconRunStatus } from "@wl/shared";
import type { RuleConfigByCode } from "../rules/rule-registry.js";
import type { RuleCode, RuleType } from "../recon-types.js";
import type { RuleStat } from "../recon-summary.js";

const PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
export const RECON_RULE_CODES = ["R-01", "R-02", "R-03", "R-04", "R-05", "R-06", "R-07", "R-08"] as const;
const DIFF_STATUSES = ["OPEN", "ACCEPTED", "DISPUTED", "RESOLVED"] as const;

const ReconPeriodDto = z.string().trim().regex(PERIOD_PATTERN, "账期格式须为 YYYY-MM");
const ReconRuleCodeDto = z.enum(RECON_RULE_CODES);
const ReconDiffStatusDto = z.enum(DIFF_STATUSES);

/** POST /v1/recon/runs */
export const ReconRunCreateDto = z.object({
  supplierId: z.uuid(),
  period: ReconPeriodDto,
});
export type ReconRunCreateDto = z.infer<typeof ReconRunCreateDto>;

export const ReconRunIdDto = z.object({ runId: z.uuid() });
export type ReconRunIdDto = z.infer<typeof ReconRunIdDto>;

/** GET /v1/recon/diffs（query 一律字符串，分页数字用 coerce）；supplierId 对 supplier 会话可省略（W5 §4.1 取绑定值） */
export const ReconDiffQueryDto = z.object({
  supplierId: z.uuid().optional(),
  period: ReconPeriodDto,
  runId: z.uuid().optional(),
  status: ReconDiffStatusDto.optional(),
  ruleCode: ReconRuleCodeDto.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export type ReconDiffQueryDto = z.infer<typeof ReconDiffQueryDto>;

/** GET /v1/recon/summary */
export const ReconSummaryQueryDto = z.object({
  supplierId: z.uuid().optional(),
  period: ReconPeriodDto,
});
export type ReconSummaryQueryDto = z.infer<typeof ReconSummaryQueryDto>;

/** POST /v1/recon/diffs/:diffId/respond（W5 §4.3）：DISPUTE 必填备注由服务层校验（422 REMARK_REQUIRED） */
export const ReconDiffIdParamDto = z.object({ diffId: z.uuid() });
export type ReconDiffIdParamDto = z.infer<typeof ReconDiffIdParamDto>;

export const ReconRespondActionDto = z.enum(["ACCEPT", "DISPUTE"]);
export type ReconRespondActionDto = z.infer<typeof ReconRespondActionDto>;

export const ReconRespondDto = z.object({
  action: ReconRespondActionDto,
  remark: z.string().trim().min(1).max(500).optional(),
});
export type ReconRespondDto = z.infer<typeof ReconRespondDto>;

/** POST /v1/recon/diffs/respond-batch：仅确认支持批量，≤100 条原子 */
export const ReconRespondBatchDto = z.object({
  diffIds: z.array(z.uuid()).min(1).max(100),
  action: z.literal("ACCEPT"),
  remark: z.string().trim().min(1).max(500).optional(),
});
export type ReconRespondBatchDto = z.infer<typeof ReconRespondBatchDto>;

/** GET /v1/recon/diffs/export —— 同 diffs 过滤条件，忽略分页（全量 ≤5,000 行） */
export const ReconDiffExportQueryDto = z.object({
  supplierId: z.uuid().optional(),
  period: ReconPeriodDto,
  runId: z.uuid().optional(),
  status: ReconDiffStatusDto.optional(),
  ruleCode: ReconRuleCodeDto.optional(),
});
export type ReconDiffExportQueryDto = z.infer<typeof ReconDiffExportQueryDto>;

/** PATCH /v1/recon/rules/:code —— code 由服务层校验（非法 → 422 RULE_CODE_INVALID） */
export const ReconRuleCodeParamDto = z.object({ code: z.string().trim().min(1).max(16) });
export type ReconRuleCodeParamDto = z.infer<typeof ReconRuleCodeParamDto>;

/** PATCH /v1/recon/rules/:code —— config 为覆盖片段，按规则 schema 与默认值合并校验 */
export const ReconRulePatchDto = z
  .strictObject({
    enabled: z.boolean().optional(),
    config: z.record(z.string(), z.unknown()).optional(),
  })
  .refine((d) => d.enabled !== undefined || d.config !== undefined, { error: "至少提供 enabled 或 config" });
export type ReconRulePatchDto = z.infer<typeof ReconRulePatchDto>;

export interface ReconRunSummary {
  runId: string;
  supplierId: string;
  period: string;
  status: ReconRunStatus;
  timesheetCount: number;
  attendanceCount: number;
  diffCount: number;
  declaredTotalCents: number;
  attendanceBaseTotalCents: number;
  deltaNetCents: number;
  byRule: RuleStat[];
  createdBy: string;
  createdAt: string;
  finishedAt: string | null;
}

/** 与 12 列导出（§8.1）一一对应；detail 中缺失的字段以 null 返回（导出/PDF 渲染为空）。 */
export interface ReconDiffRow {
  diffId: string;
  ruleCode: RuleCode;
  ruleName: string;
  supplierName: string;
  period: string;
  workerMasked: string;
  idLast4: string;
  workDate: string;
  declaredHalfSteps: number | null;
  attendanceHalfSteps: number | null;
  declaredAmountCents: number | null;
  amountDeltaCents: number;
  status: DiffStatus;
  respondedAt: string | null;
  respondRemark: string | null;
  /** D6：同 (worker, work_date, rule_code) 在历史 run 已 ACCEPTED/DISPUTED（新 run 仍 OPEN，仅作提示）。 */
  historyResponded: boolean;
  detail: Record<string, unknown>;
}

export interface ReconDiffList {
  runId: string;
  total: number;
  page: number;
  pageSize: number;
  items: ReconDiffRow[];
}

export interface ReconSummary {
  runId: string;
  supplierId: string;
  period: string;
  declaredTotalCents: number;
  attendanceBaseTotalCents: number;
  deltaNetCents: number;
  diffCount: number;
  byRule: RuleStat[];
  balanced: boolean;
}

export interface ReconRuleView {
  code: RuleCode;
  name: string;
  type: RuleType;
  enabled: boolean;
  config: RuleConfigByCode[RuleCode];
  defaults: RuleConfigByCode[RuleCode];
}

export interface ReconRuleList {
  rules: ReconRuleView[];
}


/** 服务层入参：控制器经 BindingService.resolveSupplierId（W5 §4.1 会话绑定收紧）解析后 supplierId 必有。 */
export type ResolvedReconDiffQuery = Omit<ReconDiffQueryDto, "supplierId"> & { supplierId: string };
export type ResolvedReconDiffExportQuery = Omit<ReconDiffExportQueryDto, "supplierId"> & { supplierId: string };

/** POST /v1/recon/diffs/:diffId/respond 成功响应（W5 §4.3）：新状态与响应留痕。 */
export interface ReconRespondResult {
  diffId: string;
  status: "ACCEPTED" | "DISPUTED";
  respondedAt: string;
  respondRemark: string | null;
}

export interface ReconRespondFailure {
  diffId: string;
  status: DiffStatus;
}

/** POST /v1/recon/diffs/respond-batch 成功响应：原子确认，failed 恒为空（失败整批 409/404）。 */
export interface ReconRespondBatchResult {
  accepted: number;
  failed: ReconRespondFailure[];
}
