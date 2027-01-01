// apps/api/test/unit/w6-dispute-open.test.ts —— W6 步骤 2 建单联动单测（同事务回调 / 幂等 / 回滚）
import { describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import { makeDisputeService, TENANT_ID as D_TENANT_ID } from "./w6-dispute-fixtures.js";
import {
  caught,
  DIFF_1,
  makeRespondService,
  NOW as RESPOND_NOW,
  runAs,
  SUPPLIER_ID,
  target,
  TENANT_ID,
  USER_ID,
} from "./w5-respond-fixtures.js";

const TX = {} as Prisma.TransactionClient;

describe("W6 DisputeService 幂等建单", () => {
  it("默认 escalate_at = now + 72h，并透传 tenantId/diffId/supplierId/openedBy/reason", async () => {
    const { service, repo } = makeDisputeService();
    const before = Date.now();
    const res = await service.openForDiffInTx(TX, {
      tenantId: D_TENANT_ID, diffId: DIFF_1, supplierId: SUPPLIER_ID,
      openedBy: USER_ID, reason: "当日未排班",
    });
    const after = Date.now();
    expect(repo.inputs).toHaveLength(1);
    const escalate = repo.inputs[0]?.escalateAt.getTime() ?? 0;
    expect(escalate - before).toBeGreaterThanOrEqual(72 * 3_600_000 - 1000);
    expect(escalate - after).toBeLessThanOrEqual(72 * 3_600_000 + 1000);
    expect(res).toMatchObject({
      tenantId: D_TENANT_ID, diffId: DIFF_1, supplierId: SUPPLIER_ID,
      openedBy: USER_ID, reason: "当日未排班", status: "OPEN", escalateAt: new Date(escalate).toISOString(),
    });
  });

  it("自定义 escalateAt 沿用；唯一冲突回读既有单，不覆盖原状态与理由", async () => {
    const { service, repo } = makeDisputeService();
    const custom = new Date(RESPOND_NOW);
    await service.openForDiffInTx(TX, {
      tenantId: D_TENANT_ID, diffId: DIFF_1, supplierId: SUPPLIER_ID,
      openedBy: USER_ID, reason: "自定义", escalateAt: custom,
    });
    expect(repo.inputs[0]?.escalateAt).toBe(custom);

    repo.conflict = true;
    const existing = await service.openForDiffInTx(TX, {
      tenantId: D_TENANT_ID, diffId: DIFF_1, supplierId: SUPPLIER_ID,
      openedBy: USER_ID, reason: "新理由",
    });
    expect(existing.status).toBe("EVIDENCE");
    expect(existing.reason).toBe("既有理由");
  });
});

describe("W6 建单与 W5 响应同事务联动", () => {
  it("DISPUTE 成功：diff=DISPUTED 且同事务建单，响应体仍只含 diff 响应字段", async () => {
    const { service, repo, disputes } = makeRespondService();
    repo.targets.push(target(DIFF_1));
    const res = await runAs(() =>
      service.respond(DIFF_1, { action: "DISPUTE", remark: "  当日未排班  " }, SUPPLIER_ID),
    );
    expect(res).toEqual({ diffId: DIFF_1, status: "DISPUTED", respondedAt: RESPOND_NOW, respondRemark: "当日未排班" });
    expect(disputes.opens).toHaveLength(1);
    expect(disputes.opens[0]).toMatchObject({
      tenantId: TENANT_ID, diffId: DIFF_1, supplierId: SUPPLIER_ID,
      openedBy: USER_ID, reason: "当日未排班",
    });
  });

  it("ACCEPT / 非 OPEN / 跨供应商不触发建单", async () => {
    const { service, repo, disputes } = makeRespondService();
    repo.targets.push(target(DIFF_1), target("55555555-5555-4555-8555-555555555552", { status: "ACCEPTED" }));
    await runAs(() => service.respond(DIFF_1, { action: "ACCEPT" }, SUPPLIER_ID));
    await caught(runAs(() => service.respond("55555555-5555-4555-8555-555555555552", { action: "DISPUTE", remark: "x" }, SUPPLIER_ID)));
    await caught(runAs(() => service.respond(DIFF_1, { action: "DISPUTE", remark: "x" }, "44444444-4444-4444-8444-444444444444")));
    expect(disputes.opens).toHaveLength(0);
  });

  it("建单回调异常 → 事务回滚（diff 保持 OPEN，错误上抛）", async () => {
    const { service, repo, disputes } = makeRespondService();
    repo.targets.push(target(DIFF_1));
    disputes.failNext = true;
    let message = "";
    try {
      await runAs(() => service.respond(DIFF_1, { action: "DISPUTE", remark: "当日未排班" }, SUPPLIER_ID));
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(message).toBe("DISPUTE_OPEN_FAILED");
    expect(repo.targets[0]?.status).toBe("OPEN");
    expect(repo.updates).toHaveLength(1);
  });
});
