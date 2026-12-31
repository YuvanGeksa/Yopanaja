import test from "node:test";
import assert from "node:assert/strict";
import { validateSandboxQrisTransaction, type FintarTransaction } from "../src/server/payments/fintar/client.js";

const valid: FintarTransaction = {
  id: "payreq_test_123",
  status: "pending",
  payment_method: "qris",
  amount: 1500,
  fee: 0,
  net: 1500,
  currency: "IDR",
  livemode: false,
  checkout_url: "https://api.fintar.id/p/test-token",
  payment: { type: "qr", qr_string: "000201010212TEST" },
  instructions: { title: "Cara membayar", steps: ["Gunakan QRIS Sandbox"] },
  expires_at: new Date(Date.now() + 300_000).toISOString(),
  created_at: new Date().toISOString(),
  paid_at: null,
};

test("accepts a correctly shaped Sandbox QRIS transaction", () => {
  assert.doesNotThrow(() => validateSandboxQrisTransaction(valid, 1500, valid.id));
});

test("rejects live transactions, wrong methods, unexpected URLs and mismatched orders", () => {
  assert.throws(() => validateSandboxQrisTransaction({ ...valid, livemode: true }, 1500));
  assert.throws(() => validateSandboxQrisTransaction({ ...valid, payment_method: "bank_transfer" }, 1500));
  assert.throws(() => validateSandboxQrisTransaction({ ...valid, checkout_url: "https://attacker.invalid/p/token" }, 1500));
  assert.throws(() => validateSandboxQrisTransaction(valid, 2000));
  assert.throws(() => validateSandboxQrisTransaction(valid, 1500, "payreq_other"));
});

test("rejects malformed or non-QR payment payloads", () => {
  assert.throws(() => validateSandboxQrisTransaction({ ...valid, payment: { type: "qr" } }, 1500));
  assert.throws(() => validateSandboxQrisTransaction({ ...valid, payment: { type: "redirect", redirect_url: "https://example.invalid" } }, 1500));
});

test("Direct API create sends QRIS with idempotency and deliberately omits checkout and amount", async () => {
  const originalFetch = globalThis.fetch;
  const original = {
    PAYMENT_PROVIDER: process.env.PAYMENT_PROVIDER,
    PAYMENT_MODE: process.env.PAYMENT_MODE,
    FINTAR_SECRET_KEY: process.env.FINTAR_SECRET_KEY,
  };
  process.env.PAYMENT_PROVIDER = "fintar";
  process.env.PAYMENT_MODE = "sandbox";
  process.env.FINTAR_SECRET_KEY = "ft_test_fixture";
  let createBody: any;
  let idempotencyKey = "";
  globalThis.fetch = async (url: any, init: any = {}) => {
    if (String(url).endsWith("/payment_methods")) {
      return Response.json({ data: [{ code: "qris", display_name: "QRIS", type: "qr", min_amount: 500, max_amount: 100000, required_customer_fields: ["name", "email"], fee: { percent_bps: 0, flat: 0, label: "No fee" } }] });
    }
    createBody = JSON.parse(init.body);
    idempotencyKey = new Headers(init.headers).get("Idempotency-Key") ?? "";
    return Response.json(valid);
  };
  try {
    const { createFintarQrisPayment } = await import("../src/server/payments/fintar/client.js");
    const result = await createFintarQrisPayment({
      orderId: "00000000-0000-4000-8000-000000000011",
      idempotencyKey: "yopanaja-order-attempt-unique",
      items: [{ name: "Panel 1GB", price: 1500, quantity: 1 }],
      customer: { name: "Buyer", email: "buyer@example.com" },
    });
    assert.equal(result.id, valid.id);
    assert.equal(idempotencyKey, "yopanaja-order-attempt-unique");
    assert.deepEqual(createBody.payment_methods, ["qris"]);
    assert.equal(Object.hasOwn(createBody, "checkout"), false);
    assert.equal(Object.hasOwn(createBody, "amount"), false);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
