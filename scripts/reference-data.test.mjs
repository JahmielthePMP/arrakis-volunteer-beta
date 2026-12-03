import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import {
  assertReferenceProviderConfig,
  getReferenceProvider,
  REFERENCE_CACHE_MAX_ENTRIES,
  ReferenceConfigError,
  __resetReferenceCacheForTests,
  __setReferenceClockForTests,
} from "../server/src/reference-data.ts";

// All tests mock fetch and the clock. No network requests and no database access.

const realFetch = globalThis.fetch;
const originalProviderEnv = process.env.ARRAKIS_REFERENCE_PROVIDER;

let now = 1_000_000;
let fetchCalls = 0;
let fetchHandler = () => jsonResponse({}, 500);

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const validDepth = () => ({
  lastUpdateId: 42,
  bids: [["100", "1"]],
  asks: [["101", "1"]],
});

const validKlines = () => [[1000, "1", "2", "0.5", "1.5", "10", 2000]];

beforeEach(() => {
  now = 1_000_000;
  fetchCalls = 0;
  fetchHandler = () => jsonResponse({}, 500);
  globalThis.fetch = async (input) => {
    fetchCalls += 1;
    return fetchHandler(String(input));
  };
  __setReferenceClockForTests(() => now);
  __resetReferenceCacheForTests();
  process.env.ARRAKIS_REFERENCE_PROVIDER = "binance";
});

afterEach(() => {
  globalThis.fetch = realFetch;
  __setReferenceClockForTests(null);
  __resetReferenceCacheForTests();
  if (originalProviderEnv === undefined) {
    delete process.env.ARRAKIS_REFERENCE_PROVIDER;
  } else {
    process.env.ARRAKIS_REFERENCE_PROVIDER = originalProviderEnv;
  }
});

// ---------------------------------------------------------------------------
// Response validation
// ---------------------------------------------------------------------------

test("valid order book is returned as live with null warning", async () => {
  fetchHandler = () => jsonResponse(validDepth());
  const provider = getReferenceProvider();

  const result = await provider.fetchOrderBook("SOL", 5);

  assert.equal(result.data.lastUpdateId, 42);
  assert.equal(result.metadata.status, "live");
  assert.equal(result.metadata.warning, null);
  assert.equal(result.metadata.source, "binance");
  assert.equal(result.metadata.sourceTimestamp, null);
  assert.equal(typeof result.metadata.receivedAt, "string");
  assert.equal(result.metadata.ageMs, 0);
});

test("crossed order book is rejected", async () => {
  fetchHandler = () =>
    jsonResponse({ lastUpdateId: 1, bids: [["101", "1"]], asks: [["100", "1"]] });

  await assert.rejects(
    getReferenceProvider().fetchOrderBook("SOL", 5),
    /crossed or inconsistent/,
  );
});

test("non-positive price is rejected", async () => {
  fetchHandler = (url) =>
    url.includes("/ticker/24hr")
      ? jsonResponse({ lastPrice: "0", priceChangePercent: "1" })
      : jsonResponse({ bidPrice: "99", askPrice: "101" });

  await assert.rejects(
    getReferenceProvider().fetchPrices(["SOL"]),
    /non-positive last price/,
  );
});

test("inconsistent candle is rejected", async () => {
  // high below close violates OHLC consistency.
  fetchHandler = () => jsonResponse([[1000, "1", "1", "0.5", "1.5", "10", 2000]]);

  await assert.rejects(
    getReferenceProvider().fetchKlines("SOL", "1m", 1),
    /inconsistent candle data/,
  );
});

test("valid prices are returned for each requested asset", async () => {
  fetchHandler = (url) =>
    url.includes("/ticker/24hr")
      ? jsonResponse({ lastPrice: "100", priceChangePercent: "1.5" })
      : jsonResponse({ bidPrice: "99", askPrice: "101" });

  const result = await getReferenceProvider().fetchPrices(["SOL"]);

  assert.equal(result.data.length, 1);
  assert.equal(result.data[0].symbol, "SOLUSDT");
  assert.equal(result.data[0].price, 100);
  assert.equal(result.metadata.status, "live");
});

// ---------------------------------------------------------------------------
// Cache hit, expiry and deduplication
// ---------------------------------------------------------------------------

test("fresh cache entry is served without a second upstream call", async () => {
  fetchHandler = () => jsonResponse(validDepth());
  const provider = getReferenceProvider();

  await provider.fetchOrderBook("SOL", 5);
  now += 1_000; // within the 3-second TTL
  const second = await provider.fetchOrderBook("SOL", 5);

  assert.equal(fetchCalls, 1);
  assert.equal(second.metadata.status, "live");
  assert.equal(second.metadata.ageMs, 1_000);
});

