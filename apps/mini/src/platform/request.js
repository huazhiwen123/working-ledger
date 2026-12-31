// apps/mini/src/platform/request.js —— 小程序请求封装（W2 骨架）
// 统一带 Bearer 令牌与 x-csrf-token；错误只透出 code，不展示原始报文。
const { getToken, getCsrfToken } = require("./session.js");

/** 同域部署经 nginx 反代到 api；本地联调可在构建时替换。 */
const API_BASE = "";

function request(path, options) {
  const opts = options || {};
  const header = { "content-type": "application/json" };
  const token = getToken();
  if (token.length > 0) header.Authorization = `Bearer ${token}`;
  const csrf = getCsrfToken();
  if (csrf.length > 0) header["x-csrf-token"] = csrf;
  return new Promise((resolve, reject) => {
    wx.request({
      url: `${API_BASE}${path}`,
      method: opts.method || "GET",
      data: opts.data,
      header,
      success: (res) => {
        resolve(res.data);
      },
      fail: (err) => {
        reject(new Error(err.errMsg || "REQUEST_FAILED"));
      },
    });
  });
}

module.exports = { API_BASE, request };
