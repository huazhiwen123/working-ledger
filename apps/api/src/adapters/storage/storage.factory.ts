// apps/api/src/adapters/storage/storage.factory.ts
// 按环境选对象存储端口实现：本地/测试/未配密钥用 fake（内存私有桶），prod 用 SeaweedFS real。
// 依赖纪律 R4：只依赖 adapters 自身，不 import modules/*。
import { SeaweedFsFake } from "./seaweedfs.fake.js";
import { SeaweedFsReal } from "./seaweedfs.real.js";
import type { StoragePort } from "./storage.port.js";

export function createStoragePort(env: NodeJS.ProcessEnv = process.env): StoragePort {
  const accessKeyId = env.S3_ACCESS_KEY;
  const secretAccessKey = env.S3_SECRET_KEY;
  if (env.NODE_ENV !== "prod" || !accessKeyId || !secretAccessKey) return new SeaweedFsFake();
  return new SeaweedFsReal({
    endpoint: env.S3_ENDPOINT ?? "",
    bucket: env.S3_BUCKET_PRIVATE ?? "",
    region: env.S3_REGION ?? "us-east-1",
    accessKeyId,
    secretAccessKey,
  });
}
