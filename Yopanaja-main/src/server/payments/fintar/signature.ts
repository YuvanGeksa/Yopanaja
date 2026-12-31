import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyFintarSignatureV1WithSecrets(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secrets: readonly string[],
  nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = 300,
): boolean {
  if (!signatureHeader || secrets.length === 0 || secrets.some((secret) => !secret)) return false;

  const parts = signatureHeader.split(",").map((part) => part.trim());
  const timestampPart = parts.find((part) => part.startsWith("t="));
  const timestamp = timestampPart ? Number(timestampPart.slice(2)) : NaN;
  if (!Number.isInteger(timestamp) || Math.abs(nowSeconds - timestamp) > toleranceSeconds) return false;

  const suppliedSignatures = parts
    .filter((part) => part.startsWith("v1="))
    .map((part) => part.slice(3))
    .filter((hex) => /^[0-9a-f]{64}$/i.test(hex))
    .map((hex) => Buffer.from(hex, "hex"));
  if (suppliedSignatures.length === 0) return false;

  // During secret rotation the provider may send more than one v1 signature.
  // Check every supplied signature against every configured active secret.
  let matched = false;
  for (const secret of secrets) {
    const expected = createHmac("sha256", secret)
      .update(`${timestamp}.`)
      .update(rawBody)
      .digest();
    for (const supplied of suppliedSignatures) {
      if (supplied.length === expected.length && timingSafeEqual(supplied, expected)) matched = true;
    }
  }
  return matched;
}

export function verifyFintarSignatureV1(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = 300,
): boolean {
  return verifyFintarSignatureV1WithSecrets(rawBody, signatureHeader, [secret], nowSeconds, toleranceSeconds);
}
