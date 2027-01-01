// apps/api/test/unit/w5-entry-service.test.ts —— 逐日申报编排（FakeRepo）：建档/匹配/幂等/口径
import { describe, expect, it } from "vitest";
import {
  SUPPLIER_ID,
  SUPPLIER_PERMS,
  TENANT_ID,
  USER_ID,
  caught,
  makeEntryService,
  runAs,
  type FakeItem,
} from "./w5-entry-fixtures.js";

const BASE = {
  workDate: "2026-01-05",
  worker: { name: "张三", idLast4: "1234" },
  hoursHalfStep: 16,
  rateCents: 2000,
};

function itemOf(repo: { items: FakeItem[] }): FakeItem {
  expect(repo.items).toHaveLength(1);
  return repo.items[0] as FakeItem;
}

describe("W5 逐日申报（create）", () => {
  it("盲索引未命中 → 自动建档 + 落库；金额 = 单价 × 步长 / 2；period 由日期推导", async () => {
    const { service, repo } = makeEntryService();
    const result = (await runAs(SUPPLIER_PERMS, () => service.create(BASE, SUPPLIER_ID))) as {
      ok: boolean;
      data: Record<string, unknown>;
    };
    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({
      amountCents: 16000, // 2000 分 × 16 步 / 2
      workDate: "2026-01-05",
      period: "2026-01",
      duplicate: false,
    });
    expect(repo.createdWorkers).toHaveLength(1);
    expect(repo.createdWorkers[0]).toMatchObject({ tenantId: TENANT_ID, supplierId: SUPPLIER_ID, idLast4: "1234" });
    const item = itemOf(repo);
    expect(item).toMatchObject({
      workerId: result.data["workerId"],
      supplierId: SUPPLIER_ID,
      period: "2026-01",
      hoursHalfStep: 16,
      rateCents: 2000,
      amountCents: 16000,
      createdBy: USER_ID,
      sourceImportId: null,
    });
  });

  it("已建档工人按盲索引命中 → 不重复建档；无身份证按姓名掩码唯一命中", async () => {
    const { service, repo } = makeEntryService();
    const first = (await runAs(SUPPLIER_PERMS, () => service.create(BASE, SUPPLIER_ID))) as {
      data: Record<string, unknown>;
    };
    const again = (await runAs(SUPPLIER_PERMS, () =>
      service.create({ ...BASE, workDate: "2026-01-06" }, SUPPLIER_ID),
    )) as { data: Record<string, unknown> };
    expect(again.data["workerId"]).toBe(first.data["workerId"]);
    expect(repo.createdWorkers).toHaveLength(1);

    const nameOnly = (await runAs(SUPPLIER_PERMS, () =>
      service.create({ ...BASE, workDate: "2026-01-07", worker: { name: "张三" } }, SUPPLIER_ID),
    )) as { data: Record<string, unknown> };
    expect(nameOnly.data["workerId"]).toBe(first.data["workerId"]);
    expect(repo.items).toHaveLength(3);
  });
});

describe("W5 逐日申报（幂等）", () => {
  it("同 (worker, work_date) 重复提交 → 200 DUPLICATE_ENTRY 返回既有行，不落新条目", async () => {
    const { service, repo } = makeEntryService();
    const first = (await runAs(SUPPLIER_PERMS, () => service.create(BASE, SUPPLIER_ID))) as {
      data: Record<string, unknown>;
    };
    const dup = (await runAs(SUPPLIER_PERMS, () => service.create(BASE, SUPPLIER_ID))) as {
      ok: boolean;
      code?: string;
      detail?: Record<string, unknown>;
    };
    expect(dup.ok).toBe(false);
    expect(dup.code).toBe("DUPLICATE_ENTRY");
    expect(dup.detail).toMatchObject({
      itemId: first.data["itemId"],
      workerId: first.data["workerId"],
      amountCents: 16000,
      workDate: "2026-01-05",
      duplicate: true,
    });
    expect(repo.items).toHaveLength(1);
  });
});

describe("W5 逐日申报（校验与口径）", () => {
  it("无身份证姓名未命中 → 422 WORKER_UNRESOLVED；多名同名 → 422 WORKER_AMBIGUOUS", async () => {
    const { service, repo } = makeEntryService();
    const unresolved = await caught(
      runAs(SUPPLIER_PERMS, () => service.create({ ...BASE, worker: { name: "王五" } }, SUPPLIER_ID)),
    );
    expect(unresolved.code).toBe("VALIDATION_FAILED");
    expect(unresolved.httpStatus).toBe(422);
    expect(unresolved.detail).toMatchObject({ reason: "WORKER_UNRESOLVED" });

    repo.workers.push(
      { id: "w1", pii_index: "a", name_masked: "王*", id_last4: "1111" },
      { id: "w2", pii_index: "b", name_masked: "王*", id_last4: "2222" },
    );
    const ambiguous = await caught(
      runAs(SUPPLIER_PERMS, () => service.create({ ...BASE, worker: { name: "王五" } }, SUPPLIER_ID)),
    );
    expect(ambiguous.detail).toMatchObject({ reason: "WORKER_AMBIGUOUS" });
    expect(repo.items).toHaveLength(0);
  });

  it("非法日历日 → 422 DATE_INVALID；供应商不存在 → 404", async () => {
    const { service, repo } = makeEntryService();
    const badDate = await caught(
      runAs(SUPPLIER_PERMS, () => service.create({ ...BASE, workDate: "2026-02-30" }, SUPPLIER_ID)),
    );
    expect(badDate.detail).toMatchObject({ reason: "DATE_INVALID" });

    repo.supplierOk = false;
    const missing = await caught(runAs(SUPPLIER_PERMS, () => service.create(BASE, SUPPLIER_ID)));
    expect(missing.code).toBe("RESOURCE_NOT_FOUND");
    expect(missing.httpStatus).toBe(404);
    expect(repo.items).toHaveLength(0);
  });

  it("金额走 Money 银行家舍入口径：奇数步长不产生半分误差", async () => {
    const { service, repo } = makeEntryService();
    const result = (await runAs(SUPPLIER_PERMS, () =>
      service.create({ ...BASE, hoursHalfStep: 15 }, SUPPLIER_ID),
    )) as { data: Record<string, unknown> };
    // 2000 分 × 15 / 2 = 15000 分（整数）
    expect(result.data["amountCents"]).toBe(15000);
    expect(itemOf(repo).amountCents).toBe(15000);
  });
});
