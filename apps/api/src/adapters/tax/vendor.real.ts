// apps/api/src/adapters/tax/vendor.real.ts
// 端口 7 真实实现：【涉税边界】仅向持牌财税外包方交付最小必要净额收入数据包。
// 禁止在本系统内计算税额、生成申报表或代扣代缴；禁止携带身份与结算明细。
import { AdapterError, isRecord } from "../_shared/errors.js";
import { parseHttpJson, requestHttp, retryWithBackoff } from "../_shared/http.js";
import type { TaxCompliancePort, TaxExportBatch, TaxReceipt, TaxReceiptStatus } from "./tax.port.js";

export interface TaxVendorConfig {
  readonly endpoint: string;
  readonly apiKey: string;
  readonly timeoutMs?: number;
}

const ALLOWED_CATEGORIES = new Set<string>([
  "SAAS_SUBSCRIPTION",
  "RPO_SERVICE_FEE",
  "TXN_DATA_FEE",
  "PERSONAL_TOOL_FEE",
]);
const ALLOWED_PAYERS = new Set<string>(["FACTORY", "INDIVIDUAL"]);

function assertBatch(batch: TaxExportBatch): void {
  let sum = 0n;
  for (const line of batch.lines) {
    if (!ALLOWED_CATEGORIES.has(line.category)) {
      throw new AdapterError("VALIDATION_FAILED", "NON_NET_ITEM_FORBIDDEN");
    }
    if (!ALLOWED_PAYERS.has(line.payerType)) {
      throw new AdapterError("VALIDATION_FAILED", "PAYER_TYPE_FORBIDDEN");
    }
    if (typeof line.amountCents !== "bigint" || line.amountCents < 0n) {
      throw new AdapterError("VALIDATION_FAILED", "VALIDATION_FAILED");
    }
    sum += line.amountCents;
  }
  if (sum !== batch.totalCents) throw new AdapterError("VALIDATION_FAILED", "BATCH_TOTAL_MISMATCH");
}

function toPayload(batch: TaxExportBatch): string {
  return JSON.stringify({
    batch_id: batch.batchId,
    tenant_id: batch.tenantId,
    period: batch.period,
    generated_at: batch.generatedAt.toISOString(),
    total_cents: batch.totalCents.toString(),
    lines: batch.lines.map((line) => ({
      category: line.category,
      payer_type: line.payerType,
      amount_cents: line.amountCents.toString(),
      occurred_at: line.occurredAt.toISOString(),
      invoice_ref: line.invoiceRef,
    })),
  });
}

function parseReceipt(body: Record<string, unknown>): TaxReceipt {
  const receiptId = body["receipt_id"];
  const status = body["status"];
  const acceptedAt = body["accepted_at"];
  const validStatus: TaxReceiptStatus =
    status === "ACCEPTED" || status === "PROCESSING" || status === "REJECTED" ? status : "PROCESSING";
  return {
    receiptId: typeof receiptId === "string" ? receiptId : "unknown",
    status: validStatus,
    acceptedAt: typeof acceptedAt === "string" ? new Date(acceptedAt) : null,
  };
}

export class TaxVendorReal implements TaxCompliancePort {
  constructor(private readonly config: TaxVendorConfig) {}

  async deliverNetRevenueBatch(batch: TaxExportBatch): Promise<TaxReceipt> {
    assertBatch(batch);
    const result = await retryWithBackoff(() =>
      requestHttp({
        url: `${this.config.endpoint}/v1/net-revenue/batches`,
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Api-Key": this.config.apiKey },
        body: toPayload(batch),
        timeoutMs: this.config.timeoutMs,
      }),
    );
    return parseReceipt(parseHttpJson(result));
  }

  async queryReceipt(batchId: string): Promise<TaxReceipt | null> {
    const result = await retryWithBackoff(() =>
      requestHttp({
        url: `${this.config.endpoint}/v1/net-revenue/batches/${encodeURIComponent(batchId)}/receipt`,
        method: "GET",
        headers: { "X-Api-Key": this.config.apiKey },
        timeoutMs: this.config.timeoutMs,
      }),
    );
    if (result.status === 404) return null;
    const json = parseHttpJson(result);
    if (!isRecord(json)) return null;
    return parseReceipt(json);
  }
}
