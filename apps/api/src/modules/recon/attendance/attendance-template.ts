// apps/api/src/modules/recon/attendance/attendance-template.ts —— 考勤导入列定义、别名表、表头识别与映射解析（纯函数）
// 口径见 docs/W4差异比对设计方案.md D9（方案 A）：模板 attendance-import-v1.xlsx，5 列（姓名/身份证号/工作日期/班次/工时）。
// 复用 W3 的 normalizeHeaderText / columnLetter / columnIndex；改模板列须同步 scripts/gen-attendance-template.mjs。
import {
  IMPORT_COLUMN_ERROR,
  IMPORT_COLUMN_MESSAGES,
  type ImportColumnErrorCode,
} from "../../timesheet/import/import-errors.js";
import {
  columnIndex,
  columnLetter,
  normalizeHeaderText,
  type ColumnRef,
  type RawCell,
} from "../../timesheet/import/template.js";

export { columnIndex, columnLetter };

export const ATTENDANCE_TEMPLATE_VERSION = "v1";
export const ATTENDANCE_TEMPLATE_FILE = "attendance-import-v1.xlsx";
export const HEADER_SCAN_ROWS = 10;
export const HEADER_MIN_SCORE = 2;

export const ATTENDANCE_COLUMN_KEYS = ["name", "idNo", "workDate", "shift", "hours"] as const;
export type AttendanceColumnKey = (typeof ATTENDANCE_COLUMN_KEYS)[number];

export const ATTENDANCE_REQUIRED_KEYS: readonly AttendanceColumnKey[] = ["name", "workDate", "shift", "hours"];

export const ATTENDANCE_COLUMN_LABELS: Record<AttendanceColumnKey, string> = {
  name: "姓名",
  idNo: "身份证号",
  workDate: "工作日期",
  shift: "班次",
  hours: "工时",
};

const RAW_ALIASES: Record<AttendanceColumnKey, readonly string[]> = {
  name: ["姓名", "员工姓名", "工人姓名", "名字"],
  idNo: ["身份证号", "身份证", "身份证号码", "证件号", "证件号码"],
  workDate: ["日期", "工作日期", "出勤日期", "考勤日期", "考勤日"],
  shift: ["班次", "班次代码", "班制", "班别", "班次名称", "shift"],
  hours: ["工时", "小时", "小时数", "工作时长", "出勤工时", "考勤工时"],
};

const ALIAS_TO_KEY: ReadonlyMap<string, AttendanceColumnKey> = new Map(
  ATTENDANCE_COLUMN_KEYS.flatMap((key) => RAW_ALIASES[key].map((alias) => [normalizeHeaderText(alias), key] as const)),
);

export type AttendanceColumnMapping = Partial<Record<AttendanceColumnKey, ColumnRef>>;

export interface AttendanceUnmappedColumn {
  column: string;
  header: string;
}

export interface AttendanceHeaderDetection {
  /** 0-based 行下标 */
  rowIndex: number;
  score: number;
}

export interface AttendanceMappingDetection {
  mapping: AttendanceColumnMapping;
  matchedCount: number;
  unmappedColumns: AttendanceUnmappedColumn[];
}

export interface AttendanceColumnError {
  columnKey: string | null;
  code: ImportColumnErrorCode;
  message: string;
}

export interface AttendanceMappingResolution {
  mapping: AttendanceColumnMapping;
  unmappedColumns: AttendanceUnmappedColumn[];
  missingRequired: AttendanceColumnKey[];
  columnErrors: AttendanceColumnError[];
}

function headerLabel(value: RawCell): string {
  if (value === null || value === undefined || value instanceof Date) return "";
  return String(value).replace(/[\u3000\u00a0]/g, " ").trim();
}

function columnError(columnKey: string | null, code: ImportColumnErrorCode, message?: string): AttendanceColumnError {
  return { columnKey, code, message: message ?? IMPORT_COLUMN_MESSAGES[code] };
}

function parseColumnKey(raw: string): AttendanceColumnKey | undefined {
  return ATTENDANCE_COLUMN_KEYS.find((key) => key === raw);
}

/** 单行表头得分 = 命中考勤别名的单元格数。 */
export function headerScore(row: readonly RawCell[]): number {
  let score = 0;
  for (const cell of row) {
    if (ALIAS_TO_KEY.get(normalizeHeaderText(cell)) !== undefined) score += 1;
  }
  return score;
}

