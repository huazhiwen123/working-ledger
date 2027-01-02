// apps/mini/src/pages/diffs/detail.js —— 差异详情 + 响应（POST /v1/recon/diffs/:diffId/respond）
// 只允许 OPEN 差异响应：ACCEPT（确认）/ DISPUTE（发起争议，必填备注 ≤500 字）；响应后不可撤销。
// W6 最小补充：差异为 DISPUTED/RESOLVED 时按 diffId 查争议单，展示争议状态卡 + 证据列表，
// 供应商可查看证据（签名 URL → wx.downloadFile）与单文件上传证据（wx.chooseMessageFile → wx.uploadFile）。
const {
  getDisputeDetail,
  getDisputeEvidenceUrl,
  getMe,
  listDisputes,
  respondDiff,
  uploadEvidence,
} = require("../../platform/api.js");
const { clearSession, hasSession } = require("../../platform/session.js");
const { isAuthError, messageOf } = require("../../utils/errors.js");
const {
  formatBytes,
  formatDateTime,
  statusLabel,
  toDisputeView,
  toEvidenceViewItem,
} = require("../../utils/format.js");

const MAX_REMARK = 500;
const MAX_EVIDENCE_REMARK = 200;
const MAX_EVIDENCE_BYTES = 5 * 1024 * 1024;
const ALLOWED_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "pdf"];
const SUPPLIER_PERM = "recon.respond";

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

function fileExtension(name) {
  const raw = typeof name === "string" ? name : "";
  const idx = raw.lastIndexOf(".");
  return idx >= 0 ? raw.slice(idx + 1).toLowerCase() : "";
}

