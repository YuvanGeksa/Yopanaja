# FINTAR INTEGRATION SPEC — YOPANAJA
## Direct API QRIS · Sandbox only · Vercel Node.js / TypeScript

**Purpose:** This file is the implementation reference for Claude. It records the Fintar API contract and provides TypeScript examples for Yopanaja's first payment adapter.

**Scope:** Fintar Sandbox only. Do not implement or activate live payment in this rebuild phase.

**Primary integration choice:** Fintar **Direct API**. Yopanaja creates the payment request server-side, receives the raw QRIS payload, renders the QR in its own checkout UI, and processes signed Fintar webhooks.

**Official documentation checked:** 31 December 2026. Re-check this file against Fintar's current official docs before any future live-payment release.

---

## 1. Official references

Use these sources as the authority for the API contract:

- API overview: https://fintar.id/docs/api
- Direct API: https://fintar.id/docs/api/direct-api
- Direct API QRIS: https://fintar.id/docs/api/direct-api/qris
- Test mode / Sandbox: https://fintar.id/docs/api/test-mode
- Webhooks: https://fintar.id/docs/api/webhook
- Idempotency: https://fintar.id/docs/api/idempotency
- Official OpenAPI JSON: https://api.fintar.id/v1/openapi.json
- Official Postman collection: https://fintar.id/fintar.postman_collection.json

Do not substitute guessed endpoints or old third-party snippets for these references.

---

## 2. Environment variables

Set these in Vercel Project Settings → Environment Variables. Use the test key and test webhook signing secret from the Fintar Sandbox/Developer area.

```env
PAYMENT_PROVIDER=fintar
PAYMENT_MODE=sandbox

FINTAR_SECRET_KEY=ft_test_REPLACE_WITH_YOUR_TEST_KEY
FINTAR_WEBHOOK_SECRET=REPLACE_WITH_TEST_WEBHOOK_SIGNING_SECRET
```

Other Yopanaja/Supabase variables are documented separately in the main project setup.

### Rules

- `FINTAR_SECRET_KEY` must start with `ft_test_` in this implementation.
- Reject startup/request handling if the key is missing or does not start with `ft_test_`.
- Do not accept `ft_live_` in this Sandbox-only implementation.
- `FINTAR_WEBHOOK_SECRET` is the test endpoint's signing secret copied from Fintar's Developer dashboard. Do not assume a prefix for it.
- Never expose either value to the browser.
- Never put real values in `keys.js`, committed code, `.env.example`, README screenshots, logs, or client-side variables.
- `keys.js`, if retained, may only read/validate server-side environment variables. It must not contain literal credentials.
- Do not make the API base URL user-configurable for this integration. Use the official fixed URL.

---

## 3. Official API contract

### Base URL

```text
https://api.fintar.id/v1
```

### Authentication

All `/v1` merchant API requests use:

```http
Authorization: Bearer ft_test_...
Content-Type: application/json
```

### Payment creation

```http
POST https://api.fintar.id/v1/transactions
```

For a QRIS-only Direct API payment, send `payment_methods: ["qris"]`.

**Important Direct API distinction:** Omit the `checkout` property from the create request. Fintar documents that omitting `checkout` makes this a Direct API create. Including `checkout` (even `{}`) turns it into a hosted Checkout create.

### Request body

The relevant request fields are:

| Field | Requirement / meaning |
|---|---|
| `order_items` | Required, array with at least one item |
| `order_items[].name` | Required, product/plan display name |
| `order_items[].price` | Required integer rupiah, minimum 1 |
| `order_items[].quantity` | Required positive integer |
| `external_id` | Yopanaja order ID; label/filter only, NOT an idempotency mechanism |
| `payment_methods` | `["qris"]` for QRIS only |
| `customer.name` | Required for merchant-key create |
| `customer.email` or `customer.phone` | At least one contact is required for merchant-key create |
| `Idempotency-Key` header | Strongly required by Yopanaja to prevent duplicate requests |
| `amount` | Optional if it equals the sum of `price × quantity`; omit it and let Fintar derive the total from `order_items` |
| `return_url` | Optional; not needed for the Direct API QR rendering flow |
| `checkout` | MUST be omitted for Direct API |

