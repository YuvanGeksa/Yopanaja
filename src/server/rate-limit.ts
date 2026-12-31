import { createHash } from "node:crypto";
import { db } from "./db.js";

type RateLimitResult = { allowed: boolean; retry_after_seconds: number };

function requestAddress(req: any): string {
  const realIp = req.headers?.["x-real-ip"];
  if (typeof realIp === "string" && realIp.trim()) return realIp.trim();
  const forwarded = req.headers?.["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) return forwarded.split(",")[0].trim();
  return req.socket?.remoteAddress ?? "unknown";
}

/** Shared, database-backed rate limiting suitable for serverless instances. */
export async function enforceRateLimit(
  req: any,
  res: any,
  bucket: string,
  maxRequests: number,
  windowSeconds: number,
): Promise<boolean> {
  const address = requestAddress(req);
  const salt = process.env.RATE_LIMIT_SALT;
  if (!salt || salt.length < 32) throw new Error("RATE_LIMIT_SALT must contain at least 32 characters.");
  const keyHash = createHash("sha256").update(`${salt}:${bucket}:${address}`).digest("hex");
  const [result] = await db<RateLimitResult[]>("rpc/consume_rate_limit", {
    p_key_hash: keyHash,
    p_limit: maxRequests,
    p_window_seconds: windowSeconds,
  });

  if (!result?.allowed) {
    res.setHeader?.("Retry-After", String(Math.max(1, result?.retry_after_seconds ?? windowSeconds)));
    res.status(429).json({ error: "Terlalu banyak percobaan. Coba lagi sebentar." });
    return false;
  }
  return true;
}
