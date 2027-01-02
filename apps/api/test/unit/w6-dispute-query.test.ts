// apps/api/test/unit/w6-dispute-query.test.ts —— 争议列表/详情/签名 URL 编排 + DTO 边界（Fake，不碰 DB）
import { describe, expect, it } from "vitest";
import { AppError, PermCode, ROLE_PERMS, RoleCode } from "@wl/shared";
import { assertPerm } from "../../src/common/rbac.guard.js";
import {
  DisputeEvidenceUrlParamDto,
  DisputeListQueryDto,
} from "../../src/modules/dispute/dto/dispute.dto.js";
import {
  diffSummary,
  DISPUTE_ID,
  evidenceRecord,
  listRow,
  makeDisputeService,
  NOW,
  SUPPLIER_ID,
  TENANT_ID,
} from "./w6-dispute-fixtures.js";
import { caught, runAs } from "./w5-respond-fixtures.js";

const EVIDENCE_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

describe("W6 争议列表编排", () => {
  it("过滤条件与分页透传；返回分页信封与 diff 摘要，不含 objectKey/evidenceRefs", async () => {
    const { service, repo } = makeDisputeService();
    repo.listRows = [listRow({ evidenceCount: 2 })];
    repo.listTotal = 5;
    const res = await runAs(() => service.listDisputes({
      status: "EVIDENCE", period: "2026-03", diffId: "55555555-5555-4555-8555-555555555551",
      supplierId: SUPPLIER_ID, page: 2, pageSize: 1,
    }));
    expect(res).toMatchObject({ total: 5, page: 2, pageSize: 1 });
    expect(repo.listInputs[0]).toEqual({
      tenantId: TENANT_ID, status: "EVIDENCE", period: "2026-03",
      diffId: "55555555-5555-4555-8555-555555555551", supplierId: SUPPLIER_ID, page: 2, pageSize: 1,
    });
    expect(res.items[0]).toMatchObject({ disputeId: DISPUTE_ID, evidenceCount: 2, diff: diffSummary() });
    expect(res.items[0]).not.toHaveProperty("evidenceRefs");
    expect(JSON.stringify(res)).not.toContain("tenants/");
  });

  it("工厂角色不传 supplierId 时仅按租户范围查询（supplierId 不进过滤条件）", async () => {
    const { service, repo } = makeDisputeService();
    await runAs(() => service.listDisputes({ page: 1, pageSize: 50 }));
    expect(repo.listInputs[0]?.tenantId).toBe(TENANT_ID);
    expect(repo.listInputs[0]?.supplierId).toBeUndefined();
  });
});

describe("W6 争议详情编排", () => {
  it("返回争议主体 + diff 摘要 + 证据视图（无 objectKey）", async () => {
    const { service, repo } = makeDisputeService();
    repo.visibleDetail = listRow({ evidenceCount: 1 });
    repo.evidence = [evidenceRecord(), evidenceRecord({ id: "e2", sha256: "b".repeat(64) })];
    const res = await runAs(() => service.getDisputeDetail(DISPUTE_ID, SUPPLIER_ID));
    expect(res.dispute).toMatchObject({
      disputeId: DISPUTE_ID, status: "OPEN", evidenceCount: 1, supplierId: SUPPLIER_ID,
    });
    expect(res.diff).toEqual(diffSummary());
    expect(res.evidence).toHaveLength(2);
    expect(Object.keys(res.evidence[0] ?? {}).sort()).toEqual(["contentType", "createdAt", "evidenceId", "sizeBytes"]);
    expect(JSON.stringify(res)).not.toContain("tenants/");
  });

  it("不可见（他商/他租/不存在）→ 404 RESOURCE_NOT_FOUND", async () => {
    const { service, repo } = makeDisputeService();
    repo.visibleDetail = null;
    const err = await caught(runAs(() => service.getDisputeDetail(DISPUTE_ID, SUPPLIER_ID)));
    expect(err.code).toBe("RESOURCE_NOT_FOUND");
    expect(err.httpStatus).toBe(404);
  });
});

