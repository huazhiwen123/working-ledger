import { describe, expect, it } from "vitest";
import { AppError } from "@wl/shared";
import { assertNoPii, payloadHash } from "./audit.interceptor.js";

describe("审计载荷守卫", () => {
  it("拒绝含证件号或手机号的请求体，错误码 PII_IN_PAYLOAD", () => {
    expect(() => { assertNoPii({ idNo: "110101199001011234" }); }).toThrowError(AppError);
    expect(() => { assertNoPii({ phone: "13800138000" }); }).toThrowError(AppError);
    expect(() => { assertNoPii({ hoursHalfStep: 8 }); }).not.toThrow();
  });

  it("摘要为 64 位 sha256，不含原文", () => {
    const h = payloadHash({ hoursHalfStep: 8 });
    expect(h).toMatch(/^[a-f0-9]{64}$/);
    expect(h).not.toContain("hoursHalfStep");
  });
});
