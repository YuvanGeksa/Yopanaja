import { randomUUID } from "node:crypto";

const FINTAR_API_BASE = "https://api.fintar.id/v1";

type FintarPaymentMethod = {
  code: string;
  display_name: string;
  type: "qr" | "payment_code" | "redirect";
  min_amount: number;
  max_amount: number;
  required_customer_fields: string[];
  fee: { percent_bps: number; flat: number; label: string };
};

type FintarPaymentPayload = {
  type: "qr" | "payment_code" | "redirect";
  qr_string?: string;
  payment_code?: string;
  redirect_url?: string;
};

export type FintarTransaction = {
  id: string;
  status: "pending" | "succeeded" | "failed" | "expired" | "canceled";
  payment_method: string;
  amount: number;
  fee: number;
  net: number;
  currency: string;
  livemode: boolean;
  checkout_url: string;
  payment?: FintarPaymentPayload;
  instructions?: { title: string; steps: string[] };
  expires_at: string;
  created_at: string;
  paid_at: string | null;
  external_id?: string;
};

export type CreateQrisInput = {
  orderId: string;
  idempotencyKey: string;
  items: Array<{ name: string; price: number; quantity: number }>;
  customer: { name: string; email?: string; phone?: string };
};

function getSandboxApiKey(): string {
  if (process.env.PAYMENT_PROVIDER !== "fintar") throw new Error("Fintar is not the configured payment provider.");
  if (process.env.PAYMENT_MODE !== "sandbox") throw new Error("This Fintar integration supports Sandbox mode only.");
  const key = process.env.FINTAR_SECRET_KEY;
  if (!key || !key.startsWith("ft_test_")) throw new Error("A valid Fintar Sandbox key (ft_test_) is required.");
  return key;
}

function assertSandboxQrisTransaction(value: unknown): FintarTransaction {
  if (!value || typeof value !== "object") throw new Error("Fintar returned an invalid transaction.");
  const transaction = value as FintarTransaction;
  if (transaction.livemode !== false || transaction.payment_method !== "qris" || transaction.currency !== "IDR" ||
      !/^payreq_[A-Za-z0-9_-]+$/.test(transaction.id ?? "") ||
      !["pending", "succeeded", "failed", "expired", "canceled"].includes(transaction.status) ||
      !Number.isSafeInteger(transaction.amount) || transaction.amount < 1 ||
      !Number.isSafeInteger(transaction.fee) || transaction.fee < 0 ||
      !Number.isSafeInteger(transaction.net) || transaction.net < 0 ||
      !transaction.expires_at || Number.isNaN(Date.parse(transaction.expires_at))) {
    throw new Error("Fintar returned invalid or non-Sandbox QRIS transaction metadata.");
  }
  try {
    const checkout = new URL(transaction.checkout_url);
    if (checkout.protocol !== "https:" || checkout.hostname !== "api.fintar.id" || !checkout.pathname.startsWith("/p/")) {
      throw new Error();
    }
  } catch {
    throw new Error("Fintar returned an unexpected Sandbox checkout URL.");
  }
  if (transaction.payment && (transaction.payment.type !== "qr" || typeof transaction.payment.qr_string !== "string" || !transaction.payment.qr_string.trim())) {
    throw new Error("Fintar returned an invalid QRIS payload.");
  }
  if (transaction.instructions && (!Array.isArray(transaction.instructions.steps) || typeof transaction.instructions.title !== "string")) {
    throw new Error("Fintar returned invalid payment instructions.");
  }
  return transaction;
}

export function validateSandboxQrisTransaction(transaction: FintarTransaction, expectedAmount: number, expectedId?: string): void {
  assertSandboxQrisTransaction(transaction);
  if (transaction.amount !== expectedAmount || (expectedId && transaction.id !== expectedId)) {
    throw new Error("Fintar transaction does not match the saved order.");
  }
}

