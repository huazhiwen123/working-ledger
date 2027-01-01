// apps/api/src/modules/timesheet/import/import-errors.ts —— W3 行级 / 列级错误码与中文文案（P9）
// 口径见 docs/W3工时导入设计方案.md §5.4：不新增共享错误码，行级细分原因用 detail.errors[].code。

export const IMPORT_ROW_ERROR = {
  NAME_REQUIRED: "NAME_REQUIRED",
  NAME_TOO_LONG: "NAME_TOO_LONG",
  ID_NO_INVALID: "ID_NO_INVALID",
  DATE_INVALID: "DATE_INVALID",
  DATE_OUT_OF_PERIOD: "DATE_OUT_OF_PERIOD",
  HOURS_REQUIRED: "HOURS_REQUIRED",
  HOURS_INVALID: "HOURS_INVALID",
  HOURS_STEP: "HOURS_STEP",
  HOURS_RANGE: "HOURS_RANGE",
  SHIFT_REQUIRED: "SHIFT_REQUIRED",
  SHIFT_TOO_LONG: "SHIFT_TOO_LONG",
  RATE_INVALID: "RATE_INVALID",
  ATTENDANCE_INVALID: "ATTENDANCE_INVALID",
  DUPLICATE_ROW: "DUPLICATE_ROW",
  WORKER_UNRESOLVED: "WORKER_UNRESOLVED",
  WORKER_AMBIGUOUS: "WORKER_AMBIGUOUS",
} as const;

export type ImportRowErrorCode = (typeof IMPORT_ROW_ERROR)[keyof typeof IMPORT_ROW_ERROR];

export const IMPORT_COLUMN_ERROR = {
  HEADER_NOT_FOUND: "HEADER_NOT_FOUND",
  COLUMN_MISSING: "COLUMN_MISSING",
  MAPPING_INVALID: "MAPPING_INVALID",
  MAPPING_CONFLICT: "MAPPING_CONFLICT",
} as const;

export type ImportColumnErrorCode = (typeof IMPORT_COLUMN_ERROR)[keyof typeof IMPORT_COLUMN_ERROR];

export const IMPORT_ROW_MESSAGES: Record<ImportRowErrorCode, string> = {
  NAME_REQUIRED: "姓名不能为空",
  NAME_TOO_LONG: "姓名不能超过 30 个字符",
  ID_NO_INVALID: "身份证号无法识别（长度不足 4 位或为科学计数法）",
  DATE_INVALID: "工作日期无法识别",
  DATE_OUT_OF_PERIOD: "工作日期不在导入账期内",
  HOURS_REQUIRED: "工时不能为空",
  HOURS_INVALID: "工时不是有效数字",
  HOURS_STEP: "工时须为 0.5 小时的整数倍",
  HOURS_RANGE: "工时须大于 0 且不超过 24 小时",
  SHIFT_REQUIRED: "班次不能为空",
  SHIFT_TOO_LONG: "班次不能超过 16 个字符",
  RATE_INVALID: "单价无法识别或超出范围",
  ATTENDANCE_INVALID: "出勤符号无法识别",
  DUPLICATE_ROW: "与前面的行重复",
  WORKER_UNRESOLVED: "未匹配到已建档工人，请补充身份证号",
  WORKER_AMBIGUOUS: "匹配到多名工人，请补充身份证号",
};

export const IMPORT_COLUMN_MESSAGES: Record<ImportColumnErrorCode, string> = {
  HEADER_NOT_FOUND: "未找到表头行",
  COLUMN_MISSING: "缺少必填列",
  MAPPING_INVALID: "列映射指向不存在的列",
  MAPPING_CONFLICT: "同一列被映射给多个字段",
};

export const duplicateRowMessage = (firstRow: number): string => `与第 ${String(firstRow)} 行重复`;
