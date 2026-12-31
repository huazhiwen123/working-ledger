// apps/api/src/adapters/_shared/http.ts
// 适配器共享出站 HTTP：超时映射 504、拒答映射 502、指数退避最多 3 次。
import { AdapterError, parseJsonRecord } from "./errors.js";

export interface HttpInit {
  readonly url: string;
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly body?: string | Buffer | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface HttpResult {
  readonly status: number;
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
}

export async function requestHttp(init: HttpInit): Promise<HttpResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => { controller.abort(); }, init.timeoutMs ?? 5000);
  try {
    const request: RequestInit = { method: init.method, signal: controller.signal };
    if (init.headers !== undefined) request.headers = { ...init.headers };
    if (init.body !== undefined) request.body = init.body;
    const response = await fetch(init.url, request);
    const body = await response.text();
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    return { status: response.status, body, headers };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new AdapterError("UPSTREAM_TIMEOUT", "UPSTREAM_TIMEOUT");
    }
    throw new AdapterError("UPSTREAM_REJECTED", "UPSTREAM_REJECTED");
  } finally {
    clearTimeout(timer);
  }
}

export function parseHttpJson(result: HttpResult): Record<string, unknown> {
  if (result.status >= 400) {
    throw new AdapterError("UPSTREAM_REJECTED", `UPSTREAM_HTTP_${String(result.status)}`);
  }
  return parseJsonRecord(result.body);
}

export async function retryWithBackoff<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let delay = 300;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await fn();
    } catch (error) {
      const retryable = error instanceof AdapterError && error.retryable;
      if (!retryable || i === attempts - 1) throw error;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delay);
      });
      delay *= 2;
    }
  }
  throw new AdapterError("UPSTREAM_REJECTED", "RETRY_EXHAUSTED");
}