async function fintarRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const apiKey = getSandboxApiKey();
  const response = await fetch(`${FINTAR_API_BASE}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", ...init.headers },
    cache: "no-store",
    signal: init.signal ?? AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  let payload: unknown;
  try { payload = text ? JSON.parse(text) : {}; }
  catch { throw new Error(`Fintar returned non-JSON response (HTTP ${response.status}).`); }
  if (!response.ok) {
    const error = payload as { error?: { code?: string; message?: string } };
    throw new Error(`${error?.error?.code ?? "fintar_request_failed"}: ${error?.error?.message ?? `Fintar request failed (${response.status}).`}`);
  }
  return payload as T;
}

export async function getQrisMethodLimits(): Promise<FintarPaymentMethod> {
  const result = await fintarRequest<{ data: FintarPaymentMethod[] }>("/payment_methods", { method: "GET" });
  const qris = result.data?.find((method) => method.code === "qris");
  if (!qris) throw new Error("QRIS is not currently available for this Fintar account.");
  if (qris.type !== "qr" || !Array.isArray(qris.required_customer_fields) || !qris.fee ||
      !Number.isSafeInteger(qris.fee.flat) || qris.fee.flat < 0 ||
      !Number.isSafeInteger(qris.fee.percent_bps) || qris.fee.percent_bps < 0) {
    throw new Error("Fintar returned incomplete QRIS method details.");
  }
  if (!Number.isSafeInteger(qris.min_amount) || !Number.isSafeInteger(qris.max_amount) || qris.min_amount < 1 || qris.max_amount < qris.min_amount) {
    throw new Error("Fintar returned invalid QRIS amount limits.");
  }
  return qris;
}

export async function createFintarQrisPayment(input: CreateQrisInput): Promise<FintarTransaction> {
  if (!input.orderId || !input.idempotencyKey || input.idempotencyKey.length > 255) throw new Error("Order ID and a valid idempotency key are required.");
  if (!input.items.length) throw new Error("At least one order item is required.");
  const total = input.items.reduce((sum, item) => {
    if (!item.name?.trim() || !Number.isSafeInteger(item.price) || item.price < 1 || !Number.isSafeInteger(item.quantity) || item.quantity < 1) {
      throw new Error("Invalid order item name, price, or quantity.");
    }
    return sum + item.price * item.quantity;
  }, 0);
  if (!Number.isSafeInteger(total)) throw new Error("Order total is invalid.");
  if (!input.customer.name?.trim()) throw new Error("Customer name is required by Fintar.");
  if (!input.customer.email?.trim() && !input.customer.phone?.trim()) throw new Error("Fintar requires a customer email or phone number.");

  const limits = await getQrisMethodLimits();
  if (total < limits.min_amount || total > limits.max_amount) throw new Error(`QRIS amount must be between Rp${limits.min_amount} and Rp${limits.max_amount}.`);
  const required = new Set(limits.required_customer_fields ?? []);
  if (required.has("name") && !input.customer.name.trim()) throw new Error("Fintar requires a customer name.");
  if (required.has("email") && !input.customer.email?.trim()) throw new Error("Fintar requires a customer email.");
  if (required.has("phone") && !input.customer.phone?.trim()) throw new Error("Fintar requires a customer phone number.");
  const supportedFields = new Set(["name", "email", "phone"]);
  const unsupported = [...required].filter((field) => !supportedFields.has(field));
  if (unsupported.length) throw new Error(`Fintar requires an unsupported customer field: ${unsupported.join(", ")}.`);

  const body = {
    order_items: input.items,
    external_id: input.orderId,
    payment_methods: ["qris"],
    customer: {
      name: input.customer.name.trim(),
      ...(input.customer.email ? { email: input.customer.email.trim() } : {}),
      ...(input.customer.phone ? { phone: input.customer.phone.trim() } : {}),
    },
    // Omit checkout: Fintar Direct API mode.
  };

  const transaction = await fintarRequest<FintarTransaction>("/transactions", {
    method: "POST",
    headers: { "Idempotency-Key": input.idempotencyKey },
    body: JSON.stringify(body),
  });

  const validated = assertSandboxQrisTransaction(transaction);
  validateSandboxQrisTransaction(validated, total);
  return validated;
}

export async function getFintarTransaction(paymentRequestId: string): Promise<FintarTransaction> {
  if (!/^payreq_[A-Za-z0-9_-]+$/.test(paymentRequestId)) throw new Error("Invalid Fintar payment request ID.");
  const transaction = await fintarRequest<FintarTransaction>(`/transactions/${encodeURIComponent(paymentRequestId)}`, { method: "GET" });
  validateSandboxQrisTransaction(transaction, transaction.amount, paymentRequestId);
  return transaction;
}

export function createPaymentAttemptIdempotencyKey(orderId: string, attemptId = randomUUID()): string {
  return `yopanaja-${orderId}-${attemptId}`;
}
