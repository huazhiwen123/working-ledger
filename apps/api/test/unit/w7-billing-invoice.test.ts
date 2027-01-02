// apps/api/test/unit/w7-billing-invoice.test.ts —— 发票信息（W7 D7）：税号校验 / 脱敏 / DTO 严格 / 受控豁免
import { describe, expect, it } from "vitest";
import { InvoiceProfilePutDto } from "../../src/modules/billing/dto/billing.dto.js";
import {
  isValidEmail,
  isValidTaxNo,
  maskEmail,
  maskTaxNo,
  normalizeEmail,
  normalizeTaxNo,
} from "../../src/modules/billing/billing-invoice.js";
import { sanitizePiiScanBody } from "../../src/common/audit.interceptor.js";
import { caught, runAs } from "./w5-respond-fixtures.js";
import { NOW, makeBillingService } from "./w7-billing-fixtures.js";

/** 按标准算法构造的合法 18 位统一社会信用代码（校验位 3）。 */
const USCC_18 = "91350100M000100Y43";
/** 校验位错 1 位的 18 位串。 */
const USCC_18_BAD = "91350100M000100Y42";
/** 合法且形如 18 位证件号的纯数字税号（校验位 K），PII 正则会命中，验证受控豁免。 */
const TAXNO_NUMERIC_18 = "91350100100000000W";

describe("W7 税号校验（GB 32100）", () => {
  it("合法 18 位（校验码正确）通过；校验码错 1 位拒绝", () => {
    expect(isValidTaxNo(USCC_18)).toBe(true);
    expect(isValidTaxNo(USCC_18_BAD)).toBe(false);
    // 第 9 位 M→L（非校验位）同样导致校验码不匹配
    expect(isValidTaxNo("91350100L000100Y4M")).toBe(false);
  });

  it("15 位 / 20 位：字符集校验通过；长度白名单外拒绝", () => {
    expect(isValidTaxNo("123456789012345")).toBe(true);
    expect(isValidTaxNo(`${USCC_18}45`)).toBe(true);
    expect(isValidTaxNo("1234567890123")).toBe(false);
    expect(isValidTaxNo(`${USCC_18}456`)).toBe(false);
    expect(isValidTaxNo("")).toBe(false);
  });

  it("非法字符（I/O/S/V/Z 不在 GB 32100 字符集）拒绝", () => {
    expect(isValidTaxNo("1234567890I2345")).toBe(false);
    expect(isValidTaxNo("913501O0M000100Y4M")).toBe(false);
  });

  it("normalizeTaxNo：去空白、转大写", () => {
    expect(normalizeTaxNo(" 9135 0100m000100Y43 ")).toBe(USCC_18);
    expect(isValidTaxNo(normalizeTaxNo("9135 0100m000100 y43"))).toBe(true);
  });
});

describe("W7 收票邮箱校验", () => {
  it("normalizeEmail：转小写、去首尾空白", () => {
    expect(normalizeEmail("  Invoice@Example.COM ")).toBe("invoice@example.com");
    expect(isValidEmail(normalizeEmail("Invoice@Example.com"))).toBe(true);
  });

  it("基础格式：必须含 @ 与域名、无空白、长度 ≤120", () => {
    expect(isValidEmail("a@b.com")).toBe(true);
    expect(isValidEmail("a@b")).toBe(false);
    expect(isValidEmail("a@b.")).toBe(false);
    expect(isValidEmail("a b@c.com")).toBe(false);
    expect(isValidEmail("a@b c.com")).toBe(false);
    expect(isValidEmail("")).toBe(false);
    expect(isValidEmail(`${"a".repeat(110)}@example.com`)).toBe(false);
    expect(isValidEmail(`${"a".repeat(100)}@example.com`)).toBe(true);
  });
});

describe("W7 脱敏规则", () => {
  it("taxNoMasked：前 2 位 + **** + 后 4 位；emailMasked：首字符 + ***@ + 域名", () => {
    expect(maskTaxNo(USCC_18)).toBe("91****0Y43");
    expect(maskTaxNo("123456789012345")).toBe("12****2345");
    expect(maskEmail("huazhiwen@example.com")).toBe("h***@example.com");
    expect(maskEmail("a@b.com")).toBe("a***@b.com");
  });
});

describe("W7 发票 DTO 严格性", () => {
  it("多余字段拒绝（strict）；三字段可省略由服务层给受控 reason", () => {
    expect(() => InvoiceProfilePutDto.parse({ title: "x", taxNo: "y", email: "z", extra: 1 })).toThrow();
    expect(InvoiceProfilePutDto.parse({})).toEqual({});
    expect(InvoiceProfilePutDto.parse({ title: "抬头", taxNo: USCC_18, email: "a@b.com" })).toEqual({
      title: "抬头",
      taxNo: USCC_18,
      email: "a@b.com",
    });
  });
});

