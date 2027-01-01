// apps/api/src/modules/timesheet/import/worker-resolve.ts —— 工人匹配计划（纯函数，不碰 DB；P9）
// 口径见 docs/W3工时导入设计方案.md D3：有身份证按盲索引（未命中待自动建档）；无身份证按姓名掩码唯一命中放行。
import { maskId } from "../../../common/pii.js";
import { IMPORT_ROW_ERROR, IMPORT_ROW_MESSAGES } from "./import-errors.js";
import type { ImportRowError, NormalizedImportRow } from "./row-rules.js";
import type { ColumnRef } from "./template.js";

export interface WorkerRef {
  id: string;
  pii_index: string;
  name_masked: string;
  id_last4: string;
}

/** 工人匹配只依赖行号、工人键与身份证后 4 位（W3 工时行 / W4 考勤行共用）。 */
export interface WorkerResolvableRow {
  row: number;
  workerKey: string;
  idLast4: string | null;
}

export interface PlannedRowOf<T extends WorkerResolvableRow> {
  row: T;
  /** 已匹配到的工人 id；null 表示待自动建档 */
  workerId: string | null;
  /** 待自动建档时的盲索引；已匹配时为 null */
  piiIndex: string | null;
}

export type PlannedRow = PlannedRowOf<NormalizedImportRow>;

export interface WorkerPlan<T extends WorkerResolvableRow = NormalizedImportRow> {
  rows: Array<PlannedRowOf<T>>;
  errors: ImportRowError[];
}

/** 只读取 idNo 列位置（工时 / 考勤映射均可传入）。 */
export interface IdNoColumnMapping {
  readonly idNo?: ColumnRef | undefined;
}

type WorkerErrorCode = "WORKER_UNRESOLVED" | "WORKER_AMBIGUOUS";

type SinglePlan =
  | { ok: true; workerId: string | null; piiIndex: string | null }
  | { ok: false; code: WorkerErrorCode };

const ID_PREFIX = "id:";
const NAME_PREFIX = "name:";

function planById(piiIndex: string, workers: readonly WorkerRef[]): SinglePlan {
  const hit = workers.find((w) => w.pii_index === piiIndex);
  if (hit === undefined) return { ok: true, workerId: null, piiIndex };
  return { ok: true, workerId: hit.id, piiIndex: null };
}

function planByName(nameMasked: string, workers: readonly WorkerRef[]): SinglePlan {
  const hits = workers.filter((w) => w.name_masked === nameMasked);
  const only = hits.length === 1 ? hits[0] : undefined;
  if (only !== undefined) return { ok: true, workerId: only.id, piiIndex: null };
  return { ok: false, code: hits.length === 0 ? IMPORT_ROW_ERROR.WORKER_UNRESOLVED : IMPORT_ROW_ERROR.WORKER_AMBIGUOUS };
}

function planOne(row: WorkerResolvableRow, workers: readonly WorkerRef[]): SinglePlan {
  if (row.workerKey.startsWith(ID_PREFIX)) return planById(row.workerKey.slice(ID_PREFIX.length), workers);
  if (row.workerKey.startsWith(NAME_PREFIX)) return planByName(row.workerKey.slice(NAME_PREFIX.length), workers);
  return { ok: false, code: IMPORT_ROW_ERROR.WORKER_UNRESOLVED };
}

function workerError(row: WorkerResolvableRow, mapping: IdNoColumnMapping, code: WorkerErrorCode): ImportRowError {
  const error: ImportRowError = {
    row: row.row,
    column: mapping.idNo?.column ?? null,
    columnKey: "idNo",
    code,
    message: IMPORT_ROW_MESSAGES[code],
  };
  if (row.idLast4 !== null) error.rawValue = maskId(row.idLast4);
  return error;
}

/** 逐行给出工人归属：已匹配 / 待建档 / 行级错误（WORKER_UNRESOLVED / WORKER_AMBIGUOUS）。 */
export function planWorkerAssignment<T extends WorkerResolvableRow>(
  validRows: readonly T[],
  workers: readonly WorkerRef[],
  mapping: IdNoColumnMapping,
): WorkerPlan<T> {
  const rows: Array<PlannedRowOf<T>> = [];
  const errors: ImportRowError[] = [];
  for (const row of validRows) {
    const plan = planOne(row, workers);
    if (plan.ok) rows.push({ row, workerId: plan.workerId, piiIndex: plan.piiIndex });
    else errors.push(workerError(row, mapping, plan.code));
  }
  return { rows, errors };
}
