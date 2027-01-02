// apps/mini/src/platform/api.js —— W5 供应商自助接口封装 + W6 争议查询/证据（页面不直接拼 URL）
// 路径与入参口径对齐 packages/sdk/src/types.ts（由 npm run sdk:gen 生成，Zod DTO 为唯一事实源）。
const { request } = require("./request.js");
const { API_BASE } = require("./config.js");
const { getToken, getCsrfToken } = require("./session.js");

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

function listDisputes(params) {
  return request(`/v1/disputes${queryString(params || {})}`);
}

function getDisputeDetail(disputeId) {
  return request(`/v1/disputes/${encodeURIComponent(disputeId)}`);
}

function getDisputeEvidenceUrl(disputeId, evidenceId) {
  return request(
    `/v1/disputes/${encodeURIComponent(disputeId)}/evidence/${encodeURIComponent(evidenceId)}/url`,
  );
}

/** 供应商上传证据：wx.uploadFile（multipart 字段 file + 可选 remark），resolve 与 request 同形信封。 */
function uploadEvidence(disputeId, filePath, remark) {
  const header = {};
  const token = getToken();
  if (token.length > 0) header.Authorization = `Bearer ${token}`;
  const csrf = getCsrfToken();
  if (csrf.length > 0) header["x-csrf-token"] = csrf;
  const formData = typeof remark === "string" && remark.length > 0 ? { remark } : {};
  return new Promise((resolve, reject) => {
    wx.uploadFile({
      url: `${API_BASE}/v1/disputes/${encodeURIComponent(disputeId)}/evidence`,
      filePath,
      name: "file",
      formData,
      header,
      success: (res) => {
        if (typeof res.data !== "string") {
          resolve(res.data);
          return;
        }
        try {
          resolve(JSON.parse(res.data));
        } catch {
          reject(new Error("UPLOAD_BAD_RESPONSE"));
        }
      },
      fail: (err) => {
        reject(new Error((err && err.errMsg) || "UPLOAD_FAILED"));
      },
    });
  });
}

module.exports = {
  loginByWechat,
  getMe,
  logout,
  createEntry,
  listDiffs,
  respondDiff,
  respondBatch,
  listDisputes,
  getDisputeDetail,
  getDisputeEvidenceUrl,
  uploadEvidence,
};