/** 扫描前 10 行，取得分最高且 ≥ 2 的行为表头行（同分取靠前者）；找不到返回 null。 */
export function findHeaderRow(rows: readonly (readonly RawCell[])[]): AttendanceHeaderDetection | null {
  let best: AttendanceHeaderDetection | null = null;
  const limit = Math.min(rows.length, HEADER_SCAN_ROWS);
  for (let i = 0; i < limit; i += 1) {
    const row = rows[i];
    if (row === undefined) continue;
    const score = headerScore(row);
    if (score >= HEADER_MIN_SCORE && (best === null || score > best.score)) {
      best = { rowIndex: i, score };
    }
  }
  return best;
}

/** 按别名自动识别列映射；同名列键重复出现时取最左侧，其余列归入未映射。 */
export function detectMapping(headerRow: readonly RawCell[]): AttendanceMappingDetection {
  const mapping: AttendanceColumnMapping = {};
  const unmappedColumns: AttendanceUnmappedColumn[] = [];
  headerRow.forEach((cell, index) => {
    const header = headerLabel(cell);
    if (header === "") return;
    const key = ALIAS_TO_KEY.get(normalizeHeaderText(cell));
    if (key !== undefined && mapping[key] === undefined) {
      mapping[key] = { column: columnLetter(index), header };
    } else {
      unmappedColumns.push({ column: columnLetter(index), header });
    }
  });
  return { mapping, matchedCount: Object.keys(mapping).length, unmappedColumns };
}

function usedColumns(mapping: AttendanceColumnMapping): Set<string> {
  const used = new Set<string>();
  for (const key of ATTENDANCE_COLUMN_KEYS) {
    const ref = mapping[key];
    if (ref !== undefined) used.add(ref.column);
  }
  return used;
}

function applyExplicit(
  headerRow: readonly RawCell[],
  mapping: AttendanceColumnMapping,
  explicit: Readonly<Record<string, string>>,
  errors: AttendanceColumnError[],
): void {
  for (const [rawKey, rawColumn] of Object.entries(explicit)) {
    const key = parseColumnKey(rawKey);
    if (key === undefined) {
      errors.push(columnError(rawKey, IMPORT_COLUMN_ERROR.MAPPING_INVALID, `未知列键：${rawKey}`));
      continue;
    }
    const index = columnIndex(rawColumn);
    const header = index === null || index >= headerRow.length ? "" : headerLabel(headerRow[index] ?? null);
    if (index === null || header === "") {
      errors.push(columnError(key, IMPORT_COLUMN_ERROR.MAPPING_INVALID, `列映射指向不存在的列：${rawColumn}`));
      continue;
    }
    mapping[key] = { column: columnLetter(index), header };
  }
}

function findConflicts(mapping: AttendanceColumnMapping, errors: AttendanceColumnError[]): void {
  const seen = new Map<string, AttendanceColumnKey>();
  for (const key of ATTENDANCE_COLUMN_KEYS) {
    const ref = mapping[key];
    if (ref === undefined) continue;
    const first = seen.get(ref.column);
    if (first === undefined) {
      seen.set(ref.column, key);
    } else {
      errors.push(
        columnError(key, IMPORT_COLUMN_ERROR.MAPPING_CONFLICT, `列 ${ref.column} 同时映射给 ${first} 与 ${key}`),
      );
    }
  }
}

/** 解析最终考勤列映射：显式 mapping 覆盖自动识别；返回映射、未映射列、缺失必填列与列级错误。 */
export function resolveMapping(
  headerRow: readonly RawCell[],
  explicit?: Readonly<Record<string, string>>,
): AttendanceMappingResolution {
  const auto = detectMapping(headerRow);
  const mapping: AttendanceColumnMapping = { ...auto.mapping };
  const columnErrors: AttendanceColumnError[] = [];
  if (explicit !== undefined) applyExplicit(headerRow, mapping, explicit, columnErrors);
  findConflicts(mapping, columnErrors);

  const missingRequired = ATTENDANCE_REQUIRED_KEYS.filter((key) => mapping[key] === undefined);
  for (const key of missingRequired) {
    columnErrors.push(columnError(key, IMPORT_COLUMN_ERROR.COLUMN_MISSING, `缺少必填列：${ATTENDANCE_COLUMN_LABELS[key]}`));
  }

  const used = usedColumns(mapping);
  const unmappedColumns: AttendanceUnmappedColumn[] = [];
  headerRow.forEach((cell, index) => {
    const header = headerLabel(cell);
    const column = columnLetter(index);
    if (header !== "" && !used.has(column)) unmappedColumns.push({ column, header });
  });
  return { mapping, unmappedColumns, missingRequired, columnErrors };
}
