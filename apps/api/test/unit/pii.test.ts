import { describe, expect, it } from "vitest";
import { blindIndex, maskId, maskName, samePerson } from "../../src/common/pii.js";
import { installTestEnv } from "./test-env.js";

describe("PII 盲索引与掩码", () => {
  it("同一人 + 同一供应商 → 同一索引；不同供应商 → 不同索引", () => {
    installTestEnv();
    const a = blindIndex({ supplierId: "sup-1", idLast4: "1234", nameFirstChar: "张" });
    const b = blindIndex({ supplierId: "sup-1", idLast4: "1234", nameFirstChar: "张" });
    const c = blindIndex({ supplierId: "sup-2", idLast4: "1234", nameFirstChar: "张" });
    expect(samePerson(a, b)).toBe(true);
    expect(samePerson(a, c)).toBe(false);
    expect(a).toMatch(/^[a-f0-9]{64}$/);
  });

  it("掩码只暴露姓名首字与证件后四位", () => {
    expect(maskName("张三丰")).toBe("张**");
    expect(maskId("110101199001011234")).toBe("********1234");
  });
});
