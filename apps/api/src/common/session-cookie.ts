// apps/api/src/common/session-cookie.ts —— W2 Cookie 会话与双提交 CSRF 校验
// Cookie：wl_session（HttpOnly，签名票据） + wl_csrf（前端可读，写请求回填 x-csrf-token）。
import { AppError } from "@wl/shared";

export const SESSION_COOKIE = "wl_session";
export const CSRF_COOKIE = "wl_csrf";
export const CSRF_HEADER = "x-csrf-token";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export interface CookieWriter {
  setHeader(name: string, value: string | string[]): void;
}

export function readCookie(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(cookieHeader);
  return m?.[1] ? decodeURIComponent(m[1]) : undefined;
}

export function buildSessionCookies(
  token: string,
  csrfToken: string,
  ttlSeconds: number,
  secure: boolean,
): string[] {
  const tail = `Path=/; SameSite=Lax; Max-Age=${String(ttlSeconds)}${secure ? "; Secure" : ""}`;
  return [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; ${tail}`,
    `${CSRF_COOKIE}=${encodeURIComponent(csrfToken)}; ${tail}`,
  ];
}

export function clearSessionCookies(secure: boolean): string[] {
  const tail = `Path=/; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
  return [
    `${SESSION_COOKIE}=; HttpOnly; ${tail}`,
    `${CSRF_COOKIE}=; ${tail}`,
  ];
}

/** Cookie 认证（无 Bearer）的写请求必须带与 wl_csrf 一致的 x-csrf-token，否则 403 CSRF_INVALID。 */
export function assertCsrf(
  headers: Readonly<Record<string, string | undefined>>,
  method: string | undefined,
): void {
  if (method === undefined || SAFE_METHODS.has(method.toUpperCase())) return;
  if (headers.authorization?.startsWith("Bearer ")) return; // Bearer 非浏览器自动携带，不受 CSRF 影响
  if (readCookie(headers.cookie, SESSION_COOKIE) === undefined) return; // 无会话 Cookie 由认证链返回 401
  const cookieToken = readCookie(headers.cookie, CSRF_COOKIE);
  const headerToken = headers[CSRF_HEADER];
  if (cookieToken === undefined || headerToken === undefined || cookieToken !== headerToken) {
    throw new AppError("CSRF_INVALID", 403);
  }
}

export function writeSessionCookies(
  res: CookieWriter,
  session: { readonly token: string; readonly csrfToken: string; readonly expiresInSeconds: number },
  secure: boolean,
): void {
  res.setHeader(
    "Set-Cookie",
    buildSessionCookies(session.token, session.csrfToken, session.expiresInSeconds, secure),
  );
}

export function writeClearCookies(res: CookieWriter, secure: boolean): void {
  res.setHeader("Set-Cookie", clearSessionCookies(secure));
}

/** prod 环境 Cookie 必须带 Secure；本地/测试走 http 不加。 */
export function cookieSecure(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === "prod";
}