Do not send fabricated buyer email addresses or fake contact details. Because a merchant API-key create requires `customer.name` plus email or phone, collect a real contact at checkout or stop and explain why the payment request cannot be created.

### Example request

This is an illustrative request. Prices and order/customer fields must be loaded and validated by Yopanaja's server; never trust totals sent by the browser.

```bash
curl --request POST \
  --url https://api.fintar.id/v1/transactions \
  --header 'Authorization: Bearer ft_test_REPLACE_WITH_TEST_KEY' \
  --header 'Content-Type: application/json' \
  --header 'Idempotency-Key: yopanaja-order-ORD-1234-attempt-1' \
  --data '{
    "order_items": [
      {
        "name": "Panel Pterodactyl 1GB",
        "price": 1000,
        "quantity": 1
      }
    ],
    "external_id": "ORD-1234",
    "payment_methods": ["qris"],
    "customer": {
      "name": "Test Customer",
      "email": "customer@example.com"
    }
  }'
```

`1000` above is only an illustrative test value, not a claim that Fintar accepts that amount for every account. Before offering QRIS or setting challenge prices, read the account's actual method limits using `GET /v1/payment_methods`.

### Expected response shape

A successful create returns HTTP `201`. A replay with the same idempotency key and identical body returns HTTP `200` and the original payment request.

Representative Direct API QRIS response (IDs, QR payload, amount, fee, and dates are examples):

```json
{
  "id": "payreq_example",
  "status": "pending",
  "payment_method": "qris",
  "amount": 1000,
  "fee": 0,
  "net": 1000,
  "currency": "IDR",
  "livemode": false,
  "checkout_url": "https://api.fintar.id/p/example-token",
  "payment": {
    "type": "qr",
    "qr_string": "000201010212..."
  },
  "instructions": {
    "title": "Cara membayar dengan QRIS",
    "steps": ["Ikuti instruksi pembayaran dari Fintar."]
  },
  "expires_at": "2026-12-31T12:05:00+07:00",
  "created_at": "2026-12-31T12:00:00+07:00",
  "paid_at": null
}
```

The response may omit `payment` until the payment rail has issued its payload. If it is absent, retrieve the transaction once using `GET /v1/transactions/{id}`; do not render a placeholder QR.

The Direct API QRIS payload is `payment.qr_string`, a raw EMV QRIS string. Encode it into a QR image in the browser with a QR-code library. The value is not an image URL.

### Retrieve transaction

```http
GET https://api.fintar.id/v1/transactions/{payment_request_id}
```

Use this for reconciliation or when a webhook is missing, not as a rapid polling loop. Fintar documents a limit of one read per second per transaction. The normal status signal is the `payment.paid` webhook.

### Read payment-method limits

```http
GET https://api.fintar.id/v1/payment_methods
Authorization: Bearer ft_test_...
```

Read the `qris` item in `data[]`, including:

- `min_amount`
- `max_amount`
- `required_customer_fields`
- `fee`
- `display_name`

Do not hardcode a QRIS minimum, maximum, or fee in Yopanaja. The values are account/method data and can change. Show a helpful validation message if the requested amount falls outside the current limits.

---

## 4. TypeScript reference implementation

The code below is the provider-level reference. Claude must adapt it to the actual framework and file structure selected for Yopanaja, while preserving the API contract and safeguards.

### 4.1 Server-only Fintar client

Suggested file: `src/server/payments/fintar/client.ts`

