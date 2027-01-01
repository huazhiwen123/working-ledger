// apps/mini/src/pages/diffs/index.js —— 差异清单（复用 W4 GET /v1/recon/diffs，supplier 会话取绑定供应商）
// 仅 OPEN 差异可勾选批量确认（POST /v1/recon/diffs/respond-batch，≤100 条原子）；行点击进入详情逐条响应。
const { listDiffs, respondBatch } = require("../../platform/api.js");
const { clearSession, hasSession } = require("../../platform/session.js");
const { isAuthError, messageOf } = require("../../utils/errors.js");
const { currentPeriod, toDiffViewItem } = require("../../utils/format.js");

const STATUS_TABS = [
  { value: "", label: "全部" },
  { value: "OPEN", label: "待响应" },
  { value: "ACCEPTED", label: "已确认" },
  { value: "DISPUTED", label: "有争议" },
];
const PAGE_SIZE = 20;

function selectedFlag(map, item) {
  return item.isOpen && map[item.diffId] === true;
}

Page({
  data: {
    ready: false,
    loading: false,
    loadingMore: false,
    batchLoading: false,
    period: "",
    statusTabs: STATUS_TABS,
    statusIndex: 0,
    items: [],
    total: 0,
    page: 1,
    hasMore: false,
    errorText: "",
    selectedCount: 0,
    openCount: 0,
    allOpenSelected: false,
  },

  onLoad(options) {
    this.selectedMap = {};
    const fromQuery = options && typeof options.period === "string" ? options.period : "";
    const period = /^\d{4}-(0[1-9]|1[0-2])$/.test(fromQuery) ? fromQuery : currentPeriod();
    this.setData({ period });
  },

  onShow() {
    if (!hasSession()) {
      wx.reLaunch({ url: "/pages/login/index" });
      return;
    }
    return this.loadPage(true);
  },

  onPeriodChange(e) {
    const value = String((e && e.detail && e.detail.value) || "");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value) || value === this.data.period) return;
    this.setData({ period: value });
    this.loadPage(true);
  },

  onStatusTap(e) {
    const index = Number(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.index);
    if (!Number.isInteger(index) || index < 0 || index >= STATUS_TABS.length) return;
    if (index === this.data.statusIndex) return;
    this.setData({ statusIndex: index });
    this.loadPage(true);
  },

  async loadPage(reset) {
    if (this.data.loading || this.data.loadingMore) return;
    const page = reset ? 1 : this.data.page + 1;
    const tab = STATUS_TABS[this.data.statusIndex] || STATUS_TABS[0];
    if (reset) this.selectedMap = {};
    this.setData(reset ? { loading: true, errorText: "" } : { loadingMore: true, errorText: "" });
    try {
      const params = { period: this.data.period, page, pageSize: PAGE_SIZE };
      if (tab.value.length > 0) params.status = tab.value;
      const res = await listDiffs(params);
      this.applyList(res, page, reset);
    } catch {
      this.setData({ errorText: "网络异常，请稍后重试" });
    } finally {
      this.setData({ loading: false, loadingMore: false, ready: true });
    }
  },

  applyList(res, page, reset) {
    if (isAuthError(res)) {
      clearSession();
      wx.reLaunch({ url: "/pages/login/index" });
      return;
    }
    const keep = this.refreshFlags(reset ? [] : this.data.items);
    if (!res || res.ok !== true || !res.data) {
      const notFound = !!res && res.code === "RESOURCE_NOT_FOUND";
      this.setData({
        items: keep,
        total: reset ? 0 : this.data.total,
        hasMore: false,
        errorText: notFound ? "该账期暂无差异结果（尚未比对或账期无数据）" : messageOf(res),
      });
      this.refreshSelectionState(keep);
      return;
    }
    const raw = Array.isArray(res.data.items) ? res.data.items : [];
    const items = keep.concat(raw.map((row) => toDiffViewItem(row)));
    const total = typeof res.data.total === "number" ? res.data.total : items.length;
    const withFlags = this.refreshFlags(items);
    this.setData({
      items: withFlags,
      total,
      page,
      hasMore: withFlags.length < total,
      errorText: withFlags.length === 0 ? "暂无差异记录" : "",
    });
    this.refreshSelectionState(withFlags);
  },

  refreshFlags(list) {
    const map = this.selectedMap || {};
    return list.map((item) => Object.assign({}, item, { selected: selectedFlag(map, item) }));
  },

  refreshSelectionState(list) {
    const items = list || this.data.items;
    const openItems = items.filter((item) => item.isOpen);
    const selectedCount = items.filter((item) => item.selected).length;
    this.setData({
      items,
      openCount: openItems.length,
      selectedCount,
      allOpenSelected: openItems.length > 0 && selectedCount === openItems.length,
    });
  },

  onToggleSelect(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const id = typeof dataset.id === "string" ? dataset.id : "";
    const isOpen = dataset.open === true || dataset.open === "true";
    if (id.length === 0 || !isOpen) return;
    if (this.selectedMap[id] === true) delete this.selectedMap[id];
    else this.selectedMap[id] = true;
    this.setData({ items: this.refreshFlags(this.data.items) });
    this.refreshSelectionState();
  },

  onSelectAllOpen() {
    const openItems = this.data.items.filter((item) => item.isOpen);
    if (openItems.length === 0) return;
    if (this.data.allOpenSelected) {
      this.selectedMap = {};
    } else {
      openItems.forEach((item) => {
        this.selectedMap[item.diffId] = true;
      });
    }
    this.setData({ items: this.refreshFlags(this.data.items) });
    this.refreshSelectionState();
  },

  onBatchAccept() {
    if (this.data.batchLoading || this.data.selectedCount === 0) return;
    const count = this.data.selectedCount;
    wx.showModal({
      title: "批量确认",
      content: `确认接受选中的 ${count} 条差异？确认后不可撤销`,
      success: (r) => {
        if (r && r.confirm) this.doBatchAccept();
      },
    });
  },

  async doBatchAccept() {
    const diffIds = Object.keys(this.selectedMap || {}).filter((id) => this.selectedMap[id] === true);
    if (diffIds.length === 0) return;
    this.setData({ batchLoading: true, errorText: "" });
    try {
      const res = await respondBatch({ diffIds, action: "ACCEPT" });
      if (res && res.ok === true && res.data) {
        wx.showToast({ title: `已确认 ${res.data.accepted} 条`, icon: "success" });
        this.selectedMap = {};
        this.setData({ batchLoading: false });
        await this.loadPage(true);
        return;
      }
      if (isAuthError(res)) {
        clearSession();
        wx.reLaunch({ url: "/pages/login/index" });
        return;
      }
      this.selectedMap = {};
      this.setData({ batchLoading: false, errorText: messageOf(res) });
      await this.loadPage(true);
    } catch {
      this.setData({ errorText: "网络异常，请稍后重试" });
    } finally {
      this.setData({ batchLoading: false });
    }
  },

  onOpenDetail(e) {
    const index = Number(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.index);
    const item = Number.isInteger(index) ? this.data.items[index] : null;
    if (!item) return;
    wx.navigateTo({ url: `/pages/diffs/detail?item=${encodeURIComponent(JSON.stringify(item))}` });
  },

  onLoadMore() {
    if (!this.data.hasMore || this.data.loading || this.data.loadingMore) return;
    this.loadPage(false);
  },

  onReachBottom() {
    this.onLoadMore();
  },
});