describe("W7 税号 PII 受控豁免（audit.interceptor #12）", () => {
  it("PUT /v1/billing/invoice-profile：taxNo 替换占位符，其余字段保持原样", () => {
    const body = { title: "抬头", taxNo: TAXNO_NUMERIC_18, email: "a@b.com" };
    const sanitized = sanitizePiiScanBody("PUT", "/v1/billing/invoice-profile", body) as Record<string, unknown>;
    expect(sanitized.taxNo).toBe("TAXNO");
    expect(sanitized.title).toBe("抬头");
    expect(sanitized.email).toBe("a@b.com");
    // 原始 body 不被修改（服务层仍读到原文做校验）
    expect(body.taxNo).toBe(TAXNO_NUMERIC_18);
    // 豁免后不再命中 18 位证件 PII 正则
    expect(sanitizePiiScanBody("PUT", "/v1/billing/invoice-profile", { taxNo: TAXNO_NUMERIC_18, title: "x", email: "a@b.com" }))
      .toEqual({ taxNo: "TAXNO", title: "x", email: "a@b.com" });
  });

  it("其他路由 / 其他方法 / 非 JSON 对象体不受影响", () => {
    const body = { taxNo: TAXNO_NUMERIC_18 };
    expect(sanitizePiiScanBody("PUT", "/v1/disputes", body)).toBe(body);
    expect(sanitizePiiScanBody("POST", "/v1/billing/invoice-profile", body)).toBe(body);
    expect(sanitizePiiScanBody("GET", "/v1/billing/invoice-profile", body)).toBe(body);
    expect(sanitizePiiScanBody("PUT", "/v1/billing/invoice-profile", "raw")).toBe("raw");
    expect(sanitizePiiScanBody("PUT", "/v1/billing/invoice-profile", { title: "x" })).toEqual({ title: "x" });
  });
});

async function expectInvalidInvoice(cases: Array<[Record<string, string>, string]>): Promise<void> {
  const { service, repo } = makeBillingService();
  for (const [input, reason] of cases) {
    const err = await caught(runAs(() => service.putInvoiceProfile(input)));
    expect(err, reason).toMatchObject({ code: "VALIDATION_FAILED", httpStatus: 422, detail: { reason } });
  }
  expect(repo.upsertInputs).toHaveLength(0);
}

describe("W7 发票服务：upsert 与出参", () => {
  it("登记成功：taxNo 归一化大写、email 小写、updatedBy 取上下文", async () => {
    const { service, repo } = makeBillingService();
    await runAs(() => service.putInvoiceProfile({
      title: "  某某食品有限公司  ",
      taxNo: " 9135 0100m000100Y43 ",
      email: " Invoice@Example.COM ",
    }));
    expect(repo.upsertInputs).toEqual([{
      title: "某某食品有限公司",
      taxNo: USCC_18,
      email: "invoice@example.com",
      updatedBy: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    }]);
  });

  it("出参只含脱敏视图，绝不返回 taxNo/email 原文", async () => {
    const { service } = makeBillingService();
    const view = await runAs(() => service.putInvoiceProfile({
      title: "某某食品有限公司",
      taxNo: USCC_18,
      email: "Invoice@Example.COM",
    }));
    expect(view).toEqual({
      title: "某某食品有限公司",
      taxNoMasked: "91****0Y43",
      emailMasked: "i***@example.com",
      updatedAt: NOW.toISOString(),
    });
    expect(JSON.stringify(view)).not.toContain(USCC_18);
    expect(JSON.stringify(view)).not.toContain("Invoice@Example.COM");
  });

  it("未登记：GET 返回 null", async () => {
    const { service } = makeBillingService();
    expect(await runAs(() => service.getInvoiceProfile())).toBeNull();
  });
});

describe("W7 发票服务：格式校验与 PII 豁免", () => {
  it("格式非法受控 422：TITLE_INVALID / TAX_NO_INVALID / EMAIL_INVALID，均不触达仓库", async () => {
    const cases: Array<[Record<string, string>, string]> = [
      [{ title: "   ", taxNo: USCC_18, email: "a@b.com" }, "TITLE_INVALID"],
      [{ title: "字".repeat(121), taxNo: USCC_18, email: "a@b.com" }, "TITLE_INVALID"],
      [{ title: "抬头", taxNo: USCC_18_BAD, email: "a@b.com" }, "TAX_NO_INVALID"],
      [{ title: "抬头", taxNo: "123", email: "a@b.com" }, "TAX_NO_INVALID"],
      [{ title: "抬头", taxNo: USCC_18, email: "a@b" }, "EMAIL_INVALID"],
      [{ title: "抬头", taxNo: USCC_18, email: "" }, "EMAIL_INVALID"],
    ];
    await expectInvalidInvoice(cases);
  });

  it("抬头含手机号原文：400 PII_IN_PAYLOAD（税号豁免不影响其他字段扫描）", async () => {
    const { service, repo } = makeBillingService();
    const err = await caught(runAs(() => service.putInvoiceProfile({
      title: "联系人 13800138000",
      taxNo: USCC_18,
      email: "a@b.com",
    })));
    expect(err).toMatchObject({ code: "PII_IN_PAYLOAD", httpStatus: 400 });
    expect(repo.upsertInputs).toHaveLength(0);
  });

  it("18 位纯数字税号（形似证件号）合法时正常通过（豁免生效）", async () => {
    const { service, repo } = makeBillingService();
    const view = await runAs(() => service.putInvoiceProfile({
      title: "抬头",
      taxNo: TAXNO_NUMERIC_18,
      email: "a@b.com",
    }));
    expect(repo.upsertInputs[0]?.taxNo).toBe(TAXNO_NUMERIC_18);
    expect(view.taxNoMasked).toBe("91****000W");
  });
});
