// apps/api/src/adapters/_shared/crypto.ts
// 适配器共享验签与解密工具（密钥一律来自配置，禁止硬编码）。
import {
  createDecipheriv,
  createHash,
  createHmac,
  createSign,
  createVerify,
  timingSafeEqual,
} from "node:crypto";
import { AdapterError } from "./errors.js";

export function sha256Hex(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export function hmacSha256Hex(secret: string, data: string | Buffer): string {
  return createHmac("sha256", secret).update(data).digest("hex");
}

export function verifyHmacSha256(
  secret: string,
  data: string | Buffer,
  signatureHex: string,
): boolean {
  const expected = Buffer.from(hmacSha256Hex(secret, data), "hex");
  const actual = Buffer.from(signatureHex, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function signRsaSha256(privateKeyPem: string, signingString: string): string {
  const signer = createSign("RSA-SHA256");
  signer.update(signingString);
  return signer.sign(privateKeyPem, "base64");
}

export function verifyRsaSha256(
  publicKeyPem: string,
  signingString: string,
  signatureBase64: string,
): boolean {
  const verifier = createVerify("RSA-SHA256");
  verifier.update(signingString);
  return verifier.verify(publicKeyPem, signatureBase64, "base64");
}

export function decryptAesGcm(params: {
  readonly keyHex: string;
  readonly nonce: string;
  readonly ciphertext: string;
  readonly tag: string;
  readonly aad?: string | undefined;
}): string {
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      Buffer.from(params.keyHex, "hex"),
      Buffer.from(params.nonce, "base64"),
    );
    decipher.setAuthTag(Buffer.from(params.tag, "base64"));
    if (params.aad !== undefined) decipher.setAAD(Buffer.from(params.aad, "utf8"));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(params.ciphertext, "base64")),
      decipher.final(),
    ]);
    return plain.toString("utf8");
  } catch {
    throw new AdapterError("VALIDATION_FAILED", "DECRYPT_FAILED");
  }
}
