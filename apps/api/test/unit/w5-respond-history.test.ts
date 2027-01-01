// apps/api/test/unit/w5-respond-history.test.ts —— D6：重跑后清单 historyResponded 标记（FakeRepo）
import { describe, expect, it } from "vitest";
import { ReconDiffQueryDto } from "../../src/modules/recon/dto/recon.dto.js";
import { att, ts } from "./w4-recon-fixtures.js";
import { SUPPLIER_ID, makeReconService, run, type FakeReconRepo } from "./w4-recon-fake-repo.js";

const PERIOD = "2026-03";

function seed(repo: FakeReconRepo): void {
  repo.workerNames = { W1: { name: "张*", idLast4: "1234" }, W2: { name: "李*", idLast4: "5678" } };
  repo.items = [
    ts("t1", "W1", "2026-03-02", 16, 2000),
    ts("t2", "W1", "2026-03-03", 16, 2000),
    ts("t3", "W2", "2026-03-04", 8, 2000),
  ];
  repo.attendances = [
    att("W1", "2026-03-02", 16),
    att("W1", "2026-03-03", 8),
    att("W2", "2026-03-05", 8),
  ];
}

function query(over: Record<string, unknown> = {}) {
  return ReconDiffQueryDto.parse({ supplierId: SUPPLIER_ID, period: PERIOD, ...over });
}

describe("W5 差异清单 D6：historyResponded", () => {
  it("当前响应在新 run 仍 OPEN 且标 historyResponded；同键历史已响应为 true，其余 false", async () => {
    const { service, repo } = makeReconService();
    seed(repo);
    const first = await run(() => service.createRun({ supplierId: SUPPLIER_ID, period: PERIOD }));
    const firstList = await run(() => service.listDiffs(query()));
    expect(firstList.items.every((i) => !i.historyResponded)).toBe(true);
    expect(firstList.items.every((i) => i.respondedAt === null && i.respondRemark === null)).toBe(true);

    const accepted = firstList.items.find((i) => i.ruleCode === "R-01");
    const record = repo.diffs.find((e) => e.record.id === accepted?.diffId)?.record;
    expect(record).toBeDefined();
    if (record !== undefined) {
      record.status = "ACCEPTED";
      record.respondedAt = "2026-03-31T10:00:00.000Z";
      record.respondRemark = "已确认";
    }

    const second = await run(() => service.createRun({ supplierId: SUPPLIER_ID, period: PERIOD }));
    expect(second.runId).not.toBe(first.runId);
    const secondList = await run(() => service.listDiffs(query()));
    const back = secondList.items.find((i) => i.ruleCode === "R-01");
    expect(back).toMatchObject({ status: "OPEN", historyResponded: true });
    expect(secondList.items.filter((i) => i.historyResponded)).toHaveLength(1);
    expect((await run(() => service.listDiffs(query({ runId: first.runId })))).items.find((i) => i.ruleCode === "R-01"))
      .toMatchObject({ status: "ACCEPTED", respondedAt: "2026-03-31T10:00:00.000Z", respondRemark: "已确认", historyResponded: false });
  });
});
