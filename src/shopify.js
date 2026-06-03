// Thin Shopify Admin GraphQL client + order pagination.

const SHOP = process.env.SHOPIFY_SHOP;
const TOKEN = process.env.SHOPIFY_ACCESS_TOKEN;
const API_VERSION = process.env.SHOPIFY_API_VERSION || "2025-01";

if (!SHOP || !TOKEN) {
  throw new Error(
    "Missing SHOPIFY_SHOP or SHOPIFY_ACCESS_TOKEN. Set them in your .env file."
  );
}

const ENDPOINT = `https://${SHOP}/admin/api/${API_VERSION}/graphql.json`;

/**
 * Execute a single GraphQL request against the Admin API.
 * Retries once on 429 (throttled) using the Retry-After header.
 */
export async function graphql(query, variables = {}) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Access-Token": TOKEN,
      },
      body: JSON.stringify({ query, variables }),
    });

    if (res.status === 429) {
      const wait = Number(res.headers.get("Retry-After") || 2) * 1000;
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Shopify HTTP ${res.status}: ${text}`);
    }

    const json = await res.json();
    if (json.errors) {
      throw new Error(`Shopify GraphQL error: ${JSON.stringify(json.errors)}`);
    }
    // Respect cost-based throttling: if we are nearly out of budget, pause.
    const cost = json.extensions?.cost?.throttleStatus;
    if (cost && cost.currentlyAvailable < cost.maximumAvailable * 0.15) {
      const restore = cost.restoreRate || 50;
      await new Promise((r) => setTimeout(r, (cost.maximumAvailable * 0.3) / restore * 1000));
    }
    return json.data;
  }
  throw new Error("Shopify request throttled too many times.");
}

const ORDERS_QUERY = `
  query OrdersWithPaymentGateway($cursor: String, $query: String) {
    orders(first: 100, after: $cursor, sortKey: CREATED_AT, query: $query) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        name
        createdAt
        displayFinancialStatus
        paymentGatewayNames
        totalPriceSet { shopMoney { amount currencyCode } }
        transactions(first: 10) {
          id
          kind
          status
          gateway
          formattedGateway
          paymentId
        }
      }
    }
  }
`;

/**
 * Fetch ALL orders (auto-paginated). Optional `searchQuery` uses Shopify
 * search syntax, e.g. "gateway:xendit" or "created_at:>2025-01-01".
 *
 * @param {object} opts
 * @param {string} [opts.searchQuery] Shopify search-syntax filter.
 * @param {number} [opts.max] Stop after this many orders (safety cap; 0 = no cap).
 */
export async function fetchAllOrders({ searchQuery = null, max = 0 } = {}) {
  const orders = [];
  let cursor = null;
  let hasNext = true;

  while (hasNext) {
    const data = await graphql(ORDERS_QUERY, { cursor, query: searchQuery });
    const conn = data.orders;
    orders.push(...conn.nodes);
    hasNext = conn.pageInfo.hasNextPage;
    cursor = conn.pageInfo.endCursor;
    if (max && orders.length >= max) {
      return orders.slice(0, max);
    }
  }
  return orders;
}

/**
 * Fetch a single order by its code/name (e.g. "1007" or "#1007").
 * Tries the code as-given, then with the leading "#" toggled, since Shopify
 * stores order names like "#1007".
 *
 * @param {string} code
 * @returns {Promise<object|null>} the order node, or null if not found.
 */
export async function fetchOrderByName(code) {
  const raw = String(code).trim();
  const candidates = raw.startsWith("#")
    ? [raw, raw.slice(1)]
    : [`#${raw}`, raw];

  for (const c of candidates) {
    // Quote the value so names containing '#' are matched literally.
    const orders = await fetchAllOrders({ searchQuery: `name:"${c}"`, max: 1 });
    if (orders.length) return orders[0];
  }
  return null;
}
