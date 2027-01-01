// apps/api/test/unit/w5-respond-service.test.ts —— 差异响应编排（FakeRepo）：状态流转 / 备注 / 幂等 409 / 批量原子 / 越权 404
import { describe, expect, it } from "vitest";
import {
  DIFF_1,
  DIFF_2,
  DIFF_3,
  NOW,
  OTHER_SUPPLIER_ID,
  SUPPLIER_ID,
  USER_ID,
  caught,
  makeRespondService,
  runAs,
  target,
} from "./w5-respond-fixtures.js";

describe("W5 差异响应（单条）", () => {
  it("ACCEPT：OPEN→ACCEPTED，记响应人与时间；备注去空白后入库", async () => {
    const { service, repo } = makeRespondService();
    repo.targets.push(target(DIFF_1));
    const res = await runAs(() =>
      service.respond(DIFF_1, { action: "ACCEPT", remark: "  确认无误 " }, SUPPLIER_ID),
    );
    expect(res).toEqual({ diffId: DIFF_1, status: "ACCEPTED", respondedAt: NOW, respondRemark: "确认无误" });
    expect(repo.updates).toEqual([
      { diffId: DIFF_1, tenantId: "11111111-1111-4111-8111-111111111111", supplierId: SUPPLIER_ID, userId: USER_ID, status: "ACCEPTED", remark: "确认无误" },
    ]);
    expect(repo.targets[0]?.status).toBe("ACCEPTED");
  });

  it("DISPUTE：必填备注；缺失或空白 → 422 REMARK_REQUIRED 且不写库", async () => {
    const { service, repo } = makeRespondService();
    repo.targets.push(target(DIFF_1));
    for (const remark of [undefined, "   "]) {
      const err = await caught(runAs(() => service.respond(DIFF_1, { action: "DISPUTE", remark }, SUPPLIER_ID)));
      expect(err.code).toBe("VALIDATION_FAILED");
      expect(err.httpStatus).toBe(422);
      expect(err.detail).toMatchObject({ reason: "REMARK_REQUIRED" });
    }
    expect(repo.updates).toHaveLength(0);
    const ok = await runAs(() => service.respond(DIFF_1, { action: "DISPUTE", remark: "当日未排班" }, SUPPLIER_ID));
    expect(ok).toMatchObject({ diffId: DIFF_1, status: "DISPUTED", respondRemark: "当日未排班" });
    expect(repo.targets[0]?.status).toBe("DISPUTED");
  });

  it("非 OPEN（已 ACCEPTED/DISPUTED）→ 409 STATE_TRANSITION_ILLEGAL，不覆盖原响应", async () => {
    const { service, repo } = makeRespondService();
    repo.targets.push(target(DIFF_1, { status: "ACCEPTED" }));
    const err = await caught(runAs(() => service.respond(DIFF_1, { action: "ACCEPT" }, SUPPLIER_ID)));
    expect(err.code).toBe("STATE_TRANSITION_ILLEGAL");
    expect(err.httpStatus).toBe(409);
    expect(err.detail).toMatchObject({ reason: "DIFF_NOT_OPEN", status: "ACCEPTED" });
    expect(repo.updates).toHaveLength(0);
  });
});

describe("W5 差异响应（越权与历史）", () => {
  it("跨供应商 / 不存在 → 404 + CROSS_TENANT_WRITE 审计（不落库）", async () => {
    const { service, repo, security } = makeRespondService();
    repo.targets.push(target(DIFF_1, { supplierId: OTHER_SUPPLIER_ID }));
    const foreign = await caught(runAs(() => service.respond(DIFF_1, { action: "ACCEPT" }, SUPPLIER_ID)));
    expect(foreign.httpStatus).toBe(404);
    const missing = await caught(runAs(() => service.respond(DIFF_3, { action: "ACCEPT" }, SUPPLIER_ID)));
    expect(missing.httpStatus).toBe(404);
    expect(repo.updates).toHaveLength(0);
    expect(security.events.map((e) => e.action)).toEqual(["CROSS_TENANT_WRITE", "CROSS_TENANT_WRITE"]);
    expect(security.events[0]).toMatchObject({ resourceType: "recon_diff", resourceId: DIFF_1 });
  });

  it("历史 run（SUPERSEDED）的差异不可响应 → 404，不记越权审计", async () => {
    const { service, repo, security } = makeRespondService();
    repo.targets.push(target(DIFF_1, { runStatus: "SUPERSEDED" }));
    const err = await caught(runAs(() => service.respond(DIFF_1, { action: "ACCEPT" }, SUPPLIER_ID)));
    expect(err.httpStatus).toBe(404);
    expect(repo.updates).toHaveLength(0);
    expect(security.events).toHaveLength(0);
  });
});

