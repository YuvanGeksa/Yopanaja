import test from "node:test";
import assert from "node:assert/strict";
import { enforceRateLimit } from "../src/server/rate-limit.js";

Object.assign(process.env, {
  SUPABASE_URL: "https://db.test",
  SUPABASE_SERVICE_ROLE_KEY: "eyJlegacy-service-role",
  RATE_LIMIT_SALT: "0123456789abcdef0123456789abcdef",
});

test("database rate limit rejects excess attempts and sets Retry-After", async () => {
  globalThis.fetch = async () => Response.json([{ allowed: false, retry_after_seconds: 42 }]);
  const headers: Record<string, string> = {};
  let status = 0, payload: any;
  const res: any = {
    setHeader(key: string, value: string) { headers[key] = value; },
    status(code: number) { status = code; return res; },
    json(value: any) { payload = value; return res; },
  };
  const allowed = await enforceRateLimit({ headers: { "x-real-ip": "192.0.2.15" } }, res, "test", 1, 60);
  assert.equal(allowed, false);
  assert.equal(status, 429);
  assert.equal(headers["Retry-After"], "42");
  assert.match(payload.error, /Terlalu banyak/);
});

test("rate limit fails closed if the required salt is missing", async () => {
  delete process.env.RATE_LIMIT_SALT;
  await assert.rejects(() => enforceRateLimit({ headers: {} }, {}, "test", 1, 60), /RATE_LIMIT_SALT/);
  process.env.RATE_LIMIT_SALT = "0123456789abcdef0123456789abcdef";
});
