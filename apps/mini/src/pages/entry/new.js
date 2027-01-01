// apps/mini/src/pages/entry/new.js —— 逐日申报（W5 D5-A 小程序表单，POST /v1/timesheet/entries）
// 金额换算走整数分（utils/format.parseRateToCents）；重复提交返回 200 DUPLICATE_ENTRY 按业务提示处理。
const { createEntry } = require("../../platform/api.js");
const { clearSession } = require("../../platform/session.js");
const { isAuthError, messageOf } = require("../../utils/errors.js");
const { formatCents, parseRateToCents, todayText } = require("../../utils/format.js");

const MAX_HOURS_STEPS = 48;
const DEFAULT_HOURS_INDEX = 15; // 第 16 档 = 8 小时
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ID_LAST4_PATTERN = /^\d{4}$/;

function buildHoursOptions() {
  const options = [];
  for (let steps = 1; steps <= MAX_HOURS_STEPS; steps += 1) {
    options.push(steps % 2 === 1 ? `${Math.floor(steps / 2)}.5` : String(steps / 2));
  }
  return options;
}

Page({
  data: {
    name: "",
    idLast4: "",
    workDate: "",
    hoursOptions: [],
    hoursIndex: DEFAULT_HOURS_INDEX,
    hoursText: "",
    rateYuan: "",
    submitting: false,
    message: "",
    successText: "",
    duplicateText: "",
  },

  onLoad() {
    const hoursOptions = buildHoursOptions();
    this.setData({
      workDate: todayText(),
      hoursOptions,
      hoursIndex: DEFAULT_HOURS_INDEX,
      hoursText: hoursOptions[DEFAULT_HOURS_INDEX],
    });
  },

  onNameInput(e) {
    this.setData({ name: String((e && e.detail && e.detail.value) || "") });
  },

  onIdLast4Input(e) {
    this.setData({ idLast4: String((e && e.detail && e.detail.value) || "") });
  },

  onRateInput(e) {
    this.setData({ rateYuan: String((e && e.detail && e.detail.value) || "") });
  },

  onDateChange(e) {
    const value = String((e && e.detail && e.detail.value) || "");
    if (!DATE_PATTERN.test(value)) return;
    this.setData({ workDate: value });
  },

  onHoursChange(e) {
    const index = Number(e && e.detail && e.detail.value);
    if (!Number.isInteger(index) || index < 0 || index >= this.data.hoursOptions.length) return;
    this.setData({ hoursIndex: index, hoursText: this.data.hoursOptions[index] });
  },

  /** 客户端预校验（服务端 DTO 仍为最终口径）；失败返回 error 文案。 */
  buildPayload() {
    const name = String(this.data.name || "").trim();
    const idLast4 = String(this.data.idLast4 || "").trim();
    if (name.length === 0) return { error: "请填写工人姓名" };
    if (name.length > 30) return { error: "姓名不能超过 30 个字" };
    if (idLast4.length > 0 && !ID_LAST4_PATTERN.test(idLast4)) return { error: "身份证后四位须为 4 位数字" };
    if (!DATE_PATTERN.test(this.data.workDate)) return { error: "请选择工作日期" };
    const rate = parseRateToCents(this.data.rateYuan);
    if (!rate.ok) return { error: "单价格式有误（0—10000 元，最多两位小数）" };
    const worker = { name };
    if (idLast4.length > 0) worker.idLast4 = idLast4;
    return {
      payload: {
        workDate: this.data.workDate,
        worker,
        hoursHalfStep: this.data.hoursIndex + 1,
        rateCents: rate.cents,
      },
    };
  },

  async onSubmit() {
    if (this.data.submitting) return;
    const built = this.buildPayload();
    if (built.error) {
      this.setData({ message: built.error, successText: "", duplicateText: "" });
      return;
    }
    this.setData({ submitting: true, message: "", successText: "", duplicateText: "" });
    try {
      const res = await createEntry(built.payload);
      this.handleResult(res);
    } catch {
      this.setData({ message: "网络异常，请稍后重试" });
    } finally {
      this.setData({ submitting: false });
    }
  },

  handleResult(res) {
    if (res && res.ok === true && res.data) {
      this.setData({
        message: "",
        duplicateText: "",
        successText: `已申报 ${res.data.workDate}，金额 ${formatCents(res.data.amountCents)}`,
      });
      wx.showToast({ title: "申报成功", icon: "success" });
      return;
    }
    if (isAuthError(res)) {
      clearSession();
      wx.reLaunch({ url: "/pages/login/index" });
      return;
    }
    if (res && res.ok === false && res.code === "DUPLICATE_ENTRY") {
      const detail = res.detail && typeof res.detail === "object" ? res.detail : {};
      const amount = typeof detail.amountCents === "number" ? formatCents(detail.amountCents) : "—";
      this.setData({
        successText: "",
        duplicateText: `该工人 ${this.data.workDate} 已申报（金额 ${amount}），本次未重复写入`,
      });
      return;
    }
    this.setData({ successText: "", duplicateText: "", message: messageOf(res) });
  },

  onContinue() {
    this.setData({ name: "", idLast4: "", rateYuan: "", successText: "", duplicateText: "", message: "" });
  },

  onBack() {
    wx.reLaunch({ url: "/pages/workbench/index" });
  },
});