```ts
import { randomUUID } from "node:crypto";

const FINTAR_API_BASE = "https://api.fintar.id/v1";

type FintarPaymentMethod = {
  code: string;
  display_name: string;
  type: "qr" | "payment_code" | "redirect";
  min_amount: number;
  max_amount: number;
  required_customer_fields: string[];
  fee: {
    percent_bps: number;
    flat: number;
    label: string;
  };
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
  instructions?: {
    title: string;
    steps: string[];
  };
  expires_at: string;
  created_at: string;
  paid_at: string | null;
  external_id?: string;
};

type CreateQrisInput = {
  orderId: string;
  idempotencyKey: string;
  items: Array<{
    name: string;
    price: number;
    quantity: number;
  }>;
  customer: {
    name: string;
    email?: string;
    phone?: string;
  };
};

function getSandboxApiKey(): string {
  if (process.env.PAYMENT_PROVIDER !== "fintar") {
    throw new Error("Fintar is not the configured payment provider.");
  }

  if (process.env.PAYMENT_MODE !== "sandbox") {
    throw new Error("This Fintar integration supports Sandbox mode only.");
  }

  const key = process.env.FINTAR_SECRET_KEY;
  if (!key || !key.startsWith("ft_test_")) {
    throw new Error("A valid Fintar Sandbox key (ft_test_) is required.");
  }

  return key;
}

async function fintarRequest<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const apiKey = getSandboxApiKey();

  const response = await fetch(`${FINTAR_API_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      ...init.headers,
    },
    cache: "no-store",
  });

  const text = await response.text();
  let payload: unknown;

  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`Fintar returned non-JSON response (HTTP ${response.status}).`);
  }

  if (!response.ok) {
    const error = payload as {
      error?: { code?: string; message?: string; fields?: Record<string, string> };
    };
    const code = error?.error?.code ?? "fintar_request_failed";
    const message = error?.error?.message ?? `Fintar request failed (${response.status}).`;
    // Do not log credentials or full request headers.
    throw new Error(`${code}: ${message}`);
  }

  return payload as T;
}

export async function getQrisMethodLimits(): Promise<FintarPaymentMethod> {
  const result = await fintarRequest<{ data: FintarPaymentMethod[] }>(
    "/payment_methods",
    { method: "GET" },
  );

  const qris = result.data.find((method) => method.code === "qris");
  if (!qris) {
    throw new Error("QRIS is not currently available for this Fintar account.");
  }

  return qris;
}

export async function createFintarQrisPayment(
  input: CreateQrisInput,
): Promise<FintarTransaction> {
  if (!input.orderId || !input.idempotencyKey) {
    throw new Error("Order ID and idempotency key are required.");
  }

  if (!input.items.length) {
    throw new Error("At least one order item is required.");
  }

  const total = input.items.reduce((sum, item) => {
    if (
      !Number.isSafeInteger(item.price) ||
      item.price < 1 ||
      !Number.isSafeInteger(item.quantity) ||
      item.quantity < 1
    ) {
      throw new Error("Invalid order item price or quantity.");
    }
    return sum + item.price * item.quantity;
  }, 0);

  if (!Number.isSafeInteger(total)) {
    throw new Error("Order total is invalid.");
  }

  if (!input.customer.name?.trim()) {
    throw new Error("Customer name is required by Fintar.");
  }

  if (!input.customer.email?.trim() && !input.customer.phone?.trim()) {
    throw new Error("Fintar requires a customer email or phone number.");
  }

  const limits = await getQrisMethodLimits();
  if (total < limits.min_amount || total > limits.max_amount) {
    throw new Error(
      `QRIS amount must be between Rp${limits.min_amount} and Rp${limits.max_amount}.`,
    );
  }

  const body = {
    order_items: input.items,
    external_id: input.orderId,
    payment_methods: ["qris"],
    customer: {
      name: input.customer.name.trim(),
      ...(input.customer.email ? { email: input.customer.email.trim() } : {}),
      ...(input.customer.phone ? { phone: input.customer.phone.trim() } : {}),
    },
    // Intentionally omit "checkout": omission selects Fintar Direct API.
    // Intentionally omit "amount": Fintar calculates it from order_items.
  };

  const transaction = await fintarRequest<FintarTransaction>("/transactions", {
    method: "POST",
    headers: {
      "Idempotency-Key": input.idempotencyKey,
    },
    body: JSON.stringify(body),
  });

  if (transaction.livemode !== false) {
    throw new Error("Safety check failed: Fintar did not return a Sandbox transaction.");
  }

  if (
    transaction.payment &&
    (transaction.payment.type !== "qr" || !transaction.payment.qr_string)
  ) {
    throw new Error("Fintar did not return a valid QRIS payload.");
  }

  if (transaction.amount !== total) {
    throw new Error("Fintar amount does not match the server-calculated order total.");
  }

  return transaction;
}