describe("W6 证据签名 URL 与 EXPORT 审计", () => {
  it("TTL 600s、返回 url/expiresAt、写 EXPORT:DisputeController.evidenceUrl 审计（payload 不含 key）", async () => {
    const { service, repo, storage, security } = makeDisputeService();
    repo.visibleDetail = listRow();
    const ev = evidenceRecord();
    repo.evidence = [ev];
    const res = await runAs(() => service.issueEvidenceUrl(DISPUTE_ID, EVIDENCE_ID, undefined));
    expect(storage.signedRequests).toEqual([{ key: ev.objectKey, ttlSeconds: 600 }]);
    expect(res.url).toContain("fake.storage.local");
    expect(res.expiresAt).toBe(new Date(NOW.getTime() + 600_000).toISOString());
    expect(security.events).toHaveLength(1);
    expect(security.events[0]).toMatchObject({
      action: "EXPORT:DisputeController.evidenceUrl",
      resourceType: "DisputeController",
      payload: { disputeId: DISPUTE_ID, evidenceId: EVIDENCE_ID },
    });
    expect(security.events[0]?.payload).not.toHaveProperty("objectKey");
    expect(security.events[0]?.resourceId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("争议不可见或证据不存在 → 404，不签名、不写审计", async () => {
    const hidden = makeDisputeService();
    hidden.repo.visibleDetail = null;
    const invisible = await caught(runAs(() => hidden.service.issueEvidenceUrl(DISPUTE_ID, EVIDENCE_ID, SUPPLIER_ID)));
    expect(invisible.code).toBe("RESOURCE_NOT_FOUND");

    const missing = makeDisputeService();
    missing.repo.visibleDetail = listRow();
    missing.repo.evidence = [];
    const noEvidence = await caught(runAs(() => missing.service.issueEvidenceUrl(DISPUTE_ID, EVIDENCE_ID, undefined)));
    expect(noEvidence.code).toBe("RESOURCE_NOT_FOUND");
    expect(missing.storage.signedRequests).toHaveLength(0);
    expect(missing.security.events).toHaveLength(0);
  });

  it("存储签名失败 / 审计写入失败均上抛（fail-closed，不留无痕 URL）", async () => {
    const storageDown = makeDisputeService();
    storageDown.repo.visibleDetail = listRow();
    storageDown.repo.evidence = [evidenceRecord()];
    storageDown.storage.failSign = true;
    expect(await errorMessage(runAs(() => storageDown.service.issueEvidenceUrl(DISPUTE_ID, EVIDENCE_ID, undefined)))).toBe("STORAGE_DOWN");
    expect(storageDown.security.events).toHaveLength(0);

    const auditDown = makeDisputeService();
    auditDown.repo.visibleDetail = listRow();
    auditDown.repo.evidence = [evidenceRecord()];
    auditDown.security.fail = true;
    expect(await errorMessage(runAs(() => auditDown.service.issueEvidenceUrl(DISPUTE_ID, EVIDENCE_ID, undefined)))).toBe("AUDIT_DOWN");
  });
});

async function errorMessage(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  throw new Error("expected rejection");
}

describe("W6 查询 DTO 与权限码", () => {
  it("列表 query：分页默认值/上限、非法 status/period 拒绝", () => {
    expect(DisputeListQueryDto.parse({})).toEqual({ page: 1, pageSize: 50 });
    expect(DisputeListQueryDto.parse({ page: "2", pageSize: "200", status: "ESCALATED" }))
      .toMatchObject({ page: 2, pageSize: 200, status: "ESCALATED" });
    for (const bad of [{ status: "CLOSED_ARCHIVED" }, { period: "2026-13" }, { period: "202603" }, { page: "0" }, { pageSize: "201" }]) {
      expect(() => DisputeListQueryDto.parse(bad)).toThrow();
    }
  });

  it("签名 URL 路径参数：disputeId/evidenceId 须为 UUID", () => {
    expect(DisputeEvidenceUrlParamDto.parse({ disputeId: DISPUTE_ID, evidenceId: EVIDENCE_ID }).evidenceId).toBe(EVIDENCE_ID);
    expect(() => DisputeEvidenceUrlParamDto.parse({ disputeId: DISPUTE_ID, evidenceId: "not-uuid" })).toThrow();
  });

  it("dispute.read：factory_admin/operator/supplier 有，individual 无（403）", () => {
    for (const role of [RoleCode.FACTORY_ADMIN, RoleCode.OPERATOR, RoleCode.SUPPLIER]) {
      expect(() => {
        assertPerm([PermCode.DISPUTE_READ], ROLE_PERMS[role] ?? []);
      }).not.toThrow();
    }
    expect(() => {
      assertPerm([PermCode.DISPUTE_READ], ROLE_PERMS[RoleCode.INDIVIDUAL] ?? []);
    }).toThrow(AppError);
  });
});
