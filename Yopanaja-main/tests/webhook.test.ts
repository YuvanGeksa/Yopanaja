import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import handler from "../api/webhooks/fintar.js";
import { verifyFintarSignatureV1WithSecrets } from "../src/server/payments/fintar/signature.js";

Object.assign(process.env, {
  FINTAR_WEBHOOK_SECRET: "test-signing-secret",
  SUPABASE_URL: "https://db.test",
  SUPABASE_SERVICE_ROLE_KEY: "server-only",
});

let rpcCalls = 0;
globalThis.fetch = async (_url: any) => {
  rpcCalls += 1;
  return Response.json("applied");
};

const paymentEvent = {
  id: "evt_01HZZTEST",
  type: "payment.paid",
  livemode: false,
  data: {
    payment_request_id: "payreq_test_123",
    external_id: "00000000-0000-4000-8000-000000000000",
    amount: 1000,
    currency: "IDR",
    fee: 0,
    net: 1000,
  },
};

async function call(options: { age?: number; tamper?: boolean; event?: unknown; headerId?: string; bodyOverride?: string } = {}) {
  const body = options.bodyOverride ?? JSON.stringify(options.event ?? paymentEvent);
  const timestamp = Math.floor(Date.now() / 1000) - (options.age ?? 0);
  const signature = createHmac("sha256", "test-signing-secret").update(`${timestamp}.${body}`).digest("hex");
  const req: any = {
    method: "POST",
    headers: {
      "fintar-signature-v1": `t=${timestamp},v1=${signature}`,
      ...(options.headerId ? { "fintar-event-id": options.headerId } : {}),
    },
    async *[Symbol.asyncIterator]() { yield Buffer.from(options.tamper ? `${body} ` : body); },
  };
  const res: any = { statusCode: 0, headers: {}, setHeader(k: string, v: string) { this.headers[k] = v; }, end(value: string) { this.body = value; } };
  await handler(req, res);
  return res;
}

test("valid signed event reaches the atomic database function", async () => {
  rpcCalls = 0;
  const response = await call({ headerId: paymentEvent.id });
  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).result, "applied");
  assert.equal(rpcCalls, 1);
});

test("tampered body, old timestamp, and mismatched event header are rejected", async () => {
  rpcCalls = 0;
  assert.equal((await call({ tamper: true })).statusCode, 401);
  assert.equal((await call({ age: 600 })).statusCode, 401);
  assert.equal((await call({ headerId: "evt_other" })).statusCode, 400);
  assert.equal(rpcCalls, 0);
});

test("invalid payload is rejected before database access", async () => {
  rpcCalls = 0;
  const invalid = { ...paymentEvent, data: { ...paymentEvent.data, currency: "USD" } };
  assert.equal((await call({ event: invalid })).statusCode, 400);
  assert.equal(rpcCalls, 0);
});

test("authenticated unknown events are acknowledged without database work", async () => {
  rpcCalls = 0;
  assert.equal((await call({ event: { ...paymentEvent, type: "payment.updated" } })).statusCode, 200);
  assert.equal(rpcCalls, 0);
});

test("non-POST methods are rejected", async () => {
  const req: any = { method: "GET", headers: {} };
  const res: any = { statusCode: 0, setHeader() {}, end() {} };
  await handler(req, res);
  assert.equal(res.statusCode, 405);
});


test("signature verifier accepts a matching previous key during rotation", () => {
  const body = Buffer.from(JSON.stringify(paymentEvent));
  const timestamp = Math.floor(Date.now() / 1000);
  const previous = createHmac("sha256", "previous-secret").update(`${timestamp}.`).update(body).digest("hex");
  const current = createHmac("sha256", "current-secret").update(`${timestamp}.`).update(body).digest("hex");
  assert.equal(
    verifyFintarSignatureV1WithSecrets(body, `t=${timestamp},v1=${current},v1=${previous}`, ["current-secret", "previous-secret"]),
    true,
  );
  assert.equal(
    verifyFintarSignatureV1WithSecrets(body, `t=${timestamp},v1=${previous}`, ["current-secret"]),
    false,
  );
});
