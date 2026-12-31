// apps/api/src/adapters/realname/realname.port.ts
// 端口 2/7：实名核验（合规能力外包，不自建核验）。
// 依赖纪律 R4：本文件不得 import 任何 modules/*。
// PII 纪律：证件原文仅允许在适配器调用边缘瞬时存在，禁止落库、落日志、进异常与埋点；
// 业务侧只持有 HMAC 盲索引 blinding。

export const REALNAME_PORT = Symbol.for("wl.adapters.realname.RealNamePort");

export interface RealNameVerifyParams {
  readonly tenantId: string;
  readonly supplierId: string;
  readonly name: string;
  /** 瞬时明文，仅用于本次上游核验调用；调用结束即丢弃，禁止写入任何持久层。 */
  readonly idNo: string;
}

export interface BlindingRef {
  readonly blinding: string;
  readonly verified: boolean;
  readonly verifiedAt: Date;
}

export interface VerifyStatus {
  readonly verified: boolean;
  readonly verifiedAt: Date | null;
}

export interface RealNamePort {
  verify(params: RealNameVerifyParams): Promise<BlindingRef>;
  queryVerifyId(blinding: string): Promise<VerifyStatus>;
}