function chosenFileFrom(res) {
  const files = res && Array.isArray(res.tempFiles) ? res.tempFiles : [];
  const first = files[0];
  if (!first || typeof first.path !== "string" || first.path.length === 0) return null;
  return {
    path: first.path,
    name: typeof first.name === "string" && first.name.length > 0 ? first.name : first.path,
    size: typeof first.size === "number" ? first.size : 0,
  };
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
    dispute: null,
    evidenceList: [],
    canUploadEvidence: false,
    disputeError: "",
    pendingEvidence: null,
    evidenceRemark: "",
    evidenceRemarkLength: 0,
    uploading: false,
    viewingId: "",
    evidenceMessage: "",
  },

  onLoad(options) {
    const item = parseItem(options);
    if (item === null) {
      this.setData({ item: null, message: "差异信息缺失，请返回清单重新进入" });
      return;
    }
    this.setData({
      item,
      message: "",
      stale: false,
      resultText: "",
      dispute: null,
      evidenceList: [],
      canUploadEvidence: false,
      disputeError: "",
      pendingEvidence: null,
      evidenceRemark: "",
      evidenceRemarkLength: 0,
      evidenceMessage: "",
    });
  },

  onShow() {
    if (!hasSession()) {
      wx.reLaunch({ url: "/pages/login/index" });
      return undefined;
    }
    const item = this.data.item;
    if (item && (item.status === "DISPUTED" || item.status === "RESOLVED")) {
      return this.refreshDispute();
    }
    return undefined;
  },

  redirectIfAuthError(res) {
    if (!isAuthError(res)) return false;
    clearSession();
    wx.reLaunch({ url: "/pages/login/index" });
    return true;
  },

  /** 按 diffId 查争议单：perms 判定上传入口 + 详情（争议状态卡 + 证据元数据）；失败不阻断主页面。 */
  async refreshDispute() {
    const item = this.data.item;
    if (!item) return undefined;
    try {
      const me = await getMe();
      if (this.redirectIfAuthError(me)) return undefined;
      const perms = me && me.ok === true && me.data && Array.isArray(me.data.perms) ? me.data.perms : [];
      const isSupplier = perms.indexOf(SUPPLIER_PERM) >= 0;
      const list = await listDisputes({ diffId: item.diffId, page: 1, pageSize: 1 });
      if (this.redirectIfAuthError(list)) return undefined;
      const rows = list && list.ok === true && list.data && Array.isArray(list.data.items) ? list.data.items : [];
      const row = rows[0];
      if (!row || typeof row.disputeId !== "string") {
        this.setData({ dispute: null, evidenceList: [], canUploadEvidence: false, disputeError: "" });
        return undefined;
      }
      const detail = await getDisputeDetail(row.disputeId);
      if (this.redirectIfAuthError(detail)) return undefined;
      if (!detail || detail.ok !== true || !detail.data) {
        const fallback = toDisputeView(row);
        this.setData({
          dispute: fallback,
          evidenceList: [],
          canUploadEvidence: isSupplier && fallback.canAppendEvidence,
          disputeError: messageOf(detail),
        });
        return undefined;
      }
      const rawEvidence = Array.isArray(detail.data.evidence) ? detail.data.evidence : [];
      const view = toDisputeView(detail.data.dispute, rawEvidence.length);
      this.setData({
        dispute: view,
        evidenceList: rawEvidence.map(toEvidenceViewItem),
        canUploadEvidence: isSupplier && view.canAppendEvidence,
        disputeError: "",
      });
      return undefined;
    } catch {
      this.setData({ disputeError: "争议信息加载失败，请稍后重试" });
      return undefined;
    }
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
    if (status === "DISPUTED") {
      void this.refreshDispute();
    }
  },

  onChooseEvidence() {
    if (this.data.uploading) return;
    wx.chooseMessageFile({
      count: 1,
      type: "file",
      extension: ALLOWED_EXTENSIONS,
      success: (res) => {
        this.handleChosenFile(res);
      },
      fail: () => {},
    });
  },

  handleChosenFile(res) {
    const file = chosenFileFrom(res);
    if (!file) {
      this.setData({ pendingEvidence: null, evidenceMessage: "未选择证据文件" });
      return;
    }
    if (ALLOWED_EXTENSIONS.indexOf(fileExtension(file.name)) < 0) {
      this.setData({ pendingEvidence: null, evidenceMessage: "仅支持 jpg/png/webp/pdf 格式的证据文件" });
      return;
    }
    if (file.size <= 0) {
      this.setData({ pendingEvidence: null, evidenceMessage: "文件内容为空，请重新选择" });
      return;
    }
    if (file.size > MAX_EVIDENCE_BYTES) {
      this.setData({ pendingEvidence: null, evidenceMessage: "证据文件不能超过 5MB" });
      return;
    }
    this.setData({
      pendingEvidence: { path: file.path, name: file.name, sizeText: formatBytes(file.size) },
      evidenceMessage: "",
    });
  },

  onEvidenceRemarkInput(e) {
    const value = String((e && e.detail && e.detail.value) || "");
    this.setData({ evidenceRemark: value, evidenceRemarkLength: value.length });
  },

  async onUploadEvidence() {
    const dispute = this.data.dispute;
    const pending = this.data.pendingEvidence;
    if (this.data.uploading || !dispute || !pending) return;
    const remark = String(this.data.evidenceRemark || "").trim();
    if (remark.length > MAX_EVIDENCE_REMARK) {
      this.setData({ evidenceMessage: `备注不能超过 ${MAX_EVIDENCE_REMARK} 字` });
      return;
    }
    this.setData({ uploading: true, evidenceMessage: "" });
    try {
      const res = await uploadEvidence(dispute.disputeId, pending.path, remark);
      if (this.redirectIfAuthError(res)) return;
      if (!res || res.ok !== true) {
        this.setData({ evidenceMessage: messageOf(res) });
        return;
      }
      this.setData({
        pendingEvidence: null,
        evidenceRemark: "",
        evidenceRemarkLength: 0,
        evidenceMessage: "",
      });
      wx.showToast({ title: "证据已上传", icon: "success" });
      await this.refreshDispute();
    } catch {
      this.setData({ evidenceMessage: "上传失败，请检查网络后重试" });
    } finally {
      this.setData({ uploading: false });
    }
  },

  async onViewEvidence(e) {
    const dispute = this.data.dispute;
    const evidenceId = String(
      (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || "",
    );
    if (!dispute || evidenceId.length === 0 || this.data.viewingId === evidenceId) return;
    this.setData({ viewingId: evidenceId, evidenceMessage: "" });
    try {
      const res = await getDisputeEvidenceUrl(dispute.disputeId, evidenceId);
      if (this.redirectIfAuthError(res)) return;
      if (!res || res.ok !== true || !res.data || typeof res.data.url !== "string") {
        this.setData({ evidenceMessage: messageOf(res) });
        return;
      }
      this.downloadAndOpen(res.data.url, evidenceId);
    } catch {
      this.setData({ evidenceMessage: "获取证据失败，请稍后重试" });
    } finally {
      this.setData({ viewingId: "" });
    }
  },

  downloadAndOpen(url, evidenceId) {
    const evidence = this.data.evidenceList.find((ev) => ev.evidenceId === evidenceId) || null;
    const contentType = evidence ? evidence.contentType : "";
    wx.downloadFile({
      url,
      success: (res) => {
        if (res.statusCode !== 200) {
          this.setData({ evidenceMessage: "证据文件暂时无法下载，请稍后重试" });
          return;
        }
        if (contentType === "application/pdf") {
          wx.openDocument({
            filePath: res.tempFilePath,
            fileType: "pdf",
            fail: () => {
              this.setData({ evidenceMessage: "PDF 打开失败，请稍后重试" });
            },
          });
          return;
        }
        wx.previewImage({ urls: [res.tempFilePath] });
      },
      fail: () => {
        this.setData({ evidenceMessage: "证据文件下载失败，请检查网络" });
      },
    });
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
