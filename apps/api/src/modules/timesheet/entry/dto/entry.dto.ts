// apps/api/src/modules/timesheet/entry/dto/entry.dto.ts —— W5 逐日申报契约（Zod，接口唯一事实源）
// 口径见 docs/W5供应商账号与差异响应设计方案.md §4.2（D5-A：单条 (worker, work_date, hours, rate)）。
import { z } from "zod";

const WORK_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
/** 与 W3 row-rules MAX_NAME_LENGTH 同口径。 */
const NAME_MAX = 30;
/** 与 W3 normalizeRate MAX_RATE_CENTS 同口径（0—1,000,000 分）。 */
const RATE_CENTS_MAX = 1_000_000;
/** 与 W3 normalizeHours MAX_HOURS_HALF_STEPS 同口径（1—48 步 = 0.5—24 小时）。 */
const HOURS_HALF_STEP_MAX = 48;

/** 逐日申报工人：有身份证后四位按盲索引匹配/建档；无则按姓名掩码唯一命中（未命中/歧义 422）。
 *  注意：契约只收 idLast4（证件后四位）——L8 硬约束（audit.interceptor assertNoPii）拒绝请求体含证件原文，
 *  且盲索引本就只依赖 (supplierId, idLast4, 姓名首字)，收原文无任何匹配收益。 */
export const EntryWorkerDto = z.object({
  name: z.string().trim().min(1, "姓名必填").max(NAME_MAX),
  idLast4: z.string().regex(/^\d{4}$/, "身份证后四位须为 4 位数字").optional(),
});
export type EntryWorkerDto = z.infer<typeof EntryWorkerDto>;

/** POST /v1/timesheet/entries（supplier 会话取绑定 supplierId，见 BindingService.requireSupplierId）。 */
export const TimesheetEntryCreateDto = z.object({
  /** YYYY-MM-DD；账期月由服务端从该日期推导（period = workDate 前 7 位），无需单独传。 */
  workDate: z.string().regex(WORK_DATE_PATTERN, "工作日期须为 YYYY-MM-DD"),
  worker: EntryWorkerDto,
  hoursHalfStep: z.number().int().min(1).max(HOURS_HALF_STEP_MAX),
  rateCents: z.number().int().min(0).max(RATE_CENTS_MAX),
});
export type TimesheetEntryCreateDto = z.infer<typeof TimesheetEntryCreateDto>;

/** 新建成功响应（§5 契约：200 { itemId, workerId, amountCents }）。 */
export interface EntryCreatedResult {
  itemId: string;
  workerId: string;
  amountCents: number;
  workDate: string;
  period: string;
  duplicate: false;
}

/** DUPLICATE_ENTRY（200 业务结果）detail：返回既有行，供小程序端提示「当日已申报」。 */
export interface EntryDuplicateDetail {
  itemId: string;
  workerId: string;
  amountCents: number;
  workDate: string;
  duplicate: true;
}
