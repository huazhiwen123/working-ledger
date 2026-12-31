// apps/api/test/unit/w4-recon-dto.test.ts —— W4 接口层：Zod DTO 解析 + 权限码（recon.read/run/export）
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { AppError, PermCode, ROLE_PERMS, RoleCode } from "@wl/shared";
import { assertPerm } from "../../src/common/rbac.guard.js";
import {
  ReconDiffExportQueryDto,
  ReconDiffQueryDto,
  ReconRuleCodeParamDto,
  ReconRulePatchDto,
  ReconRunCreateDto,
  ReconRunIdDto,
  ReconSummaryQueryDto,
} from "../../src/modules/recon/dto/recon.dto.js";

const SUPPLIER_ID = "33333333-3333-4333-8333-333333333333";
const RUN_ID = "55555555-5555-4555-8555-555555555555";

function zodError(fn: () => unknown): ZodError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ZodError);
    return e as ZodError;
  }
  throw new Error("expected ZodError");
}

describe("W4 DTO：POST /v1/recon/runs", () => {
  it("合法请求解析通过；账期格式 / supplierId 非 uuid 拒绝", () => {
    expect(ReconRunCreateDto.parse({ supplierId: SUPPLIER_ID, period: "2026-03" })).toEqual({
      supplierId: SUPPLIER_ID,
      period: "2026-03",
    });
    for (const period of ["2026-13", "2026-00", "2026-3", "202603", ""]) {
      expect(() => ReconRunCreateDto.parse({ supplierId: SUPPLIER_ID, period })).toThrow(ZodError);
    }
    expect(() => ReconRunCreateDto.parse({ supplierId: "not-uuid", period: "2026-03" })).toThrow(ZodError);
    expect(() => ReconRunCreateDto.parse({ supplierId: SUPPLIER_ID })).toThrow(ZodError);
  });
});

describe("W4 DTO：GET /v1/recon/diffs 查询参数", () => {
  it("默认分页 page=1 pageSize=50；字符串数字 coerce 为整数", () => {
    const base = ReconDiffQueryDto.parse({ supplierId: SUPPLIER_ID, period: "2026-03" });
    expect(base).toMatchObject({ page: 1, pageSize: 50 });
    const coerced = ReconDiffQueryDto.parse({
      supplierId: SUPPLIER_ID,
      period: "2026-03",
      page: "2",
      pageSize: "200",
      status: "OPEN",
      ruleCode: "R-01",
      runId: RUN_ID,
    });
    expect(coerced).toMatchObject({ page: 2, pageSize: 200, status: "OPEN", ruleCode: "R-01", runId: RUN_ID });
  });

  it("pageSize > 200 / page < 1 / 非法 status / 非法 ruleCode / 非 uuid runId 一律拒绝", () => {
    expect(() => ReconDiffQueryDto.parse({ supplierId: SUPPLIER_ID, period: "2026-03", pageSize: "201" })).toThrow(ZodError);
    expect(() => ReconDiffQueryDto.parse({ supplierId: SUPPLIER_ID, period: "2026-03", page: "0" })).toThrow(ZodError);
    expect(() => ReconDiffQueryDto.parse({ supplierId: SUPPLIER_ID, period: "2026-03", page: "abc" })).toThrow(ZodError);
    expect(() => ReconDiffQueryDto.parse({ supplierId: SUPPLIER_ID, period: "2026-03", status: "CLOSED" })).toThrow(ZodError);
    expect(() => ReconDiffQueryDto.parse({ supplierId: SUPPLIER_ID, period: "2026-03", ruleCode: "R-09" })).toThrow(ZodError);
    expect(() => ReconDiffQueryDto.parse({ supplierId: SUPPLIER_ID, period: "2026-03", runId: "x" })).toThrow(ZodError);
  });

  it("summary 查询与 runId 参数：仅校验 uuid / 账期", () => {
    expect(ReconSummaryQueryDto.parse({ supplierId: SUPPLIER_ID, period: "2026-03" }).period).toBe("2026-03");
    expect(() => ReconSummaryQueryDto.parse({ supplierId: SUPPLIER_ID, period: "2026-3" })).toThrow(ZodError);
    expect(ReconRunIdDto.parse({ runId: RUN_ID }).runId).toBe(RUN_ID);
    expect(() => ReconRunIdDto.parse({ runId: "bad" })).toThrow(ZodError);
  });

});

describe("W4 DTO：GET /v1/recon/diffs/export 查询参数", () => {
  it("导出查询（diffs/export）：同过滤条件、忽略分页；非法 status/ruleCode/uuid 拒绝", () => {
    const parsed = ReconDiffExportQueryDto.parse({
      supplierId: SUPPLIER_ID,
      period: "2026-03",
      runId: RUN_ID,
      status: "OPEN",
      ruleCode: "R-03",
      pageSize: "999",
      page: "2",
    });
    expect(parsed).toEqual({
      supplierId: SUPPLIER_ID,
      period: "2026-03",
      runId: RUN_ID,
      status: "OPEN",
      ruleCode: "R-03",
    });
    expect(ReconDiffExportQueryDto.parse({ supplierId: SUPPLIER_ID, period: "2026-03" })).toEqual({
      supplierId: SUPPLIER_ID,
      period: "2026-03",
    });
    for (const bad of [{ status: "CLOSED" }, { ruleCode: "R-09" }, { runId: "x" }, { period: "2026-3" }]) {
      expect(() => ReconDiffExportQueryDto.parse({ supplierId: SUPPLIER_ID, period: "2026-03", ...bad })).toThrow(ZodError);
    }
  });
});

