// apps/api/src/adapters/tax/vendor.fake.ts
// 端口 7 Fake：内存批次存档与回执；仅四类净额收入与两类付款方可入，不连外网。
import { AdapterError } from "../_shared/errors.js";
import type { TaxCompliancePort, TaxExportBatch, TaxReceipt, TaxReceiptStatus } from "./tax.port.js";

export class TaxVendorFake implements TaxCompliancePort {
  private readonly batches = new Map<string, TaxExportBatch>();
  private readonly receipts = new Map<string, TaxReceipt>();

  async deliverNetRevenueBatch(batch: TaxExportBatch): Promise<TaxReceipt> {
    await Promise.resolve();
    const allowed = new Set(["SAAS_SUBSCRIPTION", "RPO_SERVICE_FEE", "TXN_DATA_FEE", "PERSONAL_TOOL_FEE"]);
    const payers = new Set(["FACTORY", "INDIVIDUAL"]);
    for (const line of batch.lines) {
      if (!allowed.has(line.category) || !payers.has(line.payerType)) {
        throw new AdapterError("VALIDATION_FAILED", "NON_NET_ITEM_FORBIDDEN");
      }
    }
    this.batches.set(batch.batchId, batch);
    const receipt: TaxReceipt = {
      receiptId: `fake-receipt-${batch.batchId}`,
      status: "ACCEPTED",
      acceptedAt: new Date(),
    };
    this.receipts.set(batch.batchId, receipt);
    return receipt;
  }

  async queryReceipt(batchId: string): Promise<TaxReceipt | null> {
    await Promise.resolve();
    return this.receipts.get(batchId) ?? null;
  }

  listBatches(): readonly TaxExportBatch[] {
    return [...this.batches.values()];
  }

  setReceiptStatus(batchId: string, status: TaxReceiptStatus): void {
    const current = this.receipts.get(batchId);
    if (current !== undefined) this.receipts.set(batchId, { ...current, status });
  }
}