export async function getFintarTransaction(
  paymentRequestId: string,
): Promise<FintarTransaction> {
  if (!/^payreq_[A-Za-z0-9_-]+$/.test(paymentRequestId)) {
    throw new Error("Invalid Fintar payment request ID.");
  }

  return fintarRequest<FintarTransaction>(
    `/transactions/${encodeURIComponent(paymentRequestId)}`,
    { method: "GET" },
  );
}

export function createPaymentAttemptIdempotencyKey(
  orderId: string,
  attemptId = randomUUID(),
): string {
  // Persist this key with the attempt and reuse it only for retries of that
  // same attempt. A new payment attempt after expiry needs a new attempt ID.
  return `yopanaja-${orderId}-${attemptId}`;
}
```

**Implementation notes:**

- Call `createFintarQrisPayment` only after loading the real order and current product prices from Supabase on the server.
- Never accept `price`, `amount`, or product description as authoritative values from the browser.
- Persist the idempotency key before calling Fintar, so retries reuse exactly the same key and request body.
- `external_id` is only a reference. It does not prevent duplicate payments.
- A new user-initiated payment attempt must have a new attempt ID/idempotency key.
- Persist the returned Fintar payment ID, `livemode`, status, amount, `checkout_url` (server-side only for Sandbox simulation), `expires_at`, and the safe QR payload as appropriate.
- Do not expose `FINTAR_SECRET_KEY` or the checkout token to the browser.

### 4.2 QR rendering in the frontend

Install:

```bash
npm install qrcode
npm install -D @types/qrcode
```

Example client-side rendering:

```ts
import QRCode from "qrcode";

export async function makeQrisDataUrl(qrString: string): Promise<string> {
  if (!qrString || typeof qrString !== "string") {
    throw new Error("QRIS payload is missing.");
  }

  return QRCode.toDataURL(qrString, {
    errorCorrectionLevel: "M",
    margin: 2,
    width: 320,
  });
}
```

The frontend should display:

- A clear `SANDBOX / TEST TRANSACTION` label.
- The QR image generated from `payment.qr_string`.
- Exact order ID and amount from the server-created order/transaction.
- Fintar `instructions.title` and `instructions.steps` when returned.
- Countdown based on the provider's `expires_at`, not a hardcoded timer.
- A message that Sandbox QRIS is intentionally non-payable and no real money moves.
- A pending state until a verified Sandbox webhook confirms the result.

If the QR expires, hide it and create a new payment attempt only when the buyer requests a retry. Do not silently create multiple payment requests.

---

## 5. Sandbox QRIS simulation

### Critical behavior

Fintar Sandbox payment requests use test data and move no real money. The QR/VA information is deliberately non-payable. A test QR cannot be paid by a normal bank or e-wallet application.

A test payment does not become successful automatically. Fintar provides a simulation endpoint that chooses the test outcome and then sends the corresponding signed test webhook.

### Official simulation endpoint

```http
POST https://api.fintar.id/api/v1/checkout/{token}/simulate-payment
Content-Type: application/json
```

Body for simulated success:

```json
{
  "outcome": "succeeded"
}
```

Body for simulated expiry:

```json
{
  "outcome": "expired"
}
```

The `{token}` comes from the path portion after `/p/` in the `checkout_url` returned by the Sandbox create response. The simulation endpoint is authorized by that checkout token itself; Fintar's documentation says it does not require the API key. It returns `404` for live payment tokens.

### TypeScript simulation helper

Suggested file: `src/server/payments/fintar/sandbox.ts`

```ts
type SandboxOutcome = "succeeded" | "expired";

