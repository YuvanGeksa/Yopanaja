import test from "node:test";
import assert from "node:assert/strict";
import handler from "../api/orders/payment.js";

Object.assign(process.env, {
  SUPABASE_URL: "https://db.test",
  SUPABASE_SERVICE_ROLE_KEY: "server-only",
  PAYMENT_PROVIDER: "fintar",
  PAYMENT_MODE: "sandbox",
  FINTAR_SECRET_KEY: "ft_test_key",
  RATE_LIMIT_SALT: "0123456789abcdef0123456789abcdef",
});

const orderId = "00000000-0000-4000-8000-000000000010";
const token = "b".repeat(64);
const requestBody = {
  order_items: [{ name: "Panel Pterodactyl 1GB", price: 1500, quantity: 1 }],
  customer: { name: "Test Buyer", email: "buyer@example.com" },
};
let previous: any;
let newAttempt: any;
let createKey = "";
let createCalls = 0;

function reset(previousPayment: any, returnedAttempt?: any) {
  previous = previousPayment;
  newAttempt = returnedAttempt ?? null;
  createKey = "";
  createCalls = 0;
}

globalThis.fetch = async (url: any, init: any = {}) => {
  const target = String(url);
  const method = init.method ?? "GET";
  if (target.includes("rpc/consume_rate_limit")) return Response.json([{ allowed: true, retry_after_seconds: 60 }]);
  if (target.includes("/orders?id=eq.")) return Response.json([{ id: orderId, access_hash: "unused", amount: 1500, status: "pending", plan_id: "panel-1gb", customer_name: "Test Buyer", customer_email: "buyer@example.com", customer_phone: null }]);
  if (target.includes("/payments?order_id=")) return Response.json(previous ? [previous] : []);
  if (target.includes("/payments?id=eq.") && method === "GET") return Response.json([previous]);
  if (target.includes("rpc/get_or_create_payment_attempt")) return Response.json([newAttempt]);
  if (target === "https://api.fintar.id/v1/payment_methods") {
    return Response.json({ data: [{ code: "qris", display_name: "QRIS", type: "qr", min_amount: 500, max_amount: 10000000, required_customer_fields: ["name", "email"], fee: { percent_bps: 0, flat: 0, label: "No fee" } }] });
  }
  if (target === "https://api.fintar.id/v1/transactions" && method === "POST") {
    createCalls += 1;
    createKey = new Headers(init.headers).get("Idempotency-Key") ?? "";
    return Response.json({
      id: "payreq_retry_001", status: "pending", payment_method: "qris", amount: 1500,
      fee: 0, net: 1500, currency: "IDR", livemode: false,
      checkout_url: "https://api.fintar.id/p/retry-token", payment: { type: "qr", qr_string: "000201RETRY" },
      expires_at: new Date(Date.now() + 300000).toISOString(), created_at: new Date().toISOString(), paid_at: null,
    });
  }
  if (target.includes("/payments?id=eq.") && method === "PATCH") return Response.json([{}]);
  return Response.json([]);
};

async function call() {
  let status = 0;
  let body: any;
  const res: any = { status(code: number) { status = code; return res; }, json(value: any) { body = value; return res; } };
  await handler({
    method: "POST",
    headers: { "x-order-token": token, "x-real-ip": "192.0.2.99" },
    body: { orderId },
  }, res);
  return { status, body };
}

test("retry resumes an unfinished Fintar create with the exact saved idempotency key", async () => {
  const savedKey = `yopanaja-${orderId}-original-attempt`;
  reset({ id: "payment-old", provider_id: null, idempotency_key: savedKey, request_body: requestBody, qr_string: null, checkout_url: null, expires_at: null, instructions: null, status: "pending" });
  const response = await call();
  assert.equal(response.status, 201);
  assert.equal(createCalls, 1);
  assert.equal(createKey, savedKey);
  assert.equal(response.body.qr, "000201RETRY");
});

test("retry after expiry requests a fresh persisted attempt key", async () => {
  const oldKey = `yopanaja-${orderId}-expired-attempt`;
  const freshKey = `yopanaja-${orderId}-fresh-attempt`;
  reset(
    { id: "payment-old", provider_id: "payreq_old", idempotency_key: oldKey, request_body: requestBody, qr_string: "old-qr", checkout_url: "https://api.fintar.id/p/old", expires_at: new Date(Date.now() - 1000).toISOString(), instructions: null, status: "pending" },
    { id: "payment-new", provider_id: null, idempotency_key: freshKey, request_body: requestBody, qr_string: null, checkout_url: null, expires_at: null, instructions: null, status: "pending" },
  );
  const response = await call();
  assert.equal(response.status, 201);
  assert.equal(createCalls, 1);
  assert.equal(createKey, freshKey);
  assert.notEqual(createKey, oldKey);
});

test("concurrent retry returns the active payment attempt instead of failing", async () => {
  const active = {
    id: "payment-active", provider_id: "payreq_active", idempotency_key: "yopanaja-active-attempt",
    request_body: requestBody, qr_string: "000201ACTIVE", checkout_url: "https://api.fintar.id/p/active",
    expires_at: new Date(Date.now() + 300000).toISOString(), instructions: null, status: "pending",
  };
  reset({ ...active, expires_at: new Date(Date.now() - 1000).toISOString(), qr_string: null }, active);
  const response = await call();
  assert.equal(response.status, 200);
  assert.equal(response.body.qr, "000201ACTIVE");
  assert.equal(createCalls, 0);
});
