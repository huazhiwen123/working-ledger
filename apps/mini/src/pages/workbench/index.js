// apps/mini/src/pages/workbench/index.js —— 供应商工作台入口（W5 P10）
const { getMe, logout } = require("../../platform/api.js");
const { clearSession, hasSession } = require("../../platform/session.js");
const { isAuthError } = require("../../utils/errors.js");

/** 供应商会话标记：recon.respond 仅授予 supplier 角色（W5 D3）。 */
const SUPPLIER_PERM = "recon.respond";

Page({
  data: {
    loading: false,
    message: "",
    bound: false,
    supplierName: "",
    isSupplier: false,
  },

  onShow() {
    if (!hasSession()) {
      wx.reLaunch({ url: "/pages/login/index" });
      return;
    }
    return this.loadAccount();
  },

  async loadAccount() {
    this.setData({ loading: true, message: "" });
    try {
      const res = await getMe();
      if (!res || !res.ok || !res.data) {
        if (isAuthError(res)) {
          this.backToLogin();
          return;
        }
        this.setData({ message: "加载账号信息失败，请稍后重试" });
        return;
      }
      this.applyAccount(res.data);
    } catch {
      this.setData({ message: "网络异常，请稍后重试" });
    } finally {
      this.setData({ loading: false });
    }
  },

  /** 按 /v1/auth/me 的 perms 与 supplierBinding 渲染：未绑定供应商时展示空态（§4.1）。 */
  applyAccount(me) {
    const perms = Array.isArray(me.perms) ? me.perms : [];
    const isSupplier = perms.indexOf(SUPPLIER_PERM) >= 0;
    const binding = me.supplierBinding && typeof me.supplierBinding === "object" ? me.supplierBinding : null;
    const bound = !!(binding && typeof binding.supplierId === "string" && binding.supplierId.length > 0);
    this.setData({
      isSupplier,
      bound: isSupplier && bound,
      supplierName: bound && typeof binding.supplierName === "string" ? binding.supplierName : "",
      message: isSupplier ? "" : "当前微信未登记为供应商账号，请联系工厂管理员开通",
    });
  },

  backToLogin() {
    clearSession();
    wx.reLaunch({ url: "/pages/login/index" });
  },

  onGoEntry() {
    if (!this.data.bound) return;
    wx.navigateTo({ url: "/pages/entry/new" });
  },

  onGoDiffs() {
    if (!this.data.bound) return;
    wx.navigateTo({ url: "/pages/diffs/index" });
  },

  async onLogout() {
    try {
      await logout();
    } catch {
      // 网络失败也清本地会话，避免停在半登录态
    }
    clearSession();
    wx.reLaunch({ url: "/pages/login/index" });
  },
});