function getCheckoutToken(checkoutUrl: string): string {
  const url = new URL(checkoutUrl);

  // Only accept the exact Fintar host/path from the saved API response.
  if (
    url.protocol !== "https:" ||
    url.hostname !== "api.fintar.id" ||
    !url.pathname.startsWith("/p/")
  ) {
    throw new Error("Unexpected Fintar checkout URL.");
  }

  const token = url.pathname.slice("/p/".length).split("/")[0];
  if (!token || !/^[A-Za-z0-9_-]+$/.test(token)) {
    throw new Error("Invalid Fintar Sandbox checkout token.");
  }

  return token;
}

export async function simulateFintarSandboxPayment(
  checkoutUrl: string,
  outcome: SandboxOutcome,
): Promise<void> {
  if (process.env.PAYMENT_MODE !== "sandbox") {
    throw new Error("Payment simulation is disabled outside Sandbox.");
  }

  const key = process.env.FINTAR_SECRET_KEY;
  if (!key?.startsWith("ft_test_")) {
    throw new Error("Sandbox simulation requires an ft_test_ key.");
  }

  if (outcome !== "succeeded" && outcome !== "expired") {
    throw new Error("Unsupported Sandbox outcome.");
  }

  const token = getCheckoutToken(checkoutUrl);
  const response = await fetch(
    `https://api.fintar.id/api/v1/checkout/${encodeURIComponent(token)}/simulate-payment`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ outcome }),
      cache: "no-store",
    },
  );

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Fintar Sandbox simulation failed (${response.status}): ${text}`);
  }
}
```

### Route security — mandatory

Expose simulation only through a server-side admin/test action, for example:

```text
POST /api/admin/orders/{orderId}/simulate-payment
```

Before calling the helper, the route MUST:

1. Authenticate the requester using Yopanaja's real admin authentication/authorization.
2. Load the order and its saved Fintar payment attempt from Supabase.
3. Confirm `PAYMENT_MODE=sandbox`.
4. Confirm `FINTAR_SECRET_KEY` begins with `ft_test_`.
5. Confirm the saved payment has `livemode=false`.
6. Confirm the provider is Fintar.
7. Confirm the payment is still eligible for simulation and belongs to this order.
8. Read `checkout_url` from the server-side database record; never accept an arbitrary checkout URL/token from the browser.
9. Permit only the supported outcomes `succeeded` and `expired`.
10. Rate-limit the action and audit who triggered it.

If Yopanaja's admin authentication has not yet been implemented, leave this route disabled. **Do not create an unauthenticated public “Mark as paid” or “Simulate success” endpoint.**

After simulation, do not update the order to paid directly in this route. Let the signed Fintar Sandbox webhook update the order. The route should return a message such as "Sandbox outcome requested; waiting for verified webhook."

This makes the simulated result follow the same webhook path as a test event and prevents the simulator from becoming a fake payment bypass.

---

## 6. Webhook configuration

### Dashboard setup

In Fintar's Developer area, while in **Sandbox mode**:

1. Add a webhook endpoint.
2. Set its public HTTPS URL to the deployed Yopanaja route, for example:
   `https://YOUR-VERCEL-DOMAIN/api/webhooks/fintar`
3. Subscribe to the payment events needed by the implementation (`payment.paid`, and optionally `payment.expired`, `payment.failed`).
4. Copy the endpoint's **Sandbox signing secret**.
5. Save it in Vercel as `FINTAR_WEBHOOK_SECRET`.
6. Test the endpoint using Fintar's dashboard test delivery.

Test and live webhook endpoints/secrets are separate. Do not use a live signing secret to verify test events or vice versa.

### Webhook headers

Fintar sends:

```http
Fintar-Signature-V1: t=<unix>,v1=<hex>[,v1=<hex>]
Fintar-Event-Id: evt_...
```

Use `Fintar-Signature-V1`. The older `Fintar-Signature` header is deprecated and must not be the basis for a new integration.