describe("W5 差异响应（批量）", () => {
  it("多条 OPEN 一次确认成功：accepted=2，单次批量更新记同一响应人与备注", async () => {
    const { service, repo } = makeRespondService();
    repo.targets.push(target(DIFF_1), target(DIFF_2));
    const res = await runAs(() =>
      service.respondBatch({ diffIds: [DIFF_1, DIFF_2], action: "ACCEPT", remark: "整批确认" }, SUPPLIER_ID),
    );
    expect(res).toEqual({ accepted: 2, failed: [] });
    expect(repo.batchUpdates).toHaveLength(1);
    expect(repo.batchUpdates[0]).toMatchObject({
      diffIds: [DIFF_1, DIFF_2], supplierId: SUPPLIER_ID, userId: USER_ID, remark: "整批确认",
    });
    expect(repo.targets.map((t) => t.status)).toEqual(["ACCEPTED", "ACCEPTED"]);
  });

  it("含非 OPEN 一条 → 409 且整批不更新（原子）；并发下批量更新返回 null → 409", async () => {
    const { service, repo } = makeRespondService();
    repo.targets.push(target(DIFF_1), target(DIFF_2, { status: "DISPUTED" }));
    const err = await caught(runAs(() => service.respondBatch({ diffIds: [DIFF_1, DIFF_2], action: "ACCEPT" }, SUPPLIER_ID)));
    expect(err.code).toBe("STATE_TRANSITION_ILLEGAL");
    expect(err.httpStatus).toBe(409);
    expect(err.detail).toMatchObject({ reason: "DIFF_NOT_OPEN", failed: [{ diffId: DIFF_2, status: "DISPUTED" }] });
    expect(repo.batchUpdates).toHaveLength(0);
    expect(repo.targets[0]?.status).toBe("OPEN");

    repo.targets[1] = target(DIFF_2);
    repo.forceBatchConflict = true;
    const race = await caught(runAs(() => service.respondBatch({ diffIds: [DIFF_1, DIFF_2], action: "ACCEPT" }, SUPPLIER_ID)));
    expect(race.httpStatus).toBe(409);
    expect(repo.targets[0]?.status).toBe("OPEN");
  });

  it("重复 id → 422 DUPLICATE_DIFF_IDS；含他人/缺失 id → 404 + CROSS_TENANT_WRITE；历史 run → 404", async () => {
    const { service, repo, security } = makeRespondService();
    repo.targets.push(target(DIFF_1), target(DIFF_2, { supplierId: OTHER_SUPPLIER_ID }));
    const dup = await caught(runAs(() => service.respondBatch({ diffIds: [DIFF_1, DIFF_1], action: "ACCEPT" }, SUPPLIER_ID)));
    expect(dup.httpStatus).toBe(422);
    expect(dup.detail).toMatchObject({ reason: "DUPLICATE_DIFF_IDS" });

    const foreign = await caught(runAs(() => service.respondBatch({ diffIds: [DIFF_1, DIFF_2], action: "ACCEPT" }, SUPPLIER_ID)));
    expect(foreign.httpStatus).toBe(404);
    expect(security.events).toHaveLength(1);
    expect(repo.batchUpdates).toHaveLength(0);

    repo.targets.push(target(DIFF_3, { runStatus: "SUPERSEDED" }));
    const old = await caught(runAs(() => service.respondBatch({ diffIds: [DIFF_1, DIFF_3], action: "ACCEPT" }, SUPPLIER_ID)));
    expect(old.httpStatus).toBe(404);
    expect(repo.targets[0]?.status).toBe("OPEN");
  });
});
