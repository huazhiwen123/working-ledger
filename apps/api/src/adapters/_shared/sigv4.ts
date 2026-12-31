// apps/api/src/adapters/_shared/sigv4.ts
// S3 兼容 SigV4 签名（SeaweedFS / 云 COS / OSS 共用，禁止把密钥写进签名 URL）。
import { createHash, createHmac } from "node:crypto";

export interface SigV4Config {
  readonly endpoint: string; // https://host:port
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly bucket: string;
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

function sha256Hex(data: string): string {
  return createHash("sha256").update(data).digest("hex");
}

function encodePath(path: string): string {
  return path
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function encodeQuery(params: Readonly<Record<string, string>>): string {
  return Object.keys(params)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k] ?? "")}`)
    .join("&");
}

function scope(amzDate: string, region: string, service: string): string {
  return `${amzDate.slice(0, 8)}/${region}/${service}/aws4_request`;
}

function signingKey(config: SigV4Config, amzDate: string, service: string): Buffer {
  const dateStamp = amzDate.slice(0, 8);
  return hmac(
    hmac(hmac(hmac(`AWS4${config.secretAccessKey}`, dateStamp), config.region), service),
    "aws4_request",
  );
}

function canonicalUri(config: SigV4Config, key: string): string {
  const cleanKey = key.replace(/^\/+/, "");
  return encodePath(`/${config.bucket}/${cleanKey}`);
}

function hostOf(endpoint: string): string {
  const url = new URL(endpoint);
  return url.host;
}

export function objectUrl(config: SigV4Config, key: string): string {
  return `${config.endpoint}${canonicalUri(config, key)}`;
}

export function signHeaders(params: {
  readonly config: SigV4Config;
  readonly method: "PUT" | "DELETE" | "GET";
  readonly key: string;
  readonly payloadSha256: string;
  readonly now?: Date;
}): Record<string, string> {
  const amzDate = (params.now ?? new Date())
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
  const host = hostOf(params.config.endpoint);
  const uri = canonicalUri(params.config, params.key);
  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${params.payloadSha256}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = [
    params.method,
    uri,
    "",
    canonicalHeaders,
    signedHeaders,
    params.payloadSha256,
  ].join("\n");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope(amzDate, params.config.region, "s3"),
    sha256Hex(canonicalRequest),
  ].join("\n");
  const signature = hmac(signingKey(params.config, amzDate, "s3"), stringToSign).toString("hex");
  const credential = `${params.config.accessKeyId}/${scope(amzDate, params.config.region, "s3")}`;
  return {
    host,
    "x-amz-date": amzDate,
    "x-amz-content-sha256": params.payloadSha256,
    Authorization: `AWS4-HMAC-SHA256 Credential=${credential}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

export function presignGetUrl(params: {
  readonly config: SigV4Config;
  readonly key: string;
  readonly ttlSeconds: number;
  readonly now?: Date;
}): string {
  const amzDate = (params.now ?? new Date())
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
  const host = hostOf(params.config.endpoint);
  const query: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${params.config.accessKeyId}/${scope(amzDate, params.config.region, "s3")}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(params.ttlSeconds),
    "X-Amz-SignedHeaders": "host",
  };
  const canonicalQuery = encodeQuery(query);
  const canonicalRequest = [
    "GET",
    canonicalUri(params.config, params.key),
    canonicalQuery,
    `host:${host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope(amzDate, params.config.region, "s3"),
    sha256Hex(canonicalRequest),
  ].join("\n");
  const signature = hmac(signingKey(params.config, amzDate, "s3"), stringToSign).toString("hex");
  return `${objectUrl(params.config, params.key)}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}