### Signature algorithm

Fintar signs:

```text
HMAC-SHA256(
  key = webhook_signing_secret,
  message = "<timestamp>.<raw HTTP request body>"
)
```

Requirements:

- Verify against the exact raw request body bytes, before JSON parsing.
- Reject timestamps more than 300 seconds from server time.
- Parse every `v1=` entry. During 24-hour secret rotation, two signatures may be present; accept if any valid signature matches the configured current/previous secret as appropriate.
- Compare using constant-time comparison.
- Reject invalid/missing signatures.
- Do not use the deprecated body-only signature header.

### TypeScript signature verifier

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyFintarSignatureV1(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = 300,
): boolean {
  if (!signatureHeader || !secret) return false;

  const parts = signatureHeader.split(",").map((part) => part.trim());
  const timestampPart = parts.find((part) => part.startsWith("t="));
  const timestamp = timestampPart ? Number(timestampPart.slice(2)) : NaN;

  if (!Number.isInteger(timestamp)) return false;
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) return false;

  const suppliedSignatures = parts
    .filter((part) => part.startsWith("v1="))
    .map((part) => part.slice(3))
    .filter((hex) => /^[0-9a-f]{64}$/i.test(hex));

  if (suppliedSignatures.length === 0) return false;

  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest();

  return suppliedSignatures.some((hex) => {
    const supplied = Buffer.from(hex, "hex");
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
  });
}
```

### Vercel Node function raw-body requirement

For a Vercel Node API route using the `req`/`res` interface, disable automatic body parsing for this function and read the raw request stream before parsing JSON.

Example helper:

```ts
import type { IncomingMessage } from "node:http";

export async function readRawBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];

  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  return Buffer.concat(chunks);
}
```

For the Vercel Node function:

```ts
export const config = {
  api: {
    bodyParser: false,
  },
};
```

Adapt the exact route configuration to the framework chosen by Yopanaja. Do not parse and re-stringify JSON before signature verification.

### Webhook payload example

```json
{
  "id": "evt_example",
  "type": "payment.paid",
  "livemode": false,
  "created_at": "2026-12-31T12:05:00+07:00",
  "data": {
    "payment_request_id": "payreq_example",
    "external_id": "ORD-1234",
    "amount": 1000,
    "fee": 0,
    "net": 1000,
    "currency": "IDR",
    "customer": {
      "name": "Test Customer",
      "email": "customer@example.com"
    },
    "paid_at": "2026-12-31T12:04:58+07:00",
    "status": "succeeded"
  }
}
```

Example values only. The real signed event is authoritative.

### Webhook processing rules

For every webhook:

1. Read raw body.
2. Verify `Fintar-Signature-V1`.
3. Parse JSON only after successful signature verification.
4. Check `Fintar-Event-Id` matches body `id` if the header is present.
5. Check `livemode === false` for this Sandbox-only endpoint.
6. Recognize the event type.
7. Correlate `data.payment_request_id` and/or `data.external_id` to the saved Yopanaja payment attempt.
8. Compare currency and amount to the expected server-side order/payment record.
9. Deduplicate by event `id` using a database unique constraint.
10. Apply the order/payment transition atomically in Supabase.
11. Return a 2xx response for an accepted/duplicate/ignored verified event.

For an unknown but correctly signed event type, safely acknowledge with 2xx and log only non-sensitive metadata. Do not cause repeated webhook retries just because Yopanaja does not use that event.

### Event behavior and ordering

Fintar documents these payment events:

- `payment.paid`: the payment is confirmed. For the order, this is the paid signal.
- `payment.expired`: payment request expired.
- `payment.failed`: the rail reported a terminal failure at that point.
- `payment.updated`: used for platform delivery-date changes; not needed for the current merchant Direct API flow.

Important: Fintar documents that an `expired` or `failed` event can be followed by `payment.paid` if a payment settled before its expiry/failure processing completed. Therefore:

- Do not design a state machine that permanently blocks a later verified `payment.paid`.
- A verified `payment.paid` may transition an order from an earlier `expired` or `failed` state to paid.
- Never let an older/non-paid event overwrite an already succeeded/paid order.
- If fulfillment was already released/cancelled, use an explicit recovery/manual-review path; do not silently discard a valid late payment.
- Webhook delivery is at-least-once. The same `event.id` can be resent. Deduplicate with a unique index/constraint.
- A webhook endpoint must respond 2xx after successful handling. Fintar retries failed deliveries with backoff and can pause an endpoint after repeated failures.

### Database requirements

At minimum, persist:

- Fintar transaction ID (`payreq_...`)
- Yopanaja order ID
- provider name (`fintar`)
- `livemode` boolean
- current provider status
- amount/currency
- `expires_at`, `paid_at`
- server-side checkout URL/token for Sandbox simulator only (never return token to public clients)
- webhook event IDs in a deduplication table with a unique constraint on provider + event ID

Use a transaction-safe Supabase RPC/Postgres function or an equivalent atomic database operation for event deduplication and order update. Do not perform a separate "check then insert" without a unique constraint; concurrent duplicate webhooks can race.

---

## 7. Payment lifecycle for Yopanaja

```text
Guest selects product
        |
        v
