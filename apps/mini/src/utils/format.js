// apps/mini/src/utils/format.js —— 展示层纯函数（金额/工时/状态/日期；页面内不做金额浮点运算）
const STATUS_LABELS = {
  OPEN: "待响应",
  ACCEPTED: "已确认",
  DISPUTED: "有争议",
  RESOLVED: "已解决",
};

/** W6 争议单状态标签（与后端 DisputeStatus 枚举一致）。 */
const DISPUTE_STATUS_LABELS = {
  OPEN: "待举证",
  EVIDENCE: "举证中",
  ESCALATED: "已超期升级",
  CLOSED: "已关闭",
};

const EVIDENCE_TYPE_LABELS = {
  "image/jpeg": "JPG 图片",
  "image/png": "PNG 图片",
  "image/webp": "WebP 图片",
  "application/pdf": "PDF 文档",
};

function pad2(n) {
  return String(n).padStart(2, "0");
}

function formatDate(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function todayText() {
  return formatDate(new Date());
}

function currentPeriod() {
  return todayText().slice(0, 7);
}

/** 整数分 → "¥1,234.56"（全程整数运算，不经浮点，不用 toFixed）。 */
function formatCents(cents) {
  if (typeof cents !== "number" || !Number.isFinite(cents)) return "—";
  const negative = cents < 0;
  const abs = Math.abs(Math.trunc(cents));
  const yuan = Math.floor(abs / 100);
  const frac = pad2(abs % 100);
  const digits = String(yuan);
  let grouped = "";
  for (let i = 0; i < digits.length; i += 1) {
    grouped += digits[i];
    const left = digits.length - 1 - i;
    if (left > 0 && left % 3 === 0) grouped += ",";
  }
  return `${negative ? "-" : ""}¥${grouped}.${frac}`;
}

/** 半时步长（1 步 = 0.5 小时）→ "8" / "8.5" / "—"。 */
function formatHalfSteps(steps) {
  if (typeof steps !== "number" || !Number.isFinite(steps)) return "—";
  const whole = Math.floor(steps / 2);
  return steps % 2 === 1 ? `${whole}.5` : String(whole);
}

function statusLabel(status) {
  return STATUS_LABELS[status] || "未知状态";
}

/** ISO 时间 → 本地 "YYYY-MM-DD HH:mm"（无效返回空串）。 */
function formatDateTime(iso) {
  if (typeof iso !== "string" || iso.length === 0) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${formatDate(date)} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** 元字符串 → 整数分（0—1,000,000 分，最多两位小数）；不经过浮点。 */
function parseRateToCents(text) {
  const raw = typeof text === "string" ? text.trim() : "";
  const matched = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(raw);
  if (!matched) return { ok: false, cents: 0 };
  const yuan = Number(matched[1]);
  const frac = (matched[2] || "").padEnd(2, "0");
  const cents = yuan * 100 + Number(frac);
  if (!Number.isInteger(cents) || cents < 0 || cents > 1000000) return { ok: false, cents: 0 };
  return { ok: true, cents };
}

/** 接口差异行 → 页面视图模型（WXML 不能调用函数，展示文案预先算好）。 */
function toDiffViewItem(row) {
  const r = row && typeof row === "object" ? row : {};
  return {
    diffId: typeof r.diffId === "string" ? r.diffId : "",
    ruleCode: typeof r.ruleCode === "string" ? r.ruleCode : "",
    ruleName: typeof r.ruleName === "string" ? r.ruleName : "",
    period: typeof r.period === "string" ? r.period : "",
    workerMasked: typeof r.workerMasked === "string" ? r.workerMasked : "",
    idLast4: typeof r.idLast4 === "string" ? r.idLast4 : "",
    workDate: typeof r.workDate === "string" ? r.workDate : "",
    declaredHoursText: formatHalfSteps(r.declaredHalfSteps),
    attendanceHoursText: formatHalfSteps(r.attendanceHalfSteps),
    declaredAmountText: formatCents(r.declaredAmountCents),
    deltaText: formatCents(r.amountDeltaCents),
    status: typeof r.status === "string" ? r.status : "OPEN",
    statusLabel: statusLabel(r.status),
    isOpen: r.status === "OPEN",
    respondedAtText: formatDateTime(r.respondedAt),
    respondRemark: typeof r.respondRemark === "string" ? r.respondRemark : "",
    historyResponded: r.historyResponded === true,
    selected: false,
  };
}

function disputeStatusLabel(status) {
  return DISPUTE_STATUS_LABELS[status] || "未知状态";
}

function evidenceTypeLabel(contentType) {
  return EVIDENCE_TYPE_LABELS[contentType] || "证据文件";
}

/** 字节数 → 可读大小（整数运算，KB/MB 保留至多一位小数）。 */
function formatBytes(bytes) {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${Math.trunc(bytes)} B`;
  const kb = Math.round(bytes / 1024);
  if (kb < 1024) return `${kb} KB`;
  const tenths = Math.round((bytes * 10) / (1024 * 1024));
  return `${Math.floor(tenths / 10)}.${tenths % 10} MB`;
}

/** 接口争议主体 → 页面视图模型（争议状态卡；不含 evidenceRefs/存储 key）。 */
function toDisputeView(dispute, fallbackEvidenceCount) {
  const d = dispute && typeof dispute === "object" ? dispute : {};
  const status = typeof d.status === "string" ? d.status : "OPEN";
  const fallback = typeof fallbackEvidenceCount === "number" ? fallbackEvidenceCount : 0;
  const count = typeof d.evidenceCount === "number" ? d.evidenceCount : fallback;
  const closed = status === "CLOSED";
  return {
    disputeId: typeof d.disputeId === "string" ? d.disputeId : "",
    diffId: typeof d.diffId === "string" ? d.diffId : "",
    status,
    statusLabel: disputeStatusLabel(status),
    reason: typeof d.reason === "string" ? d.reason : "",
    escalateAtText: formatDateTime(d.escalateAt),
    escalatedAtText: formatDateTime(d.escalatedAt),
    closedAtText: formatDateTime(d.closedAt),
    closeRemark: typeof d.closeRemark === "string" ? d.closeRemark : "",
    evidenceCount: count,
    createdAtText: formatDateTime(d.createdAt),
    showSla: !closed && (status === "OPEN" || status === "EVIDENCE"),
    isClosed: closed,
    canAppendEvidence: status === "OPEN" || status === "EVIDENCE",
  };
}

/** 证据元数据 → 列表视图（只出类型/大小/时间，无 objectKey/sha256）。 */
function toEvidenceViewItem(evidence) {
  const e = evidence && typeof evidence === "object" ? evidence : {};
  const contentType = typeof e.contentType === "string" ? e.contentType : "";
  return {
    evidenceId: typeof e.evidenceId === "string" ? e.evidenceId : "",
    contentType,
    typeLabel: evidenceTypeLabel(contentType),
    sizeText: formatBytes(e.sizeBytes),
    createdAtText: formatDateTime(e.createdAt),
  };
}

module.exports = {
  STATUS_LABELS,
  DISPUTE_STATUS_LABELS,
  formatDate,
  todayText,
  currentPeriod,
  formatCents,
  formatHalfSteps,
  statusLabel,
  disputeStatusLabel,
  formatDateTime,
  formatBytes,
  parseRateToCents,
  toDiffViewItem,
  toDisputeView,
  toEvidenceViewItem,
};
