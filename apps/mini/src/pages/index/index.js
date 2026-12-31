// apps/mini/src/pages/index/index.js —— 首页占位（W11 补业务页）
const { request } = require("../../platform/request.js");
const { clearSession, hasSession } = require("../../platform/session.js");

Page({
  data: { message: "" },

  onShow() {
    if (!hasSession()) wx.reLaunch({ url: "/pages/login/index" });
  },

  async onLogout() {
    try {
      await request("/v1/auth/logout", { method: "POST" });
    } catch {
      // 网络失败也清本地会话，避免停在半登录态
    }
    clearSession();
    wx.reLaunch({ url: "/pages/login/index" });
  },
});
