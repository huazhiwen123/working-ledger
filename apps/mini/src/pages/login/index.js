// apps/mini/src/pages/login/index.js —— 登录页（W2 骨架，原生微信小程序）
const { request } = require("../../platform/request.js");
const { saveSession } = require("../../platform/session.js");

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
      const res = await request("/v1/auth/wechat", { method: "POST", data: { code } });
      if (!res || !res.ok || !res.data) {
        this.setData({ message: "登录失败，请联系管理员开通账号" });
        return;
      }
      saveSession(res.data);
      wx.reLaunch({ url: "/pages/index/index" });
    } catch {
      this.setData({ message: "网络异常，请稍后重试" });
    } finally {
      this.setData({ loading: false });
    }
  },
});
