// apps/mini/src/platform/session.js —— 小程序会话存储（W2 骨架）
// 会话令牌与 CSRF token 存本地存储；原生小程序用 Bearer 令牌认证，写请求同时回填 x-csrf-token。
const SESSION_KEY = "wl_session_token";
const CSRF_KEY = "wl_csrf_token";

function saveSession(session) {
  wx.setStorageSync(SESSION_KEY, session.token);
  wx.setStorageSync(CSRF_KEY, session.csrfToken);
}

function clearSession() {
  wx.removeStorageSync(SESSION_KEY);
  wx.removeStorageSync(CSRF_KEY);
}

function getToken() {
  const v = wx.getStorageSync(SESSION_KEY);
  return typeof v === "string" ? v : "";
}

function hasSession() {
  return getToken().length > 0;
}

function getCsrfToken() {
  const v = wx.getStorageSync(CSRF_KEY);
  return typeof v === "string" ? v : "";
}

module.exports = { saveSession, clearSession, getToken, hasSession, getCsrfToken };
