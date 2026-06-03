import express from "express";
import { fetchAllOrders, fetchOrderByName } from "./shopify.js";
import { toRecord, summarize, classifyOrder, paymentCode } from "./classify.js";

const app = express();
app.use(express.json());
const PORT = process.env.PORT || 3000;

app.get("/health", (_req, res) => res.json({ ok: true }));

/**
 * POST /api/orders/payment
 *
 * Body: { "code": "1007" }   (order code/name, with or without the leading "#")
 *
 * Response:
 *   { "code": "#1007", "payment": 0, ... }
 * where payment is:
 *   0 -> third_party (Xendit)
 *   1 -> native_shopify_payments (Airwallex / Shopify Payments)
 *   null -> other / unknown gateway
 */
app.post("/api/orders/payment", async (req, res) => {
  try {
    const code = req.body?.code;
    if (code === undefined || code === null || String(code).trim() === "") {
      return res
        .status(400)
        .json({ error: 'Request body must include "code", e.g. { "code": "1007" }' });
    }

    const order = await fetchOrderByName(code);
    if (!order) {
      return res.status(404).json({ error: `Order not found for code: ${code}` });
    }

    const c = classifyOrder(order);
    res.json({
      code: order.name,
      payment: paymentCode(c.channel), // 0 = third_party, 1 = native_shopify_payments
      paymentChannel: c.channel,
      paymentMethod: c.method,
      gateways: c.gateways,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/orders/payment-methods
 *
 * Fetches orders and classifies each by payment path
 * (xendit / airwallex / shopify_payments / other).
 *
 * Query params (all optional):
 *   channel  filter result to a channel: third_party | native_shopify_payments | other
 *   method   filter result to a method:  xendit | airwallex | shopify_payments | ...
 *   gateway  Shopify-side search filter, e.g. ?gateway=xendit (server-side, faster)
 *   since    ISO date; only orders created on/after this date (e.g. 2025-01-01)
 *   max      safety cap on number of orders fetched (0 = all)
 *   summary  "true" -> return only the aggregate counts, no per-order list
 */
app.get("/api/orders/payment-methods", async (req, res) => {
  try {
    const { channel, method, gateway, since, max, summary } = req.query;

    // Build a Shopify search-syntax query for server-side filtering.
    const parts = [];
    if (gateway) parts.push(`gateway:${gateway}`);
    if (since) parts.push(`created_at:>=${since}`);
    const searchQuery = parts.length ? parts.join(" AND ") : null;

    const orders = await fetchAllOrders({
      searchQuery,
      max: Number(max) || 0,
    });

    let records = orders.map(toRecord);
    if (channel) records = records.filter((r) => r.paymentChannel === channel);
    if (method) records = records.filter((r) => r.paymentMethod === method);

    const body = { summary: summarize(records) };
    if (summary !== "true") body.orders = records;

    res.json(body);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`Payment-detection API listening on http://localhost:${PORT}`);
  console.log(`Try: http://localhost:${PORT}/api/orders/payment-methods?summary=true`);
});
