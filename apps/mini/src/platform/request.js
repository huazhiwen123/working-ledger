// apps/mini/src/platform/request.js —— 小程序请求封装（W2 骨架，W5 接平台配置）
// 统一带 Bearer 令牌与 x-csrf-token；resolve 服务端信封（{ok:true,data} | {ok:false,code,detail}），
// 页面只展示受控 code / detail（见 utils/errors.js），不展示原始报文；网络失败 reject。
const { API_BASE } = require("./config.js");
const { getToken, getCsrfToken } = require("./session.js");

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
