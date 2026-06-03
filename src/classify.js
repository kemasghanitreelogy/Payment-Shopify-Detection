// Payment-path classification for Shopify orders.
//
// Two payment routes need to be distinguished:
//   1. Xendit  -> a THIRD-PARTY payment provider (separate gateway/app).
//   2. Airwallex / Shopify Payments -> the NATIVE Shopify checkout route.
//
// Detection uses two independent signals on every order:
//   - order.paymentGatewayNames  (human-readable gateway labels)
//   - order.transactions[].gateway / formattedGateway (per-transaction gateway)
// We lower-case and combine both so a match in either signal is caught.
//
// The keyword tables below are the ONLY thing you should need to tweak if a
// store reports a gateway under a different label.

const RULES = [
  {
    method: "xendit",
    channel: "third_party",
    label: "Xendit (third-party)",
    keywords: ["xendit"],
  },
  {
    method: "airwallex",
    channel: "native_shopify_payments",
    label: "Airwallex (native Shopify Payments)",
    keywords: ["airwallex"],
  },
  {
    method: "shopify_payments",
    channel: "native_shopify_payments",
    label: "Shopify Payments (native)",
    keywords: ["shopify_payments", "shopify payments"],
  },
];

/**
 * Collect every gateway signal on an order, lower-cased.
 * @returns {string[]}
 */
function gatewaySignals(order) {
  const fromNames = order.paymentGatewayNames || [];
  const fromTx = (order.transactions || []).flatMap((t) =>
    [t.gateway, t.formattedGateway].filter(Boolean)
  );
  return [...fromNames, ...fromTx].map((s) => String(s).toLowerCase());
}

/**
 * Classify one order's payment path.
 * @returns {{method:string, channel:string, label:string, matched:string, gateways:string[]}}
 */
export function classifyOrder(order) {
  const signals = gatewaySignals(order);
  const haystack = signals.join(" | ");

  for (const rule of RULES) {
    const hit = rule.keywords.find((k) => haystack.includes(k));
    if (hit) {
      return {
        method: rule.method,
        channel: rule.channel,
        label: rule.label,
        matched: hit,
        gateways: [...new Set(signals)],
      };
    }
  }

  return {
    method: signals[0] || "unknown",
    channel: "other",
    label: signals[0] ? `Other (${signals[0]})` : "Unknown",
    matched: null,
    gateways: [...new Set(signals)],
  };
}

/**
 * Build a compact, API-friendly record for one order.
 */
export function toRecord(order) {
  const c = classifyOrder(order);
  const money = order.totalPriceSet?.shopMoney;
  return {
    id: order.id,
    name: order.name,
    createdAt: order.createdAt,
    financialStatus: order.displayFinancialStatus,
    total: money ? `${money.amount} ${money.currencyCode}` : null,
    paymentMethod: c.method, // xendit | airwallex | shopify_payments | <other> | unknown
    paymentChannel: c.channel, // third_party | native_shopify_payments | other
    paymentLabel: c.label,
    gateways: c.gateways, // raw gateway signals seen on the order
  };
}

/**
 * Map a payment channel to the numeric code requested by the API:
 *   0 -> third_party (e.g. Xendit)
 *   1 -> native_shopify_payments (e.g. Airwallex-backed Shopify Payments)
 *   null -> anything else / unknown
 */
export function paymentCode(channel) {
  if (channel === "third_party") return 0;
  if (channel === "native_shopify_payments") return 1;
  return null;
}

/**
 * Summarize a list of order records into counts per method and per channel.
 */
export function summarize(records) {
  const byMethod = {};
  const byChannel = {};
  for (const r of records) {
    byMethod[r.paymentMethod] = (byMethod[r.paymentMethod] || 0) + 1;
    byChannel[r.paymentChannel] = (byChannel[r.paymentChannel] || 0) + 1;
  }
  return { totalOrders: records.length, byMethod, byChannel };
}
