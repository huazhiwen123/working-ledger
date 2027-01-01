// apps/mini/src/platform/api.js —— W5 供应商自助接口封装（页面不直接拼 URL）
// 路径与入参口径对齐 packages/sdk/src/types.ts（由 npm run sdk:gen 生成，Zod DTO 为唯一事实源）。
const { request } = require("./request.js");

function queryString(params) {
  const parts = [];
  Object.keys(params).forEach((key) => {
    const value = params[key];
    if (value === undefined || value === null || value === "") return;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  });
  return parts.length > 0 ? `?${parts.join("&")}` : "";
}

function loginByWechat(code) {
  return request("/v1/auth/wechat", { method: "POST", data: { code } });
}

function getMe() {
  return request("/v1/auth/me");
}

function logout() {
  return request("/v1/auth/logout", { method: "POST" });
}

function createEntry(payload) {
  return request("/v1/timesheet/entries", { method: "POST", data: payload });
}

function listDiffs(params) {
  return request(`/v1/recon/diffs${queryString(params || {})}`);
}

function respondDiff(diffId, payload) {
  return request(`/v1/recon/diffs/${encodeURIComponent(diffId)}/respond`, { method: "POST", data: payload });
}

function respondBatch(payload) {
  return request("/v1/recon/diffs/respond-batch", { method: "POST", data: payload });
}

module.exports = { loginByWechat, getMe, logout, createEntry, listDiffs, respondDiff, respondBatch };
