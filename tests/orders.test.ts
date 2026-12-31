import test from "node:test";
import assert from "node:assert/strict";
import handler from "../api/orders.js";

Object.assign(process.env, {
  SUPABASE_URL: "https://db.test",
  SUPABASE_SERVICE_ROLE_KEY: "server-only",
  PAYMENT_PROVIDER: "fintar",
  PAYMENT_MODE: "sandbox",
  FINTAR_SECRET_KEY: "ft_test_key",
  RATE_LIMIT_SALT: "0123456789abcdef0123456789abcdef",
});

const orderId = "00000000-0000-4000-8000-000000000001";
const requestKey = "00000000-0000-4000-8000-000000000002";
const accessToken = "a".repeat(64);
let order: any = null;
let payment: any = null;
let fintarCreateCount = 0;
let postedIdempotencyKey = "";
let persistedKey = "";

function reset() {
  order = null;
  payment = null;
  fintarCreateCount = 0;
  postedIdempotencyKey = "";
  persistedKey = "";
}

globalThis.fetch = async (url: any, init: any = {}) => {
  const target = String(url);
  const method = init.method ?? "GET";
  if (target.includes("rpc/consume_rate_limit")) return Response.json([{ allowed: true, retry_after_seconds: 60 }]);
  if (target.includes("/plans?")) return Response.json([{ id: "panel-1gb", product: "Panel Pterodactyl", name: "1GB", price: 1000, needs: ["username"], active: true }]);
  if (target.includes("/orders?request_key=")) return Response.json(order ? [order] : []);
  if (target.endsWith("/orders") && method === "POST") {
    order = { id: orderId, access_hash: JSON.parse(init.body).access_hash, request_hash: JSON.parse(init.body).request_hash, amount: 1000, status: "pending", customer_name: "Test Buyer", customer_email: "buyer@example.com", customer_phone: null, inputs: { username: "buyer_01" }, created_at: new Date().toISOString() };
    return Response.json([order]);
  }
  if (target.includes("/payments?order_id=")) return Response.json(payment ? [payment] : []);
  if (target.includes("rpc/get_or_create_payment_attempt")) {
    const body = JSON.parse(init.body);
    if (!payment) {
      payment = { id: "00000000-0000-4000-8000-000000000003", provider_id: null, idempotency_key: body.p_idempotency_key, request_body: body.p_request_body, qr_string: null, checkout_url: null, expires_at: null, instructions: null, status: "pending" };
    }
    persistedKey = payment.idempotency_key;
    return Response.json([payment]);
  }
  if (target.includes("/payments?id=eq.") && method === "PATCH") {
    payment = { ...payment, ...JSON.parse(init.body) };
    return Response.json([payment]);
  }
  if (target === "https://api.fintar.id/v1/payment_methods") {
    return Response.json({ data: [{ code: "qris", display_name: "QRIS", type: "qr", min_amount: 500, max_amount: 10000000, required_customer_fields: ["name", "email"], fee: { percent_bps: 0, flat: 0, label: "No fee" } }] });
  }
  if (target === "https://api.fintar.id/v1/transactions" && method === "POST") {
    fintarCreateCount += 1;
    postedIdempotencyKey = new Headers(init.headers).get("Idempotency-Key") ?? "";
    return Response.json({
      id: "payreq_test_001", status: "pending", payment_method: "qris", amount: 1000, fee: 0, net: 1000,
      currency: "IDR", livemode: false, checkout_url: "https://api.fintar.id/p/test", payment: { type: "qr", qr_string: "000201010212TEST" },
      expires_at: new Date(Date.now() + 300_000).toISOString(), created_at: new Date().toISOString(), paid_at: null,
    });
  }
  return Response.json([]);
};

async function call(name = "Test Buyer", username = "buyer_01") {
  let status = 0, body: any;
  const res: any = { status(code: number) { status = code; return res; }, json(value: any) { body = value; return res; } };
  await handler({
    method: "POST",
    headers: { "idempotency-key": requestKey, "x-order-token": accessToken, "x-real-ip": "192.0.2.20" },
    body: { planId: "panel-1gb", name, email: "buyer@example.com", inputs: { username } },
  }, res);
  return { status, body };
}

test("same checkout request reuses the same order and Fintar idempotency key", async () => {
  reset();
  const first = await call();
  const second = await call();
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.equal(first.body.orderId, second.body.orderId);
  assert.equal(first.body.token, second.body.token);
  assert.equal(fintarCreateCount, 1);
  assert.equal(postedIdempotencyKey, persistedKey);
  assert.equal(first.body.qr, "000201010212TEST");
});

test("same idempotency key cannot be reused with a different payload", async () => {
  reset();
  assert.equal((await call()).status, 201);
  const changed = await call("Different Buyer");
  assert.equal(changed.status, 409);
  assert.equal(fintarCreateCount, 1);
});
