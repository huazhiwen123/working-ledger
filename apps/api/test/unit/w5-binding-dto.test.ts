// apps/api/test/unit/w5-binding-dto.test.ts —— W5 绑定契约（Zod）：掩码手机号 / remark 上限 / uuid 参数
import { describe, expect, it } from "vitest";
import { BindSupplierDto, SupplierIdParamDto, UnbindParamDto } from "../../src/modules/tenant/dto/binding.dto.js";

describe("W5 绑定 DTO", () => {
  it("phoneMasked 须为掩码形态；完整手机号 / 异形均拒绝", () => {
    expect(BindSupplierDto.parse({ phoneMasked: "139****1234" }).phoneMasked).toBe("139****1234");
    expect(() => BindSupplierDto.parse({ phoneMasked: "13912341234" })).toThrow();
    expect(() => BindSupplierDto.parse({ phoneMasked: "139**1234" })).toThrow();
    expect(() => BindSupplierDto.parse({ phoneMasked: "139****12a4" })).toThrow();
  });

  it("remark 可选且 ≤200 字；trim 生效", () => {
    expect(BindSupplierDto.parse({ phoneMasked: "139****1234", remark: " 王师傅 " }).remark).toBe("王师傅");
    expect(() => BindSupplierDto.parse({ phoneMasked: "139****1234", remark: "a".repeat(201) })).toThrow();
  });

  it("路由参数：supplierId / userId 须为 uuid", () => {
    expect(SupplierIdParamDto.parse({ supplierId: "33333333-3333-4333-8333-333333333333" }).supplierId).toBeTruthy();
    expect(() => SupplierIdParamDto.parse({ supplierId: "not-uuid" })).toThrow();
    expect(UnbindParamDto.parse({ supplierId: "33333333-3333-4333-8333-333333333333", userId: "44444444-4444-4444-8444-444444444444" }).userId).toBeTruthy();
    expect(() => UnbindParamDto.parse({ supplierId: "33333333-3333-4333-8333-333333333333" })).toThrow();
  });
});
