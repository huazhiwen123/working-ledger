// apps/mini/src/pages/login/index.js —— 登录页（W2 骨架 + W5 供应商角色分流）
const { getMe, loginByWechat } = require("../../platform/api.js");
const { clearSession, saveSession } = require("../../platform/session.js");

/** 供应商会话标记：recon.respond 仅授予 supplier 角色（W5 D3）。 */
const SUPPLIER_PERM = "recon.respond";

function homeOf(me) {
  const perms = me && Array.isArray(me.perms) ? me.perms : [];
  return perms.indexOf(SUPPLIER_PERM) >= 0 ? "/pages/workbench/index" : "/pages/index/index";
}

function wxLoginCode() {
  return new Promise((resolve, reject) => {
    wx.login({
      success: (r) => {
        if (r.code) resolve(r.code);
        else reject(new Error("WX_LOGIN_NO_CODE"));
      },
      fail: (e) => {
        reject(new Error(e.errMsg || "WX_LOGIN_FAIL"));
      },
    });
  });
}

Page({
  data: { loading: false, message: "" },

  async onLogin() {
    if (this.data.loading) return;
    this.setData({ loading: true, message: "" });
    try {
      const code = await wxLoginCode();
      const res = await loginByWechat(code);
      if (!res || !res.ok || !res.data) {
        this.setData({ message: "登录失败，请联系管理员开通账号" });
        return;
      }
      saveSession(res.data);
      const me = await getMe();
      if (!me || !me.ok || !me.data) {
        clearSession();
        this.setData({ message: "获取账号信息失败，请稍后重试" });
        return;
      }
      wx.reLaunch({ url: homeOf(me.data) });
    } catch {
      clearSession();
      this.setData({ message: "网络异常，请稍后重试" });
    } finally {
      this.setData({ loading: false });
    }
  },
});
