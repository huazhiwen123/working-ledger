# ADR 0008：对象存储选型（SeaweedFS 自建 vs 腾讯云 COS）

- 状态：**建议采纳 SeaweedFS 为默认、COS 为备选**（待技术 + 法务签字确认，W0 留证项）
- 决策人：技术负责人 / 法务（待签）
- 关联：AGENTS.md 第 7 节、`docs/端口接口清单.md` 端口 4、`docs/12周验收表.md` W0 第 4 项
- 日期：2026-12-31

## 背景

平台需要私有对象存储保存导入原始表、差异报告 PDF、争议证据等敏感文件，硬约束：

1. 私有桶禁止匿名访问；签名 URL TTL ≤600 秒（超限直接拒绝，代码已强制）。
2. 换存储只改 `apps/api/src/adapters/storage/` 一个实现，业务代码不动（表 8-1 R3）。
3. 不押注 MinIO（许可与运维风险），候选为 **SeaweedFS（自建）** 与 **腾讯云 COS**。
4. IT 月成本红线 ≤800 元（报告第 9 章），客户数据境内存储。

## 方案对比

| 维度 | SeaweedFS（自建，当前默认实现） | 腾讯云 COS（云服务，备选） |
|---|---|---|
| 许可/协议 | 开源，**Apache-2.0**（可商用、可修改、无 copyleft） | 商业云服务，按腾讯云服务协议与计费规则使用（非开源许可） |
| 部署 | 随 `infra/docker-compose.yml` 起 1 容器（`chrislusf/seaweedfs`），数据卷本地 | 无需自建，开通即用 |
| 接口 | S3 兼容，已有 `seaweedfs.real.ts`（SigV4 签名） | 提供 XML/S3 兼容 API；需新增 `cos.real.ts` 或复用 S3 适配 |
| 成本（参考） | 仅服务器磁盘与运维；现有单机内网无增量月费 | 广州标准存储刊例价 **0.118 元/GB/月**；低频 0.08；外网下行流量 0.5 元/GB；请求 0.01 元/万次；新用户 6 个月免费额度（50GB 个人 / 1TB 企业，仅抵扣标准存储容量） |
| 数据主权/合规 | 数据在本机/自有服务器，出境风险低 | 境内地域可选（广州/上海/北京等），需企业实名与合规配置 |
| 运维风险 | 单机单点，需备份（W12 备份演练覆盖）；扩容需规划 | 云厂商 SLA，免运维；需防误配公有读与密钥泄露 |
| 替换成本 | 已在仓库落地，1 个实现文件 | 新增 1 个 `*.real.ts`，端口与业务零改动 |

> 价格来源：腾讯云 COS 产品定价页（https://buy.cloud.tencent.com/price/cos）与计费文档（https://cloud.tencent.com/document/product/436/30747），2026-12-31 查询的刊例价；实际采购前须以控制台/商务报价截图留证。

## 决策

- **默认采用 SeaweedFS（Apache-2.0）**：满足私有桶 + 签名 URL ≤600 秒、零增量月费、数据不出自有服务器；Compose 已按此落地。
- **保留云 COS 为备选**：当客户要求云托管、或单机存储/备份能力不足时，仅新增/替换 `apps/api/src/adapters/storage/` 一个 `*.real.ts`，端口契约不变。
- 上线前若切 COS：须完成企业实名、私有 ACL、子账号最小权限、密钥入 secrets（禁止明文入 Compose）、签名 URL TTL 仍 ≤600 秒的回归测试。

## 影响面

- 端口：`StoragePort`（`putPrivate` / `getSignedUrl` / `delete`）不变；仅 `apps/api/src/adapters/storage/*.real.ts`。
- 配置：`infra/.env.prod.example` 的 `S3_*` 项；`infra/docker-compose.yml` 的 `storage` 服务。
- 合规：`THIRD_PARTY_NOTICES.md` 记录依赖许可；本 ADR 作为许可与选型留证，**仍需法务书面确认**。

## 待补留证

- [ ] 法务对 SeaweedFS Apache-2.0 许可文本的书面确认（或 COS 服务条款确认）
- [ ] 若选 COS：腾讯云账号报价/资源包价格截图（财务/运营）
- [ ] 技术负责人签字确认选型结论
