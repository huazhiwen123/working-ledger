// apps/api/src/modules/timesheet/errors.ts —— 模块内错误码常量（沿用共享 ERR）
export const TIMESHEET_ERRORS = {
  NOT_FOUND: "RESOURCE_NOT_FOUND",
  DENIED: "PERM_DENIED",
  INVALID: "VALIDATION_FAILED",
} as const;

export type TimesheetErrorCode = (typeof TIMESHEET_ERRORS)[keyof typeof TIMESHEET_ERRORS];
