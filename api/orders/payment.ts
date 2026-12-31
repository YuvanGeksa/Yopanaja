import { createHash, randomUUID } from "node:crypto";
import { db } from "../../src/server/db.js";
import { createFintarQrisPayment, getFintarTransaction, validateSandboxQrisTransaction, type CreateQrisInput, type FintarTransaction } from "../../src/server/payments/fintar/client.js";
import { enforceRateLimit } from "../../src/server/rate-limit.js";

type OrderRow = { id: string; access_hash: string; amount: number; status: string; plan_id: string; customer_name: string; customer_email: string; customer_phone: string | null };
type PaymentRow = { id: string; provider_id: string | null; idempotency_key: string; request_body: { order_items: CreateQrisInput["items"]; customer: CreateQrisInput["customer"] }; qr_string: string | null; checkout_url: string | null; expires_at: string | null; instructions: { title: string; steps: string[] } | null; status: string };

export const config = { api: { bodyParser: { sizeLimit: "8kb" } } };

export default async function handler(req: any, res: any) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  try {
    if (!(await enforceRateLimit(req, res, "payment-retry", 3, 300))) return;
    const orderId = String(req.body?.orderId ?? ""), token = String(req.headers["x-order-token"] ?? req.body?.token ?? "");
    if (!/^[0-9a-f-]{36}$/i.test(orderId) || !/^[A-Za-z0-9_-]{40,64}$/.test(token)) return res.status(400).json({ error: "Data tidak valid" });
    const accessHash = createHash("sha256").update(token).digest("hex");
    const [order] = await db<OrderRow[]>(`orders?id=eq.${orderId}&access_hash=eq.${accessHash}&select=id,access_hash,amount,status,plan_id,customer_name,customer_email,customer_phone`, undefined, "GET");
    if (!order) return res.status(404).json({ error: "Pesanan tidak ditemukan" });
    if (order.status === "paid" || order.status === "cancelled") return res.status(409).json({ error: "Pesanan tidak dapat dibuatkan pembayaran baru" });

    const [previous] = await db<PaymentRow[]>(`payments?order_id=eq.${orderId}&provider=eq.fintar&select=id,provider_id,idempotency_key,request_body,qr_string,checkout_url,expires_at,instructions,status&order=created_at.desc&limit=1`, undefined, "GET");
    const expiredByTime = Boolean(previous?.expires_at && Date.parse(previous.expires_at) <= Date.now());
    if (previous?.status === "succeeded") return res.status(409).json({ error: "Pembayaran sudah tercatat; tunggu webhook memperbarui status pesanan." });
    if (previous?.status === "pending" && previous.provider_id && !expiredByTime) {
      if (previous.qr_string) return res.status(409).json({ error: "Pembayaran sebelumnya masih aktif." });
      const tx = await getFintarTransaction(previous.provider_id);
      validateSandboxQrisTransaction(tx, order.amount, previous.provider_id);
      await db(`payments?id=eq.${previous.id}`, {
        qr_string: tx.payment?.qr_string ?? null,
        expires_at: tx.expires_at,
        instructions: tx.instructions ?? previous.instructions,
        fee: tx.fee,
        net: tx.net,
      }, "PATCH");
      return res.status(200).json({ orderId, amount: order.amount, status: "pending", qr: tx.payment?.qr_string ?? null, expiresAt: tx.expires_at, instructions: tx.instructions ?? previous.instructions, mode: "sandbox" });
    }
    if (previous?.status === "pending" && !previous.provider_id && !previous.expires_at) {
      // This may be a payment create that timed out after Fintar received it.
      const [resume] = await db<PaymentRow[]>(`payments?id=eq.${previous.id}&select=id,provider_id,idempotency_key,request_body,qr_string,checkout_url,expires_at,instructions,status`, undefined, "GET");
      if (resume?.request_body?.order_items?.length) {
        const tx = await createFintarQrisPayment({ orderId, idempotencyKey: resume.idempotency_key, items: resume.request_body.order_items, customer: resume.request_body.customer });
        await db(`payments?id=eq.${resume.id}`, { provider_id: tx.id, status: tx.status === "succeeded" ? "succeeded" : tx.status === "expired" ? "expired" : tx.status === "failed" ? "failed" : "pending", fee: tx.fee, net: tx.net, currency: tx.currency, checkout_url: tx.checkout_url, expires_at: tx.expires_at, instructions: tx.instructions ?? null }, "PATCH");
        let finalTx: FintarTransaction = tx;
        if (!tx.payment?.qr_string) finalTx = await getFintarTransaction(tx.id);
        validateSandboxQrisTransaction(finalTx, order.amount, tx.id);
        await db(`payments?id=eq.${resume.id}`, { qr_string: finalTx.payment?.qr_string ?? null, expires_at: finalTx.expires_at, instructions: finalTx.instructions ?? null }, "PATCH");
        return res.status(201).json({ orderId, amount: order.amount, status: "pending", qr: finalTx.payment?.qr_string ?? null, expiresAt: finalTx.expires_at, instructions: finalTx.instructions ?? null, mode: "sandbox" });
      }
    }

    let body = previous?.request_body;
    if (!body?.order_items?.length) {
      const [plan] = await db<{ product: string; name: string }[]>(`plans?id=eq.${order.plan_id}&select=product,name`, undefined, "GET");
      if (!plan) return res.status(409).json({ error: "Detail paket tidak tersedia untuk percobaan ulang" });
      body = {
        order_items: [{ name: `${plan.product} ${plan.name}`, price: order.amount, quantity: 1 }],
        customer: { name: order.customer_name, email: order.customer_email, ...(order.customer_phone ? { phone: order.customer_phone } : {}) },
      };
    }
    const attemptKey = `yopanaja-${orderId}-${randomUUID()}`;
    const [payment] = await db<PaymentRow[]>("rpc/get_or_create_payment_attempt", { p_order_id: orderId, p_idempotency_key: attemptKey, p_request_body: body });
    if (!payment) throw new Error("Payment attempt could not be persisted");
    if (payment.provider_id) {
      const stillActive = payment.status === "pending" && (!payment.expires_at || Date.parse(payment.expires_at) > Date.now());
      if (!stillActive) return res.status(409).json({ error: "Percobaan pembayaran lain sedang diperbarui. Muat ulang status pesanan." });
      if (payment.qr_string) {
        return res.status(200).json({ orderId, amount: order.amount, status: "pending", qr: payment.qr_string, expiresAt: payment.expires_at, instructions: payment.instructions, mode: "sandbox" });
      }
      const existingTx = await getFintarTransaction(payment.provider_id);
      validateSandboxQrisTransaction(existingTx, order.amount, payment.provider_id);
      await db(`payments?id=eq.${payment.id}`, {
        qr_string: existingTx.payment?.qr_string ?? null,
        expires_at: existingTx.expires_at,
        instructions: existingTx.instructions ?? payment.instructions,
        fee: existingTx.fee,
        net: existingTx.net,
      }, "PATCH");
      return res.status(200).json({ orderId, amount: order.amount, status: "pending", qr: existingTx.payment?.qr_string ?? null, expiresAt: existingTx.expires_at, instructions: existingTx.instructions ?? payment.instructions, mode: "sandbox" });
    }
    const tx = await createFintarQrisPayment({ orderId, idempotencyKey: payment.idempotency_key, items: payment.request_body.order_items, customer: payment.request_body.customer });
    await db(`payments?id=eq.${payment.id}`, { provider_id: tx.id, status: tx.status === "succeeded" ? "succeeded" : tx.status === "expired" ? "expired" : tx.status === "failed" ? "failed" : "pending", fee: tx.fee, net: tx.net, currency: tx.currency, checkout_url: tx.checkout_url, expires_at: tx.expires_at, instructions: tx.instructions ?? null }, "PATCH");
    let finalTx: FintarTransaction = tx;
    if (!tx.payment?.qr_string) finalTx = await getFintarTransaction(tx.id);
    validateSandboxQrisTransaction(finalTx, order.amount, tx.id);
    await db(`payments?id=eq.${payment.id}`, { qr_string: finalTx.payment?.qr_string ?? null, expires_at: finalTx.expires_at, instructions: finalTx.instructions ?? tx.instructions ?? null }, "PATCH");
    return res.status(201).json({ orderId, amount: order.amount, status: "pending", qr: finalTx.payment?.qr_string ?? null, expiresAt: finalTx.expires_at, instructions: finalTx.instructions ?? tx.instructions ?? null, mode: "sandbox" });
  } catch {
    return res.status(502).json({ error: "Percobaan pembayaran belum bisa dibuat. Coba lagi menggunakan pesanan yang sama." });
  }
}
