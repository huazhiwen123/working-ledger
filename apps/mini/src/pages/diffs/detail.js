// apps/mini/src/pages/diffs/detail.js —— 差异详情 + 响应（POST /v1/recon/diffs/:diffId/respond）
// 只允许 OPEN 差异响应：ACCEPT（确认）/ DISPUTE（发起争议，必填备注 ≤500 字）；响应后不可撤销（撤销/闭环归 W6）。
const { respondDiff } = require("../../platform/api.js");
const { clearSession } = require("../../platform/session.js");
const { isAuthError, messageOf } = require("../../utils/errors.js");
const { formatDateTime, statusLabel } = require("../../utils/format.js");

const MAX_REMARK = 500;

function parseItem(options) {
  const raw = options && typeof options.item === "string" ? options.item : "";
  if (raw.length === 0) return null;
  try {
    const decoded = JSON.parse(decodeURIComponent(raw));
    if (!decoded || typeof decoded.diffId !== "string" || decoded.diffId.length === 0) return null;
    return Object.assign({}, decoded, {
      statusLabel: statusLabel(decoded.status),
      isOpen: decoded.status === "OPEN",
    });
  } catch {
    return null;
  }
}

Page({
  data: {
    item: null,
    remark: "",
    remarkLength: 0,
    submitting: false,
    stale: false,
    message: "",
    resultText: "",
  },

  onLoad(options) {
    const item = parseItem(options);
    if (item === null) {
      this.setData({ item: null, message: "差异信息缺失，请返回清单重新进入" });
      return;
    }
    this.setData({ item, message: "", stale: false, resultText: "" });
  },

  onRemarkInput(e) {
    const remark = String((e && e.detail && e.detail.value) || "");
    this.setData({ remark, remarkLength: remark.length });
  },

  onAccept() {
    return this.submit("ACCEPT");
  },

  onDispute() {
    return this.submit("DISPUTE");
  },

  async submit(action) {
    if (this.data.submitting || this.data.stale) return;
    const item = this.data.item;
    if (!item || !item.isOpen) return;
    const remark = String(this.data.remark || "").trim();
    if (action === "DISPUTE" && remark.length === 0) {
      this.setData({ message: "发起争议须填写理由" });
      return;
    }
    if (remark.length > MAX_REMARK) {
      this.setData({ message: `争议理由不能超过 ${MAX_REMARK} 字` });
      return;
    }
    this.setData({ submitting: true, message: "", resultText: "" });
    try {
      const payload = { action };
      if (remark.length > 0) payload.remark = remark;
      const res = await respondDiff(item.diffId, payload);
      this.handleResult(res);
    } catch {
      this.setData({ message: "网络异常，请稍后重试" });
    } finally {
      this.setData({ submitting: false });
    }
  },

  handleResult(res) {
    if (res && res.ok === true && res.data) {
      this.applyResponded(res.data);
      return;
    }
    if (isAuthError(res)) {
      clearSession();
      wx.reLaunch({ url: "/pages/login/index" });
      return;
    }
    const code = res && res.code;
    if (code === "STATE_TRANSITION_ILLEGAL" || code === "RESOURCE_NOT_FOUND") {
      this.setData({ stale: true, message: messageOf(res) });
      return;
    }
    this.setData({ message: messageOf(res) });
  },

  applyResponded(data) {
    const status = data.status === "DISPUTED" ? "DISPUTED" : "ACCEPTED";
    const item = Object.assign({}, this.data.item, {
      status,
      statusLabel: statusLabel(status),
      isOpen: false,
      selected: false,
      respondedAtText: formatDateTime(data.respondedAt) || this.data.item.respondedAtText,
      respondRemark: typeof data.respondRemark === "string" ? data.respondRemark : this.data.item.respondRemark,
    });
    this.setData({
      item,
      resultText: status === "ACCEPTED" ? "已确认该差异" : "已发起争议，工厂侧将跟进处理",
      message: "",
    });
    wx.showToast({ title: status === "ACCEPTED" ? "已确认" : "已发起争议", icon: "success" });
  },

  onBackList() {
    wx.navigateBack({
      delta: 1,
      fail: () => {
        wx.redirectTo({ url: "/pages/diffs/index" });
      },
    });
  },
});
