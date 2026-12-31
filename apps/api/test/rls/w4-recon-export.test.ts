// apps/api/test/rls/w4-recon-export.test.ts —— W4 导出端到端（真实 PG）：200×12 CSV / PDF 6 页 / EXPORT:* 审计
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, assertRealPostgres, db, startServer, type TestServer } from "./helpers.js";
import {
  asRecord, auditRows, chainOk, PERIOD, postRun, setupRecon, tenantTx, type Ctx,
} from "./w4-recon-db.js";

const CSV_HEADER = "差异编号,规则,供应商,账期,工人,证件后 4 位,工作日期,申报工时（小时）,考勤工时（小时）,申报金额（元）,差异金额（元）,状态";

let server: TestServer | undefined;

beforeAll(async () => {
  await assertRealPostgres();
  server = await startServer();
});

afterAll(async () => {
  await server?.close();
  await db().$disconnect();
});

function base(): string {
  if (!server) throw new Error("SERVER_NOT_READY");
  return server.baseUrl;
}

/** 20 个工人 × 10 个工作日 = 200 条申报、无考勤 → 200 条 R-03 差异（每条 160.00 元）。 */
async function seed200(ctx: Ctx): Promise<void> {
  const workerIds: string[] = [];
  await tenantTx(ctx.tenantId, async (tx) => {
    const workers = Array.from({ length: 20 }, (_, i) => ({
      id: randomUUID(),
      tenant_id: ctx.tenantId,
      supplier_id: ctx.supplierId,
      pii_index: randomUUID(),
      name_masked: `工${String(i)}*`,
      id_last4: String(1000 + i),
    }));
    await tx.worker.createMany({ data: workers });
    workerIds.push(...workers.map((w) => w.id));
  });
  const items = [];
  for (const workerId of workerIds) {
    for (let day = 1; day <= 10; day += 1) {
      items.push({
        tenant_id: ctx.tenantId,
        worker_id: workerId,
        supplier_id: ctx.supplierId,
        period: PERIOD,
        work_date: new Date(`2026-03-${String(day).padStart(2, "0")}T00:00:00.000Z`),
        hours_half_step: 16,
        rate_cents: 2000n,
        amount_cents: 16000n,
      });
    }
  }
  await tenantTx(ctx.tenantId, (tx) => tx.timesheet_item.createMany({ data: items }));
}

async function download(path: string, token: string): Promise<{ status: number; type: string; disposition: string; body: Buffer }> {
  const res = await fetch(`${base()}${path}`, { headers: { authorization: `Bearer ${token}` } });
  return {
    status: res.status,
    type: res.headers.get("content-type") ?? "",
    disposition: res.headers.get("content-disposition") ?? "",
    body: Buffer.from(await res.arrayBuffer()),
  };
}

function assertCsvRows(lines: readonly string[]): void {
  expect(lines).toHaveLength(202);
  expect(lines[201]).toBe("");
  expect(lines[0]).toBe(CSV_HEADER);
  for (const line of lines.slice(1, 201)) {
    const cells = line.split(",");
    expect(cells).toHaveLength(12);
    expect(cells[1]).toBe("R-03 有申报无考勤");
    expect(cells[2]).toBe("比对供应商");
    expect(cells[3]).toBe(PERIOD);
    expect(cells[6]).toMatch(/^2026-03-(0[1-9]|10)$/);
    expect(cells[7]).toBe("8");
    expect(cells[8]).toBe("");
    expect(cells[9]).toBe("160.00");
    expect(cells[10]).toBe("160.00");
    expect(cells[11]).toBe("OPEN");
  }
}

describe("W4 200 行 CSV 导出（真实 PG）", () => {
  it("POST runs → 200 条 R-03；GET diffs/export：BOM、12 列、200 行、文件名与 EXPORT:* 审计", async () => {
    const ctx = await setupRecon();
    await seed200(ctx);
    const runRes = await postRun(base(), ctx);
    const runData = asRecord(runRes.json["data"]);
    const runId = String(runData["runId"]);
    expect(runData).toMatchObject({
      status: "SUCCEEDED", timesheetCount: 200, attendanceCount: 0, diffCount: 200,
      declaredTotalCents: 3200000, attendanceBaseTotalCents: 0, deltaNetCents: 3200000,
    });
    const summary = await api(base(), `/v1/recon/summary?supplierId=${ctx.supplierId}&period=${PERIOD}`, { token: ctx.token });
    expect(asRecord(summary.json["data"])).toMatchObject({ diffCount: 200, deltaNetCents: 3200000, balanced: true });

    const csv = await download(`/v1/recon/diffs/export?supplierId=${ctx.supplierId}&period=${PERIOD}`, ctx.token);
    expect(csv.status).toBe(200);
    expect(csv.type).toContain("text/csv");
    expect(csv.disposition).toContain(`recon-diffs-${PERIOD}-${runId.slice(0, 8)}.csv`);
    const text = csv.body.toString("utf8");
    expect(text.charCodeAt(0)).toBe(0xfeff);
    assertCsvRows(text.slice(1).split("\r\n"));

    const audits = await auditRows(ctx);
    const exportRows = audits.filter((r) => r.action === "EXPORT:ReconController.exportDiffs");
    expect(exportRows).toHaveLength(1);
    expect(exportRows[0]).toMatchObject({ resource_type: "ReconController" });
    expect(exportRows[0]?.resource_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(exportRows[0]?.payload_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(audits.some((r) => r.action === "POST:ReconController.createRun")).toBe(true);
    expect(await chainOk(ctx.tenantId)).toBe(true);
  });
});

describe("W4 PDF 报告导出（真实 PG）", () => {
  it("GET runs/:runId/report.pdf：6 页、%PDF 头、文件名与 reportPdf 审计；未知 run 404 不写审计", async () => {
    const ctx = await setupRecon();
    await seed200(ctx);
    const runId = String(asRecord((await postRun(base(), ctx)).json["data"])["runId"]);
    const pdf = await download(`/v1/recon/runs/${runId}/report.pdf`, ctx.token);
    expect(pdf.status).toBe(200);
    expect(pdf.type).toContain("application/pdf");
    expect(pdf.disposition).toContain(`recon-report-${PERIOD}-${runId.slice(0, 8)}.pdf`);
    expect(pdf.body.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    const raw = pdf.body.toString("latin1");
    expect(raw.trimEnd().endsWith("%%EOF")).toBe(true);
    expect((raw.match(/\/Type\s*\/Page\b/g) ?? []).length).toBe(6);

    const missing = await download(`/v1/recon/runs/${randomUUID()}/report.pdf`, ctx.token);
    expect(missing.status).toBe(404);
    const audits = await auditRows(ctx);
    const exportRows = audits.filter((r) => r.action === "EXPORT:ReconController.reportPdf");
    expect(exportRows).toHaveLength(1);
    expect(exportRows[0]).toMatchObject({ resource_type: "ReconController" });
    expect(exportRows[0]?.resource_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await chainOk(ctx.tenantId)).toBe(true);
  });
});