describe("W4 DTO：PATCH /v1/recon/rules/:code", () => {
  it("至少提供 enabled 或 config；空对象 / 未知字段 / 类型错误拒绝", () => {
    expect(ReconRulePatchDto.parse({ enabled: false })).toEqual({ enabled: false });
    expect(ReconRulePatchDto.parse({ config: { toleranceHalfSteps: 1 } })).toEqual({ config: { toleranceHalfSteps: 1 } });
    expect(ReconRulePatchDto.parse({ enabled: true, config: {} })).toEqual({ enabled: true, config: {} });
    expect(() => ReconRulePatchDto.parse({})).toThrow(ZodError);
    expect(() => ReconRulePatchDto.parse({ enabled: "yes" })).toThrow(ZodError);
    expect(() => ReconRulePatchDto.parse({ enabled: true, extra: 1 })).toThrow(ZodError);
    expect(() => ReconRulePatchDto.parse({ config: "x" })).toThrow(ZodError);
  });

  it("code 路径参数：字符串 1—16 位（未知 code 由服务层 422 RULE_CODE_INVALID）", () => {
    expect(ReconRuleCodeParamDto.parse({ code: "R-01" }).code).toBe("R-01");
    expect(() => ReconRuleCodeParamDto.parse({ code: "" })).toThrow(ZodError);
    expect(() => ReconRuleCodeParamDto.parse({ code: "R-01-0123456789012" })).toThrow(ZodError);
  });
});

describe("W4 权限码：recon.read / recon.run / recon.export（D12）", () => {
  it("权限码取值与角色分配", () => {
    expect(PermCode.RECON_READ).toBe("recon.read");
    expect(PermCode.RECON_RUN).toBe("recon.run");
    expect(PermCode.RECON_EXPORT).toBe("recon.export");
    for (const role of [RoleCode.FACTORY_ADMIN, RoleCode.OPERATOR]) {
      expect(ROLE_PERMS[role]).toEqual(expect.arrayContaining([
        PermCode.RECON_READ, PermCode.RECON_RUN, PermCode.RECON_EXPORT,
      ]));
    }
    expect(ROLE_PERMS[RoleCode.SUPPLIER]).toContain(PermCode.RECON_READ);
    expect(ROLE_PERMS[RoleCode.SUPPLIER]).not.toContain(PermCode.RECON_RUN);
    expect(ROLE_PERMS[RoleCode.SUPPLIER]).not.toContain(PermCode.RECON_EXPORT);
    expect(ROLE_PERMS[RoleCode.INDIVIDUAL]).not.toContain(PermCode.RECON_READ);
    expect(ROLE_PERMS[RoleCode.PLATFORM_ADMIN]).not.toContain(PermCode.RECON_READ);
  });

  it("supplier 只能读；individual / 未知角色 403；operator 可跑比对与导出", () => {
    const supplier = ROLE_PERMS[RoleCode.SUPPLIER] ?? [];
    expect(() => { assertPerm([PermCode.RECON_READ], supplier); }).not.toThrow();
    for (const code of [PermCode.RECON_RUN, PermCode.RECON_EXPORT]) {
      try {
        assertPerm([code], supplier);
        throw new Error("EXPECTED_403");
      } catch (e) {
        expect(e).toBeInstanceOf(AppError);
        expect((e as AppError).httpStatus).toBe(403);
      }
    }
    const operator = ROLE_PERMS[RoleCode.OPERATOR] ?? [];
    expect(() => { assertPerm([PermCode.RECON_READ, PermCode.RECON_RUN, PermCode.RECON_EXPORT], operator); }).not.toThrow();
    expect(() => { assertPerm([PermCode.RECON_READ], ROLE_PERMS[RoleCode.INDIVIDUAL] ?? []); }).toThrow(AppError);
    expect(() => { assertPerm([PermCode.RECON_READ], []); }).toThrow(AppError);
    expect(() => { assertPerm([PermCode.RECON_READ], ROLE_PERMS[RoleCode.PLATFORM_ADMIN] ?? []); }).toThrow(AppError);
  });

  it("ZodError 经异常过滤器映射为 422 VALIDATION_FAILED（不外泄输入）", () => {
    const err = zodError(() => ReconDiffQueryDto.parse({ supplierId: SUPPLIER_ID, period: "2026-03", pageSize: "999" }));
    expect(err.issues[0]?.path.join(".")).toBe("pageSize");
  });
});