Server loads product and price from Supabase
        |
        v
Server creates Yopanaja order (pending)
        |
        v
Server creates Fintar QRIS transaction
        |
        v
Persist Fintar transaction + QR payload + expiry
        |
        v
Frontend displays Sandbox-labelled QRIS
        |
        +------------------------------+
        |                              |
        v                              v
Admin/test action asks Fintar      QR expires / outcome
Sandbox simulator for outcome      becomes expired
        |                              |
        v                              v
Fintar sends signed webhook        signed expired event
        |                              |
        v                              v
Verify signature + correlate       update eligible state
+ deduplicate event                (can still later become paid)
        |
        v
Mark order paid only from verified
payment.paid event (livemode=false)
        |
        v
Show Sandbox receipt / allow eligible review
```

A Sandbox success is a successful **test transaction**, not a real payment and not money received in a merchant bank account. Display a permanent `SANDBOX / TEST — NO REAL MONEY MOVED` label on the receipt and relevant admin/reporting surfaces.

---

## 8. Suggested API routes inside Yopanaja

Adapt paths to the chosen framework, but keep the separation:

| Route | Purpose | Access |
|---|---|---|
| `POST /api/orders` | Create order using server-side catalog/prices | Guest-safe, validated and rate-limited |
| `POST /api/orders/:id/payment` | Create Fintar QRIS attempt | Guest order capability / authorized owner |
| `GET /api/orders/:id` | Read safe order/payment status | Guest order capability / authorized owner |
| `POST /api/webhooks/fintar` | Verify and process Fintar webhooks | Public HTTPS endpoint; signature-protected |
| `POST /api/admin/orders/:id/simulate-payment` | Trigger Sandbox outcome via Fintar | Admin only; Sandbox only |

Do not expose a generic public endpoint that accepts a Fintar checkout token or sets an order to paid.

---

## 9. QRIS minimum amount and challenge pricing

Do not assume the minimum is Rp1, Rp500, or any other fixed number.

Fintar's official OpenAPI defines `min_amount` and `max_amount` on each account's payment-method response. Read the `qris` method from `GET /v1/payment_methods`, and enforce the returned range.

If Yopanaja's intended challenge price is below the current QRIS `min_amount`, do not silently increase/decrease the amount or claim QRIS is ready. Either:

- choose a challenge price that is valid for the current Sandbox account's published limits, or
- keep the payment flow demonstrable using an explicitly separate local/test fixture that is clearly not a Fintar QRIS transaction.

The actual provider response and documented method limits determine the allowed amount.

---

## 10. Failure and edge-case handling

Handle at least:

- Missing/invalid `ft_test_` key
- Missing webhook signing secret
- QRIS disabled for the Fintar account
- Amount below `min_amount` or above `max_amount`
- Customer name missing
- Customer email and phone both missing
- Fintar `401`, `409 idempotency_conflict`, `422`, `429`, and `5xx`
- Timeout/network failure during create (retry only with the same idempotency key and identical body)
- Create succeeded at Fintar but Yopanaja timed out before persisting response (recover using the same idempotency key and original identical request)
- Missing `payment` payload in create response (retrieve transaction once)
- QR expired
- Duplicate webhook event
- Invalid signature
- Old webhook timestamp
- Test/live `livemode` mismatch
- Amount/order ID/payment ID mismatch
- Expired/failed event followed by paid event
- Webhook retries and delayed delivery
- Simulation request rejected or checkout token invalid

Do not expose provider stack traces, raw response bodies, signing secrets, or API credentials to the browser.

---

## 11. Testing checklist

Use only Fintar Sandbox.

- [ ] `ft_test_` key is loaded server-side.
- [ ] App rejects missing key and rejects `ft_live_` key.
- [ ] `GET /v1/payment_methods` returns QRIS limits and the UI/code uses them.
- [ ] Valid server-side order creates one Fintar QRIS transaction.
- [ ] Request omits `checkout` and therefore uses Direct API.
- [ ] Create request sends `payment_methods: ["qris"]`.
- [ ] Idempotent retry returns the same Fintar payment request and does not duplicate it.
- [ ] A new attempt after expiry uses a new idempotency key.
- [ ] QR image is generated from the exact `payment.qr_string`.
- [ ] Sandbox QR clearly says it cannot be paid with a real bank/e-wallet app.
- [ ] Missing payment payload is handled without showing a fake QR.
- [ ] QR expiry uses provider `expires_at`.
- [ ] Admin-only simulator accepts `succeeded` and `expired`.
- [ ] Simulator rejects any live-mode record and is disabled outside Sandbox.
- [ ] Simulator cannot set order to paid directly.
- [ ] Fintar emits a signed Sandbox webhook after simulated success.
- [ ] Valid `Fintar-Signature-V1` is accepted.
- [ ] Invalid signature and timestamp older than 5 minutes are rejected.
- [ ] Raw request bytes are used for signature verification.
- [ ] Duplicate event ID does not duplicate side effects.
- [ ] Amount, currency, order ID, payment ID, and `livemode` are checked.
- [ ] Late `payment.paid` after expired/failed can be reconciled safely.
- [ ] No `ft_test_` or webhook secret is exposed in the client bundle.
- [ ] Receipt/report says Sandbox and no real money moved.

---

## 12. Non-negotiable instructions for Claude

1. Implement Fintar Direct API only for this phase.
2. Use the exact endpoint, headers, request fields, and response fields in this file.
3. Use a test key beginning with `ft_test_`; never use live credentials.
4. Use `GET /v1/payment_methods` for the account's actual QRIS min/max and required customer fields. Never hardcode a minimum.
5. Omit the `checkout` object for Direct API.
6. Render QR from `payment.qr_string`.
7. Use `Fintar-Signature-V1` and the exact raw-body HMAC verification described here.
8. Treat `payment.paid` as the confirmed payment event, and process it idempotently.
9. The Sandbox simulation endpoint may only be called by a server-side admin-only action, with an existing verified admin authorization system.
10. The simulator must never update an order to paid directly. The signed Sandbox webhook must do that.
11. The Sandbox QR is intentionally non-payable. Make the UI clear about this.
12. No local fake success path may be represented as a Fintar transaction.
13. Do not implement live mode yet.
14. Do not add Telegram or any Telegram-related code.
15. If a required Yopanaja business rule or database schema is not yet defined, add a clearly identified TODO rather than inventing it.

**Definition of done:** A developer can deploy Yopanaja with a Fintar test key and test webhook secret, create a Sandbox QRIS transaction, view the dummy QR in Yopanaja, trigger a protected Fintar Sandbox outcome, receive and verify the real signed Sandbox webhook, and see the order move to a clearly labelled test-paid state — without moving real money.
