// apps/api/src/adapters/settlement/settlement.port.ts
// 端口 6/7：【发薪边界端口】工厂侧结算完成凭证只读核验（合规外包对接）。
// 依赖纪律 R4：本文件不得 import 任何 modules/*。
//
// 合规边界（V2.0 承重墙，不得扩展）：
// - 本端口只读取工厂/合规外包方回传的「汇总级结算完成凭证」，用于账期核对与争议佐证；
// - 不提供任何资金划转、付款指令、个人结算明细同步能力；
// - 凭证只含人数与合计金额（整数分）+ sha256 摘要，禁止出现个人级金额与身份数据；
// - 若业务提出资金划转需求，须先回到合规层重新裁定，不得在本端口追加方法。

export const SETTLEMENT_EVIDENCE_PORT = Symbol.for(
  "wl.adapters.settlement.SettlementEvidencePort",
);

export interface SettlementEvidenceQuery {
  readonly tenantId: string;
  readonly period: string; // YYYY-MM
  readonly supplierId: string;
}

export interface SettlementEvidence {
  readonly evidenceId: string;
  readonly tenantId: string;
  readonly period: string;
  readonly supplierId: string;
  readonly confirmedHeadcount: number;
  /** 汇总级结算总额，整数「分」；不含任何个人明细。 */
  readonly confirmedAmountCents: bigint;
  readonly settledAt: Date;
  /** 凭证原文 sha256 摘要，用于链上核验，不含 PII。 */
  readonly digest: string;
}

export interface SettlementEvidencePort {
  /** 只读查询；凭证不存在返回 null，不抛错、不写入本系统表。 */
  fetchEvidence(params: SettlementEvidenceQuery): Promise<SettlementEvidence | null>;
  /** 核验外包方回传摘要与已存摘要是否一致。 */
  verifyDigest(evidenceId: string, digest: string): Promise<boolean>;
}
