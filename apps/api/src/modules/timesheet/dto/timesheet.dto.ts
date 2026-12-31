// apps/api/src/modules/timesheet/dto/timesheet.dto.ts —— 接口契约唯一事实源
import { z } from "zod";

export const TimesheetIdDto = z.object({
  id: z.string().uuid(),
});
export type TimesheetIdDto = z.infer<typeof TimesheetIdDto>;

/** 工时按 0.5 小时整数步长；金额在服务端由 Money 计算，不接受客户端传入金额。 */
export const UpdateTimesheetDto = z.object({
  hoursHalfStep: z.number().int().min(1).max(48),
});
export type UpdateTimesheetDto = z.infer<typeof UpdateTimesheetDto>;

export interface TimesheetView {
  id: string;
  period: string;
  hoursHalfStep: number;
  amountCents: string; // bigint 序列化为字符串，避免 JSON 精度丢失
}
