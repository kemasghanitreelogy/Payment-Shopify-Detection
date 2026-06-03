# Payment-Shopify-Detection

An API endpoint that fetches Shopify orders and classifies each one by the payment
path it went through:

- **Xendit** — a third-party payment provider (`paymentChannel: third_party`)
- **Airwallex / Shopify Payments** — the native Shopify checkout route
  (`paymentChannel: native_shopify_payments`)
- anything else falls under `paymentChannel: other`

## How detection works

Each order exposes two gateway signals via the Admin GraphQL API:

- `order.paymentGatewayNames`
- `order.transactions[].gateway` / `formattedGateway`

Both are lower-cased and combined, then matched against keyword rules in
[`src/classify.js`](src/classify.js). To support a gateway that reports under a
different label, just add a keyword there — that file is the single source of truth.

## Setup

1. Requires Node.js 20+.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Configure `.env` (copy from `.env.example`). **You must set `SHOPIFY_SHOP`**
   to your real `*.myshopify.com` domain. The access token is already filled in.

## Run locally

```bash
npm start
```

The server listens on `http://localhost:3000` (fixed; no `PORT` env var).

## Deploy to Vercel

This is a plain Express app — Vercel auto-detects it (no `vercel.json`, no `api/`
folder). `src/server.js` does `export default app`, which Vercel runs as a
serverless function; the `app.listen()` call only runs for local `npm start`.

1. In the Vercel project, set Environment Variables:
   `SHOPIFY_SHOP`, `SHOPIFY_ACCESS_TOKEN`, `SHOPIFY_API_VERSION`.
   (These come from `.env` locally; `.env` is gitignored and not deployed.)
2. Deploy:
   ```bash
   vercel          # preview
   vercel --prod   # production
   ```

## Endpoint

### `GET /api/orders/payment-methods`

Returns a summary plus a per-order classification list.

Query params (all optional):

| Param     | Example                | Meaning                                                        |
|-----------|------------------------|----------------------------------------------------------------|
| `summary` | `?summary=true`        | Return only aggregate counts (no per-order list)               |
| `channel` | `?channel=third_party` | Filter to `third_party` / `native_shopify_payments` / `other`  |
| `method`  | `?method=xendit`       | Filter to a specific method (client-side; **recommended**)     |
| `gateway` | `?gateway=shopify_payments` | **Server-side** Shopify filter. Must be the *exact* gateway label, so it matches `shopify_payments` but NOT `xendit` (whose label is `Xendit Payment Gateway (New)`). Use `method=` for Xendit. |
| `since`   | `?since=2025-01-01`    | Only orders created on/after this date                         |
| `max`     | `?max=500`             | Safety cap on orders fetched (`0` = all)                       |

### Example responses

Summary only:
```bash
curl "http://localhost:3000/api/orders/payment-methods?summary=true"
```
```json
{
  "summary": {
    "totalOrders": 1240,
    "byMethod":  { "xendit": 815, "airwallex": 402, "shopify_payments": 18, "unknown": 5 },
    "byChannel": { "third_party": 815, "native_shopify_payments": 420, "other": 5 }
  }
}
```

Only Xendit orders (server-side filtered):
```bash
curl "http://localhost:3000/api/orders/payment-methods?gateway=xendit"
```

Each order record looks like:
```json
{
  "id": "gid://shopify/Order/1234567890",
  "name": "#1001",
  "createdAt": "2025-05-02T09:14:00Z",
  "financialStatus": "PAID",
  "total": "250000.00 IDR",
  "paymentMethod": "xendit",
  "paymentChannel": "third_party",
  "paymentLabel": "Xendit (third-party)",
  "gateways": ["xendit"]
}
```

### `POST /api/orders/payment`

Look up **one order by its code** and return a numeric payment flag.

Request body:
```json
{ "code": "1007" }
```
(`code` may include or omit the leading `#`.)

Response:
```json
{
  "code": "#1007",
  "payment": 0,
  "paymentChannel": "third_party",
  "paymentMethod": "xendit",
  "gateways": ["xendit payment gateway (new)"]
}
```

`payment` values:

| Value  | Meaning                                            |
|--------|----------------------------------------------------|
| `0`    | `third_party` (e.g. Xendit)                        |
| `1`    | `native_shopify_payments` (Airwallex / Shopify Payments) |
| `null` | other / unknown gateway                            |

Errors: `400` if `code` is missing, `404` if no order matches.

Example:
```bash
curl -X POST http://localhost:3000/api/orders/payment \
  -H "Content-Type: application/json" \
  -d '{"code":"1007"}'
```

## Gateway labels seen in this store

Verified against live data (`prkdg7-jt.myshopify.com`, 7,020 orders):

| Raw gateway label                | Method             | Channel                   |
|----------------------------------|--------------------|---------------------------|
| `Xendit Payment Gateway (New)`   | `xendit`           | `third_party`             |
| `shopify_payments`               | `shopify_payments` | `native_shopify_payments` |

Note: **Airwallex does not appear as its own gateway** — it is the processor
*behind* native Shopify Payments, so those orders are labelled `shopify_payments`.
The `airwallex` keyword rule in `classify.js` stays in place in case a store
exposes it directly.

## Notes

- Reading all orders beyond 60 days requires the `read_all_orders` scope — your
  token has it.
- The client auto-paginates and backs off on Shopify rate limits.
