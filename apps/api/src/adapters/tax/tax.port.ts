// apps/api/src/adapters/tax/tax.port.ts
// 端口 7/7：【涉税边界端口】净额服务收入数据最小必要交付（持牌财税外包方）。
// 依赖纪律 R4：本文件不得 import 任何 modules/*。
//
// 合规边界（V2.0 承重墙，不得扩展）：
// - 本端口仅把已确认的四类净额服务收入按账期交付外部财税服务商，并取得交付回执；
// - 不在本系统内计算税额、生成申报表、代扣代缴或保存税务凭证原文；
// - 仅允许净额收入字段，禁止携带个人身份、结算明细或资金划转指令；
// - category / payerType 字面量须与 schema.prisma 的 BillingCategory / PayerType 保持同步。

export const TAX_COMPLIANCE_PORT = Symbol.for("wl.adapters.tax.TaxCompliancePort");

export type NetRevenueCategory =
  | "SAAS_SUBSCRIPTION"
  | "RPO_SERVICE_FEE"
  | "TXN_DATA_FEE"
  | "PERSONAL_TOOL_FEE";

export type NetPayerType = "FACTORY" | "INDIVIDUAL";

export interface TaxExportLine {
  readonly category: NetRevenueCategory;
  readonly payerType: NetPayerType;
  /** 整数「分」，与 billing_ledger.amount_cents 一致。 */
  readonly amountCents: bigint;
  readonly occurredAt: Date;
  readonly invoiceRef?: string;
}

export interface TaxExportBatch {
  readonly batchId: string;
  readonly tenantId: string;
  readonly period: string; // YYYY-MM
  readonly lines: readonly TaxExportLine[];
  readonly totalCents: bigint;
  readonly generatedAt: Date;
}

export type TaxReceiptStatus = "ACCEPTED" | "PROCESSING" | "REJECTED";

export interface TaxReceipt {
  readonly receiptId: string;
  readonly status: TaxReceiptStatus;
  readonly acceptedAt: Date | null;
}

export interface TaxCompliancePort {
  /** 交付最小必要数据包；只允许四类净额收入与两类付款方。 */
  deliverNetRevenueBatch(batch: TaxExportBatch): Promise<TaxReceipt>;
  /** 按批次号查回执；不存在返回 null。 */
  queryReceipt(batchId: string): Promise<TaxReceipt | null>;
}
