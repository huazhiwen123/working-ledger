// apps/mini/src/utils/errors.js —— 服务端错误信封 → 页面可读文案
// 只认受控 code 与 detail（业务原因 reason、受控 message）；不透传原始报文与堆栈。
const AUTH_CODES = ["AUTH_REQUIRED", "AUTH_EXPIRED", "AUTH_REVOKED"];
const FALLBACK_MESSAGE = "操作失败，请稍后重试";
const CHINESE_START = /^[\u4e00-\u9fa5]/;

const CODE_MESSAGES = {
  AUTH_REQUIRED: "登录已失效，请重新登录",
  AUTH_EXPIRED: "登录已过期，请重新登录",
  AUTH_REVOKED: "登录已失效，请重新登录",
  PERM_DENIED: "当前账号无权执行该操作",
  RESOURCE_NOT_FOUND: "记录不存在或已失效",
  STATE_TRANSITION_ILLEGAL: "该记录状态已变更，请刷新后重试",
  PII_IN_PAYLOAD: "提交内容含不允许的敏感信息，请只填写必要字段",
  RATE_LIMITED: "操作过于频繁，请稍后再试",
  VALIDATION_FAILED: "提交内容有误，请检查后重试",
};

/** 服务端 detail.reason → 用户可执行的提示（优先于通用 code 文案）。 */
const REASON_MESSAGES = {
  SUPPLIER_NOT_BOUND: "账号尚未绑定供应商，请联系工厂管理员",
  SUPPLIER_REQUIRED: "缺少供应商上下文，请使用供应商账号登录",
  REMARK_REQUIRED: "发起争议须填写理由",
  DATE_INVALID: "工作日期无效，请重新选择",
  WORKER_UNRESOLVED: "未匹配到该工人，请填写身份证后四位后再提交",
  WORKER_AMBIGUOUS: "存在同名工人，请填写身份证后四位后再提交",
  DIFF_NOT_OPEN: "该差异已处理或已失效，请刷新后重试",
  DUPLICATE_DIFF_IDS: "所选差异重复，请刷新后重试",
  EVIDENCE_FILE_REQUIRED: "请选择要上传的证据文件",
  EVIDENCE_TOO_LARGE: "证据文件不能超过 5MB",
  EVIDENCE_TYPE_INVALID: "仅支持 JPG/PNG/WebP/PDF 证据文件",
  EVIDENCE_LIMIT_EXCEEDED: "单个争议最多上传 10 份证据",
  REMARK_TOO_LONG: "备注或说明字数超出上限",
  CLOSE_REMARK_REQUIRED: "关闭争议须填写结案说明",
  DISPUTE_TRANSITION_ILLEGAL: "该争议状态已变更，请刷新后重试",
};

function isAuthError(res) {
  return !!res && res.ok === false && AUTH_CODES.indexOf(res.code) >= 0;
}

function messageOf(res) {
  if (!res || typeof res !== "object") return FALLBACK_MESSAGE;
  const detail = res.detail && typeof res.detail === "object" ? res.detail : {};
  const reason = typeof detail.reason === "string" ? detail.reason : "";
  if (reason.length > 0 && REASON_MESSAGES[reason]) return REASON_MESSAGES[reason];
  const serverMessage = typeof detail.message === "string" ? detail.message.trim() : "";
  if (CHINESE_START.test(serverMessage)) return serverMessage;
  if (typeof res.code === "string" && CODE_MESSAGES[res.code]) return CODE_MESSAGES[res.code];
  return FALLBACK_MESSAGE;
}

module.exports = { isAuthError, messageOf };
