// apps/mini/src/platform/request.ts —— 小程序请求封装（W2 骨架）
// 统一带 Cookie（withCredentials）与 x-csrf-token；错误只透出 code，不展示原始报文。
import { getCsrfToken } from "./session.js";

/** 同域部署经 nginx 反代到 api；本地联调可在构建时替换。 */
export const API_BASE = "";

export interface RequestOptions {
  method?: "GET" | "POST";
  data?: Record<string, unknown>;
}

export interface ApiEnvelope<T> {
  ok: boolean;
  data?: T;
  code?: string;
}

export function request<T>(path: string, options: RequestOptions = {}): Promise<ApiEnvelope<T>> {
  const header: Record<string, string> = { "content-type": "application/json" };
  const csrf = getCsrfToken();
  if (csrf.length > 0) header["x-csrf-token"] = csrf;
  return new Promise((resolve, reject) => {
    void uni.request({
      url: `${API_BASE}${path}`,
      method: options.method ?? "GET",
      data: options.data,
      header,
      withCredentials: true,
      success: (res) => {
        resolve(res.data as ApiEnvelope<T>);
      },
      fail: (err) => {
        reject(new Error(err.errMsg));
      },
    });
  });
}