test("expired entry triggers a new upstream call", async () => {
  fetchHandler = () => jsonResponse(validDepth());
  const provider = getReferenceProvider();

  await provider.fetchOrderBook("SOL", 5);
  now += 3_001; // past the 3-second TTL
  await provider.fetchOrderBook("SOL", 5);

  assert.equal(fetchCalls, 2);
});

test("concurrent identical requests share one upstream call", async () => {
  fetchHandler = () => jsonResponse(validDepth());
  const provider = getReferenceProvider();

  const [a, b] = await Promise.all([
    provider.fetchOrderBook("SOL", 5),
    provider.fetchOrderBook("SOL", 5),
  ]);

  assert.equal(fetchCalls, 1);
  assert.equal(a.metadata.status, "live");
  assert.equal(b.metadata.status, "live");
});

// ---------------------------------------------------------------------------
// Stale fallback and warnings
// ---------------------------------------------------------------------------

test("upstream failure within stale window returns stale with a warning", async () => {
  const provider = getReferenceProvider();
  fetchHandler = () => jsonResponse(validDepth());
  await provider.fetchOrderBook("SOL", 5);

  now += 4_000; // past the 3-second TTL, inside the 10-second stale window
  fetchHandler = () => jsonResponse({}, 503);
  const result = await provider.fetchOrderBook("SOL", 5);

  assert.equal(result.metadata.status, "stale");
  assert.notEqual(result.metadata.status, "live");
  assert.equal(typeof result.metadata.warning, "string");
  assert.match(result.metadata.warning, /last successful binance data/);
  assert.equal(result.data.lastUpdateId, 42);
});

test("upstream failure beyond stale window throws", async () => {
  const provider = getReferenceProvider();
  fetchHandler = () => jsonResponse(validDepth());
  await provider.fetchOrderBook("SOL", 5);

  now += 20_000; // past TTL plus stale window
  fetchHandler = () => jsonResponse({}, 503);

  await assert.rejects(provider.fetchOrderBook("SOL", 5), /HTTP 503/);
});

test("unavailable upstream with no cache throws", async () => {
  fetchHandler = () => jsonResponse({}, 503);

  await assert.rejects(
    getReferenceProvider().fetchOrderBook("SOL", 5),
    /HTTP 503/,
  );
});

test("stale fallback warning is null for a successful refetch", async () => {
  const provider = getReferenceProvider();
  fetchHandler = () => jsonResponse(validDepth());
  await provider.fetchOrderBook("SOL", 5);

  now += 4_000;
  const refreshed = await provider.fetchOrderBook("SOL", 5);

  assert.equal(refreshed.metadata.status, "live");
  assert.equal(refreshed.metadata.warning, null);
});

// ---------------------------------------------------------------------------
// Cache size cap
// ---------------------------------------------------------------------------

test("cache evicts oldest entries once the size cap is exceeded", async () => {
  fetchHandler = () => jsonResponse(validKlines());
  const provider = getReferenceProvider();

  // Fill to one entry over the cap. Each limit value is a distinct key.
  for (let limit = 1; limit <= REFERENCE_CACHE_MAX_ENTRIES + 1; limit += 1) {
    await provider.fetchKlines("SOL", "1m", limit);
  }
  const callsBeforeProbe = fetchCalls;

  // The oldest key (limit 1) was evicted, so this must hit upstream again.
  await provider.fetchKlines("SOL", "1m", 1);

  assert.equal(fetchCalls, callsBeforeProbe + 1);
});

// ---------------------------------------------------------------------------
// Provider configuration
// ---------------------------------------------------------------------------

test("valid provider configuration passes without any network request", () => {
  process.env.ARRAKIS_REFERENCE_PROVIDER = "binance";

  assert.doesNotThrow(() => assertReferenceProviderConfig());
  assert.equal(fetchCalls, 0);
});

test("default provider (unset variable) is accepted", () => {
  delete process.env.ARRAKIS_REFERENCE_PROVIDER;

  assert.doesNotThrow(() => assertReferenceProviderConfig());
  assert.equal(fetchCalls, 0);
});

test("unsupported provider fails startup validation with ReferenceConfigError", () => {
  process.env.ARRAKIS_REFERENCE_PROVIDER = "coinbase";

  assert.throws(
    () => assertReferenceProviderConfig(),
    (error) => error instanceof ReferenceConfigError,
  );
  assert.equal(fetchCalls, 0);
});

test("unsupported provider is rejected at request time as a config error", () => {
  process.env.ARRAKIS_REFERENCE_PROVIDER = "kraken";

  assert.throws(
    () => getReferenceProvider(),
    (error) => error instanceof ReferenceConfigError,
  );
  assert.equal(fetchCalls, 0);
});
