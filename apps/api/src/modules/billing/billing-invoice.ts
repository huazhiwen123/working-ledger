// apps/api/src/modules/billing/billing-invoice.ts —— 发票信息校验与脱敏（W7 D7，纯函数）
// 最小化字段：抬头 / 税号 / 收票邮箱；不存开户行、账号、地址、电话；
// 税号支持 15 位（旧工商注册号）/ 18 位（GB 32100 统一社会信用代码，校验码必验）/ 20 位（海关等扩展，仅字符集校验）；
// 出参一律脱敏：taxNoMasked = 前 2 位 + "****" + 后 4 位；emailMasked = 首字符 + "***@" + 域名。

/** GB 32100 字符集：0—9 + 去掉 I/O/S/V/Z 的字母（31 个）。 */
const TAX_CHARSET = "0123456789ABCDEFGHJKLMNPQRTUWXY";

/** 权重 Wi = 3^(i-1) mod 31（i = 1..17）：1,3,9,27,19,26,16,17,20,29,25,13,8,24,10,30,28。 */
const TAX_WEIGHTS = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];

const ALLOWED_TAX_LENGTHS = [15, 18, 20];

/** 规范化：去空白、转大写。 */
export function normalizeTaxNo(raw: string): string {
  return raw.replace(/\s+/g, "").toUpperCase();
}

function taxCharValue(c: string): number {
  return TAX_CHARSET.indexOf(c);
}

/** 18 位校验位：C18 = charset[(31 − Σ ci·wi mod 31) mod 31]。 */
function gb32100CheckDigit(body17: string): string {
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += taxCharValue(body17[i] ?? "") * (TAX_WEIGHTS[i] ?? 0);
  return TAX_CHARSET.charAt((31 - (sum % 31)) % 31);
}

/** 税号合法性（已规范化入参）：长度白名单 + 字符集；18 位加验 GB 32100 校验码。 */
export function isValidTaxNo(normalized: string): boolean {
  if (!ALLOWED_TAX_LENGTHS.includes(normalized.length)) return false;
  if (normalized.split("").some((c) => taxCharValue(c) < 0)) return false;
  if (normalized.length === 18) {
    return gb32100CheckDigit(normalized.slice(0, 17)) === normalized[17];
  }
  return true;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 规范化：转小写、去首尾空白。 */
export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

/** 收票邮箱基础格式：长度 ≤120、必须含 @ 与域名、无空白；不含手机号/银行账号等字段（由 assertNoPii 兜底）。 */
export function isValidEmail(normalized: string): boolean {
  return normalized.length > 0 && normalized.length <= 120 && EMAIL_PATTERN.test(normalized);
}

/** 税号脱敏：前 2 位 + "****" + 后 4 位（入参须已通过 isValidTaxNo）。 */
export function maskTaxNo(normalized: string): string {
  return `${normalized.slice(0, 2)}****${normalized.slice(-4)}`;
}

/** 邮箱脱敏：首字符 + "***@" + 域名（入参须已通过 isValidEmail）。 */
export function maskEmail(normalized: string): string {
  const at = normalized.indexOf("@");
  const local = normalized.slice(0, at);
  return `${local.slice(0, 1)}***@${normalized.slice(at + 1)}`;
}
