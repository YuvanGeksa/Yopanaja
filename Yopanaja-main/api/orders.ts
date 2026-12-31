import { createHash, randomUUID } from "node:crypto";
import { db } from "../src/server/db.js";
import { createFintarQrisPayment, getFintarTransaction, getQrisMethodLimits, validateSandboxQrisTransaction, type CreateQrisInput, type FintarTransaction } from "../src/server/payments/fintar/client.js";
import { enforceRateLimit } from "../src/server/rate-limit.js";

type Plan = { id: string; name: string; product: string; price: number; needs: string[]; active: boolean };
type OrderRow = {
  id: string; access_hash: string; request_hash: string; amount: number; status: string;
  customer_name: string; customer_email: string; customer_phone: string | null;
  inputs: Record<string, string>; created_at: string;
};
type PaymentRow = {
  id: string; provider_id: string | null; idempotency_key: string;
  request_body: { order_items: CreateQrisInput["items"]; customer: CreateQrisInput["customer"] };
  qr_string: string | null; checkout_url: string | null; expires_at: string | null;
  instructions: { title: string; steps: string[] } | null; status: string; fee?: number; net?: number; currency?: string;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const tokenPattern = /^[A-Za-z0-9_-]{40,64}$/;
const orderAmountOutOfRange = (amount: number, min: number, max: number) => amount < min || amount > max;
const send = (res: any, status: number, value: unknown) => res.status(status).json(value);

function safePaymentResponse(orderId: string, token: string, order: OrderRow, payment: PaymentRow) {
  return {
    orderId,
    token,
    amount: order.amount,
    status: payment.status === "pending" ? "pending" : order.status,
    qr: payment.status === "pending" && (!payment.expires_at || Date.parse(payment.expires_at) > Date.now()) ? payment.qr_string : null,
    expiresAt: payment.expires_at,
    instructions: payment.instructions,
    mode: "sandbox",
  };
}

async function readOrderPayment(orderId: string): Promise<PaymentRow | null> {
  const [payment] = await db<PaymentRow[]>(
    `payments?order_id=eq.${orderId}&provider=eq.fintar&select=id,provider_id,idempotency_key,request_body,qr_string,checkout_url,expires_at,instructions,status,fee,net,currency&order=created_at.desc&limit=1`, 
    undefined,
    "GET",
  );
  return payment ?? null;
}

async function restoreMissingQr(order: OrderRow, payment: PaymentRow): Promise<PaymentRow> {
  if (!payment.provider_id || payment.qr_string || payment.status !== "pending") return payment;
  const transaction = await getFintarTransaction(payment.provider_id);
  validateSandboxQrisTransaction(transaction, order.amount, payment.provider_id);
  await db(`payments?id=eq.${payment.id}`, {
    qr_string: transaction.payment?.qr_string ?? null,
    expires_at: transaction.expires_at,
    instructions: transaction.instructions ?? payment.instructions,
    fee: transaction.fee,
    net: transaction.net,
  }, "PATCH");
  return {
    ...payment,
    qr_string: transaction.payment?.qr_string ?? null,
    expires_at: transaction.expires_at,
    instructions: transaction.instructions ?? payment.instructions,
  };
}

async function finishPaymentAttempt(order: OrderRow, payment: PaymentRow): Promise<PaymentRow> {
  if (payment.provider_id) return payment;
  if (!payment.request_body?.order_items?.length || !payment.request_body.customer?.name) {
    throw new Error("Payment attempt is missing its immutable request snapshot.");
  }

  const transaction = await createFintarQrisPayment({
    orderId: order.id,
    idempotencyKey: payment.idempotency_key,
    items: payment.request_body.order_items,
    customer: payment.request_body.customer,
  });

  // Persist the provider ID before the optional QR payload read. Replaying the
  // same request after a timeout will then never create a second transaction.
  await db(`payments?id=eq.${payment.id}`, {
    provider_id: transaction.id,
    status: transaction.status === "succeeded" ? "succeeded" : transaction.status === "expired" ? "expired" : transaction.status === "failed" ? "failed" : "pending",
    fee: transaction.fee,
    net: transaction.net,
    currency: transaction.currency,
    checkout_url: transaction.checkout_url,
    expires_at: transaction.expires_at,
    instructions: transaction.instructions ?? null,
  }, "PATCH");

  let finalTransaction: FintarTransaction = transaction;
  if (!finalTransaction.payment?.qr_string) {
    // Fintar explicitly allows one retrieval when the Direct API response has
    // not yet included the payment payload. Do not generate a placeholder QR.
    finalTransaction = await getFintarTransaction(transaction.id);
  }
  validateSandboxQrisTransaction(finalTransaction, order.amount, transaction.id);

  await db(`payments?id=eq.${payment.id}`, {
    qr_string: finalTransaction.payment?.qr_string ?? null,
    instructions: finalTransaction.instructions ?? transaction.instructions ?? null,
    expires_at: finalTransaction.expires_at,
    fee: finalTransaction.fee,
    net: finalTransaction.net,
  }, "PATCH");

  return {
    ...payment,
    provider_id: finalTransaction.id,
    qr_string: finalTransaction.payment?.qr_string ?? null,
    checkout_url: finalTransaction.checkout_url,
    expires_at: finalTransaction.expires_at,
    instructions: finalTransaction.instructions ?? transaction.instructions ?? null,
    status: finalTransaction.status,
  };
}

export const config = { api: { bodyParser: { sizeLimit: "32kb" } } };

export default async function handler(req: any, res: any) {
  if (req.method === "GET") {
    const id = String(req.query?.id ?? ""), token = String(req.headers["x-order-token"] ?? "");
    if (!uuid.test(id) || !tokenPattern.test(token)) return send(res, 400, { error: "Data tidak valid" });
    try {
      if (!(await enforceRateLimit(req, res, "order-read", 60, 60))) return;
      const hash = createHash("sha256").update(token).digest("hex");
      const [order] = await db<OrderRow[]>(`orders?id=eq.${id}&access_hash=eq.${hash}&select=id,access_hash,request_hash,amount,status,customer_name,customer_email,customer_phone,inputs,created_at`, undefined, "GET");
      if (!order) return send(res, 404, { error: "Pesanan tidak ditemukan" });
      const payment = await readOrderPayment(id);
      return send(res, 200, {
        id,
        amount: order.amount,
        status: order.status,
        createdAt: order.created_at,
        qr: order.status === "pending" && payment?.status === "pending" && (!payment.expires_at || Date.parse(payment.expires_at) > Date.now()) ? payment.qr_string : null,
        expiresAt: payment?.expires_at ?? null,
        instructions: payment?.instructions ?? null,
        canRetry: order.status !== "paid" && order.status !== "cancelled" && Boolean(payment && (["failed", "expired", "canceled"].includes(payment.status) || (payment.status === "pending" && payment.expires_at && Date.parse(payment.expires_at) <= Date.now()))),
        canRefresh: order.status === "pending" && payment?.status === "pending" && Boolean(payment.provider_id && !payment.qr_string && (!payment.expires_at || Date.parse(payment.expires_at) > Date.now())),
      });
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("DB ")) return send(res, 503, { error: "Status belum bisa dimuat" });
      return send(res, 503, { error: "Status belum bisa dimuat" });
    }
  }

  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed" });
  try {
    if (!(await enforceRateLimit(req, res, "order-create", 5, 60))) return;
  } catch {
    return send(res, 503, { error: "Layanan sedang sibuk. Coba lagi sebentar." });
  }

  const { planId, name, email, phone, inputs } = req.body ?? {};
  const requestKey = String(req.headers["idempotency-key"] ?? req.body?.requestKey ?? "");
  const accessToken = String(req.headers["x-order-token"] ?? req.body?.accessToken ?? "");
  if (!uuid.test(requestKey) || !tokenPattern.test(accessToken) ||
      typeof planId !== "string" || !/^[a-z0-9-]{3,40}$/.test(planId) ||
      typeof name !== "string" || name.trim().length < 2 || name.trim().length > 80 ||
      typeof email !== "string" || email.length > 120 || !/^\S+@\S+\.\S+$/.test(email.trim()) ||
      (phone !== undefined && (typeof phone !== "string" || (phone.trim() !== "" && !/^\+?[0-9 ()-]{7,20}$/.test(phone.trim()))))) {
    return send(res, 400, { error: "Data pesanan tidak valid. Muat ulang form bila detailnya berubah." });
  }

  try {
    // Load trusted plan data and validate product-specific fields.
    const [plan] = await db<Plan[]>(`plans?id=eq.${planId}&select=id,name,product,price,needs,active`, undefined, "GET");
    if (!plan) return send(res, 404, { error: "Paket tidak ditemukan" });
    const clean: Record<string, string> = {};
    for (const field of plan.needs ?? []) {
      const value = String(inputs?.[field] ?? "").trim();
      if (!/^[A-Za-z0-9._-]{3,32}$/.test(value)) return send(res, 400, { error: `${field} tidak valid` });
      clean[field] = value;
    }

    const normalized = {
      planId,
      name: name.trim(),
      email: email.trim().toLowerCase(),
      phone: typeof phone === "string" && phone.trim() ? phone.trim() : null,
      inputs: clean,
    };
    const requestHash = createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
    const tokenHash = createHash("sha256").update(accessToken).digest("hex");

    let [order] = await db<OrderRow[]>(`orders?request_key=eq.${requestKey}&select=id,access_hash,request_hash,amount,status,customer_name,customer_email,customer_phone,inputs,created_at`, undefined, "GET");
    if (order) {
      if (order.request_hash !== requestHash || order.access_hash !== tokenHash) {
        return send(res, 409, { error: "Kunci permintaan sudah digunakan untuk pesanan lain. Mulai pesanan baru." });
      }
    } else {
      if (!plan.active) return send(res, 404, { error: "Paket sudah tidak tersedia" });
      if (!Number.isSafeInteger(plan.price) || plan.price < 1) return send(res, 409, { error: "Harga paket belum valid" });
      // Read Fintar's live account limits before persisting a guest order. This
      // prevents an account-required customer field from leaving an orphan order.
      const limits = await getQrisMethodLimits();
      if (orderAmountOutOfRange(plan.price, limits.min_amount, limits.max_amount)) {
        return send(res, 400, { error: `QRIS untuk akun ini menerima nominal Rp${limits.min_amount} sampai Rp${limits.max_amount}.` });
      }
      if (limits.required_customer_fields.includes("phone") && !normalized.phone) {
        return send(res, 400, { error: "Fintar mewajibkan nomor telepon. Isi nomor telepon untuk melanjutkan." });
      }
      const supportedFields = new Set(["name", "email", "phone"]);
      const unsupportedFields = limits.required_customer_fields.filter((field) => !supportedFields.has(field));
      if (unsupportedFields.length) return send(res, 503, { error: "Akun Fintar memerlukan data checkout tambahan yang belum didukung." });
      try {
        [order] = await db<OrderRow[]>("orders", {
          request_key: requestKey,
          request_hash: requestHash,
          access_hash: tokenHash,
          plan_id: planId,
          amount: plan.price,
          customer_name: normalized.name,
          customer_email: normalized.email,
          customer_phone: normalized.phone,
          inputs: clean,
        });
      } catch (error) {
        // A concurrent request may have won the unique request_key insert.
        if (!(error instanceof Error) || error.message !== "DB 409") throw error;
        [order] = await db<OrderRow[]>(`orders?request_key=eq.${requestKey}&select=id,access_hash,request_hash,amount,status,customer_name,customer_email,customer_phone,inputs,created_at`, undefined, "GET");
        if (!order || order.request_hash !== requestHash || order.access_hash !== tokenHash) return send(res, 409, { error: "Pesanan duplikat terdeteksi. Periksa pesanan sebelumnya." });
      }
    }
    if (!order) throw new Error("Order insert did not return a row.");
    if (order.status === "paid" || order.status === "cancelled") return send(res, 409, { error: "Pesanan ini sudah tidak dapat dibayar ulang." });

    const requestBody = {
      order_items: [{ name: `${plan.product} ${plan.name}`, price: order.amount, quantity: 1 }],
      customer: {
        name: order.customer_name,
        email: order.customer_email,
        ...(order.customer_phone ? { phone: order.customer_phone } : {}),
      },
    };
    const existingPayment = await readOrderPayment(order.id);
    if (existingPayment?.status === "succeeded") return send(res, 409, { error: "Pembayaran Sandbox sudah dikonfirmasi. Tunggu pembaruan status pesanan." });
    if (existingPayment?.provider_id && existingPayment.status === "pending" && !existingPayment.qr_string) {
      const restored = await restoreMissingQr(order, existingPayment);
      return send(res, 201, safePaymentResponse(order.id, accessToken, order, restored));
    }
    const [payment] = await db<PaymentRow[]>("rpc/get_or_create_payment_attempt", {
      p_order_id: order.id,
      p_idempotency_key: `yopanaja-${order.id}-${randomUUID()}`,
      p_request_body: requestBody,
    });
    if (!payment) throw new Error("Could not persist payment attempt.");

    let current = payment;
    if (!current.provider_id) current = await finishPaymentAttempt(order, current);
    return send(res, 201, safePaymentResponse(order.id, accessToken, order, current));
  } catch {
    return send(res, 502, { error: "Pembayaran belum bisa dibuat. Kirim ulang form yang sama untuk melanjutkan percobaan yang tersimpan." });
  }
}
