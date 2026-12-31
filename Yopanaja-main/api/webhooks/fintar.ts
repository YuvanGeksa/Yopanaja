import type { IncomingMessage, ServerResponse } from "node:http";
import { db } from "../../src/server/db.js";
import { verifyFintarSignatureV1WithSecrets } from "../../src/server/payments/fintar/signature.js";
import { readRawBody } from "../../src/server/payments/fintar/raw-body.js";

export const config = { api: { bodyParser: false } };

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const send = (code: number, result: string) => {
    res.statusCode = code;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ result }));
  };
  if (req.method !== "POST") return send(405, "method_not_allowed");
  if (!process.env.FINTAR_WEBHOOK_SECRET) return send(503, "webhook_not_configured");
  try {
    const raw = await readRawBody(req);
    const sig = req.headers["fintar-signature-v1"];
    const signingSecrets = [process.env.FINTAR_WEBHOOK_SECRET, process.env.FINTAR_WEBHOOK_PREVIOUS_SECRET]
      .filter((secret): secret is string => Boolean(secret));
    if (!verifyFintarSignatureV1WithSecrets(raw, typeof sig === "string" ? sig : undefined, signingSecrets)) {
      return send(401, "invalid_signature");
    }

    let event: any;
    try { event = JSON.parse(raw.toString("utf8")); }
    catch { return send(400, "invalid_json"); }
    const headerId = req.headers["fintar-event-id"];
    if (typeof event?.id !== "string" || !/^evt_[A-Za-z0-9_-]+$/.test(event.id) ||
        (headerId && (typeof headerId !== "string" || headerId !== event.id))) return send(400, "invalid_event_id");
    if (event.livemode !== false) return send(400, "live_mode_rejected");

    // Unknown but authentic events are acknowledged to avoid retry storms.
    if (!(["payment.paid", "payment.expired", "payment.failed"] as string[]).includes(event.type)) {
      return send(200, "ignored");
    }

    const data = event.data;
    if (!data || typeof data.payment_request_id !== "string" || !/^payreq_[A-Za-z0-9_-]+$/.test(data.payment_request_id) ||
        typeof data.external_id !== "string" || !/^[0-9a-f-]{36}$/i.test(data.external_id) ||
        !isInteger(data.amount) || data.amount < 1 || data.currency !== "IDR" ||
        !isInteger(data.fee) || !isInteger(data.net)) return send(400, "invalid_payment_payload");

    const result = await db<string>("rpc/apply_payment_event", {
      p_event_id: event.id,
      p_type: event.type,
      p_provider_id: data.payment_request_id,
      p_order_id: data.external_id,
      p_amount: data.amount,
      p_currency: data.currency,
      p_fee: data.fee,
      p_net: data.net,
    });
    return send(200, result === "applied" || result === "duplicate" || result === "needs_review" ? result : "accepted");
  } catch (error) {
    if (error instanceof Error && error.message.includes("too large")) return send(413, "payload_too_large");
    return send(500, "processing_failed");
  }
}
