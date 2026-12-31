import test from "node:test";
import assert from "node:assert/strict";
import { db } from "../src/server/db.js";

const originalFetch = globalThis.fetch;
const originalEnv = {
  SUPABASE_URL: process.env.SUPABASE_URL,
  SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY,
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
};

test("new Supabase secret key is sent only as apikey, not a bearer JWT", async () => {
  process.env.SUPABASE_URL = "https://db.test";
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test_value";
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  let headers: Headers | undefined;
  globalThis.fetch = async (_url: any, init: any) => {
    headers = new Headers(init.headers);
    return new Response("[]", { status: 200 });
  };
  await db("plans?select=id", undefined, "GET");
  assert.equal(headers?.get("apikey"), "sb_secret_test_value");
  assert.equal(headers?.has("authorization"), false);
});

test("legacy service_role JWT remains supported", async () => {
  process.env.SUPABASE_URL = "https://db.test";
  delete process.env.SUPABASE_SECRET_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "eyJlegacy-service-role";
  let headers: Headers | undefined;
  globalThis.fetch = async (_url: any, init: any) => {
    headers = new Headers(init.headers);
    return new Response("[]", { status: 200 });
  };
  await db("plans?select=id", undefined, "GET");
  assert.equal(headers?.get("apikey"), "eyJlegacy-service-role");
  assert.equal(headers?.get("authorization"), "Bearer eyJlegacy-service-role");
});

test.after(() => {
  globalThis.fetch = originalFetch;
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});
