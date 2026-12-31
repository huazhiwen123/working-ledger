// apps/api/src/modules/recon/recon-types.ts —— W4 比对引擎纯函数类型（不依赖 Nest / Prisma / DB）
// 口径见 docs/W4差异比对设计方案.md §5（规则）、§7（代码落点）、§9（净额守恒）。
// 金额一律整数分（number）；工时一律 0.5 小时整数步长。

export type RuleCode = "R-01" | "R-02" | "R-03" | "R-04" | "R-05" | "R-06" | "R-07" | "R-08";

export type RuleType = "AMOUNT" | "HINT";

/** 申报明细（timesheet_item 的引擎输入投影） */
export interface ReconTimesheetItem {
  id: string;
  workerId: string;
  /** YYYY-MM（申报账期，可与 workDate 所属月不一致 → R-06） */
  period: string;
  /** YYYY-MM-DD */
  workDate: string;
  hoursHalfStep: number;
  rateCents: number;
  amountCents: number;
  /** ISO 时间戳：重复行取首行 / 参考单价取最近一条的稳定排序依据 */
  createdAt: string;
}

/** 考勤记录（attendance_record 的引擎输入投影） */
export interface ReconAttendance {
  workerId: string;
  /** YYYY-MM-DD */
  workDate: string;
  hoursHalfStep: number;
}

/** 规则产出的差异草稿（未落库；diffId / runId 由仓储层写入） */
export interface ReconDiffDraft {
  ruleCode: RuleCode;
  workerId: string;
  workDate: string;
  /** 申报行 id；「有考勤无申报」为 null */
  itemId: string | null;
  amountDeltaCents: number;
  detail: Record<string, unknown>;
}
