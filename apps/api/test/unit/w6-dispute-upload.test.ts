// apps/api/test/unit/w6-dispute-upload.test.ts —— 证据上传服务编排（状态/幂等/补偿/越权/PII）
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { MAX_EVIDENCE_BYTES } from "../../src/modules/dispute/dispute-evidence.js";
import {
  DISPUTE_ID,
  disputeRecord,
  evidenceRecord,
  makeDisputeService,
  SUPPLIER_ID,
  TENANT_ID,
} from "./w6-dispute-fixtures.js";
import { caught, runAs } from "./w5-respond-fixtures.js";

const PDF = Buffer.from("%PDF-1.7\n%%EOF");
const PDF_SHA = createHash("sha256").update(PDF).digest("hex");
const upload = (buffer = PDF, contentType = "application/pdf", remark?: string) =>
  ({ disputeId: DISPUTE_ID, supplierId: SUPPLIER_ID, buffer, contentType, remark });

describe("W6 上传编排：状态跃迁与幂等", () => {
  it("OPEN → EVIDENCE：对象存储命中、证据行落库、响应不暴露 objectKey", async () => {
    const { service, repo, storage } = makeDisputeService();
    const res = await runAs(() => service.uploadEvidence(upload(PDF, "application/pdf", "排班截图")));
    expect(res.status).toBe("EVIDENCE");
    expect(res.evidenceCount).toBe(1);
    expect(res.evidence.contentType).toBe("application/pdf");
    expect(res.evidence).not.toHaveProperty("objectKey");
    expect(storage.objects.size).toBe(1);
    expect(repo.appendInputs[0]?.objectKey).toBe(
      `tenants/${TENANT_ID}/disputes/${DISPUTE_ID}/${PDF_SHA}.pdf`,
    );
  });

  it("EVIDENCE 追加自环；同 sha 幂等回读既有证据，不重复写对象", async () => {
    const { service, repo, storage } = makeDisputeService();
    repo.visible = disputeRecord({ status: "EVIDENCE" });
    repo.evidence.push(evidenceRecord({ sha256: PDF_SHA }));
    const res = await runAs(() => service.uploadEvidence(upload()));
    expect(res.status).toBe("EVIDENCE");
    expect(res.evidenceCount).toBe(1);
    expect(storage.objects.size).toBe(0);
    expect(repo.appendInputs).toHaveLength(0);
  });
});

describe("W6 上传编排：非法状态与校验", () => {
  it("ESCALATED / CLOSED 上传返回 409 DISPUTE_TRANSITION_ILLEGAL，不写对象", async () => {
    for (const status of ["ESCALATED", "CLOSED"] as const) {
      const { service, repo, storage } = makeDisputeService();
      repo.visible = disputeRecord({ status });
      const err = await caught(runAs(() => service.uploadEvidence(upload())));
      expect(err.code).toBe("STATE_TRANSITION_ILLEGAL");
      expect(err.httpStatus).toBe(409);
      expect(err.detail?.reason).toBe("DISPUTE_TRANSITION_ILLEGAL");
      expect(storage.objects.size).toBe(0);
    }
  });

  it("超 5MB / 魔数不符 / 空文件 / 超 10 条返回 422 受控 reason", async () => {
    const cases = [
      [Buffer.concat([PDF, Buffer.alloc(MAX_EVIDENCE_BYTES)]), "application/pdf", "EVIDENCE_TOO_LARGE"],
      [PDF, "image/jpeg", "EVIDENCE_TYPE_INVALID"],
      [Buffer.alloc(0), "application/pdf", "EVIDENCE_FILE_REQUIRED"],
    ] as const;
    for (const [buffer, contentType, reason] of cases) {
      const { service } = makeDisputeService();
      const err = await caught(runAs(() => service.uploadEvidence(upload(buffer, contentType))));
      expect(err.code).toBe("VALIDATION_FAILED");
      expect(err.detail?.reason).toBe(reason);
    }
    const { service, repo } = makeDisputeService();
    repo.evidence = Array.from({ length: 10 }, (_, i) => evidenceRecord({ id: `e-${String(i)}`, sha256: String(i).repeat(64) }));
    const err = await caught(runAs(() => service.uploadEvidence(upload())));
    expect(err.detail?.reason).toBe("EVIDENCE_LIMIT_EXCEEDED");
  });

  it("remark 含身份证原文 → 400 PII_IN_PAYLOAD", async () => {
    const { service, storage } = makeDisputeService();
    const err = await caught(runAs(() => service.uploadEvidence(upload(PDF, "application/pdf", "身份证 110101199001011234"))));
    expect(err.code).toBe("PII_IN_PAYLOAD");
    expect(storage.objects.size).toBe(0);
  });
});

describe("W6 上传编排：越权与失败补偿", () => {
  it("他商/不存在返回 404 + CROSS_TENANT_WRITE 审计", async () => {
    const { service, repo, security, storage } = makeDisputeService();
    repo.visible = null;
    const err = await caught(runAs(() => service.uploadEvidence(upload())));
    expect(err.code).toBe("RESOURCE_NOT_FOUND");
    expect(err.httpStatus).toBe(404);
    expect(security.events[0]?.action).toBe("CROSS_TENANT_WRITE");
    expect(storage.objects.size).toBe(0);
  });

  it("事务冲突/落库失败删除已写对象；补偿失败不掩盖主错误", async () => {
    const conflict = makeDisputeService();
    conflict.repo.appendFail = "DISPUTE_STATUS_CONFLICT";
    const err = await caught(runAs(() => conflict.service.uploadEvidence(upload())));
    expect(err.code).toBe("STATE_TRANSITION_ILLEGAL");
    expect(conflict.storage.deleted).toHaveLength(1);

    const dbDown = makeDisputeService();
    dbDown.repo.appendFail = "DB_DOWN";
    let msg = "";
    try {
      await runAs(() => dbDown.service.uploadEvidence(upload()));
    } catch (e) {
      msg = e instanceof Error ? e.message : String(e);
    }
    expect(msg).toBe("DB_DOWN");
    expect(dbDown.storage.deleted).toHaveLength(1);
  });
});
