// apps/mini/src/platform/session.ts —— 小程序会话存储（W2 骨架）
// 会话令牌与 CSRF token 存本地存储；Cookie 由微信容器管理，写请求回填 x-csrf-token。
export interface SessionData {
  token: string;
  expiresInSeconds: number;
  csrfToken: string;
}

const SESSION_KEY = "wl_session_token";
const CSRF_KEY = "wl_csrf_token";

export function saveSession(session: SessionData): void {
  uni.setStorageSync(SESSION_KEY, session.token);
  uni.setStorageSync(CSRF_KEY, session.csrfToken);
}

export function clearSession(): void {
  uni.removeStorageSync(SESSION_KEY);
  uni.removeStorageSync(CSRF_KEY);
}

export function hasSession(): boolean {
  const v: unknown = uni.getStorageSync(SESSION_KEY);
  return typeof v === "string" && v.length > 0;
}

export function getCsrfToken(): string {
  const v: unknown = uni.getStorageSync(CSRF_KEY);
  return typeof v === "string" ? v : "";
}
