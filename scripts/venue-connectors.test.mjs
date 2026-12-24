// History-only perpetual venue connectors, tested offline. Covers registration with
// explicit network identity, history routed through the connector, explicit
// unsupported answers for snapshot/subscribe/unsupported intervals, rejection of
// oversized requests before any fetch, and failures becoming unavailable (never
// an empty series).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DydxHistoryConnector,
  HyperliquidHistoryConnector,
  createPerpHistoryRegistry,
  findHistoryConnector,
} from "../server/src/venue-connectors.ts";

const HOUR = 3_600_000;

const hlRows = (startTime, count) => Array.from({ length: count }, (_, i) => ({
  t: startTime + i * HOUR, T: startTime + (i + 1) * HOUR - 1, s: "BTC", i: "1h",
  o: "100", h: "110", l: "90", c: "105", v: "1",
}));

test("registry: Hyperliquid uses ARRAKIS_HYPERLIQUID_NETWORK; dYdX is registered on both networks with explicit identity", () => {
  const registry = createPerpHistoryRegistry({ ARRAKIS_HYPERLIQUID_NETWORK: "testnet" });
  const ids = registry.enabledConnectors().map((c) => `${c.venue}:${c.network}`).sort();
  assert.deepEqual(ids, ["dydx:mainnet", "dydx:testnet", "hyperliquid:testnet"]);
});

test("registry: default Hyperliquid network is mainnet", () => {
  const registry = createPerpHistoryRegistry({});
  assert.ok(findHistoryConnector(registry, "hyperliquid", "mainnet"));
  assert.equal(findHistoryConnector(registry, "hyperliquid", "testnet"), null);
});

test("connector declares history-only capability: no snapshot, no subscribe, candles history only", () => {
  const connector = new HyperliquidHistoryConnector("mainnet");
  assert.equal(connector.capabilities.snapshot.size, 0);
  assert.equal(connector.capabilities.subscribe.size, 0);
  assert.deepEqual([...connector.capabilities.history], ["candles"]);
  assert.deepEqual(connector.subscribe(), { supported: false, reason: "unsupported" });
});

test("snapshot and latest are explicit unsupported / null, never fabricated", async () => {
  const connector = new DydxHistoryConnector("mainnet");
  const snap = await connector.snapshot("BTC-PERP", "mark");
  assert.equal(snap.reason, "unsupported");
  assert.equal(snap.value, null);
  assert.equal(connector.latest("BTC-PERP", "mark"), null);
});

test("history: Hyperliquid candles route through the connector with venue, network and symbol identity", async () => {
  const calls = [];
  const connector = new HyperliquidHistoryConnector("mainnet", () => 9_000, async (url, init) => {
    calls.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => hlRows(0, 2) };
  });
  const result = await connector.historyDetailed("BTC-PERP", "candles", { startTime: 0, endTime: 2 * HOUR, interval: "1h" });
  assert.equal(calls[0].req.coin, "BTC", "instrument BTC-PERP maps to venue symbol BTC");
  assert.equal(result.observation.reason, "ok");
  assert.equal(result.observation.identity.venue, "hyperliquid");
  assert.equal(result.observation.identity.network, "mainnet");
  assert.equal(result.observation.identity.instrumentId, "BTC-PERP");
  assert.equal(result.observation.value.length, 2);
  assert.equal(result.observation.value[0].instrumentKind, "perpetual");
  assert.equal(result.observation.meta.receivedAt, 9_000);
});

test("history: dYdX maps BTC-PERP to BTC-USD and interval to resolution", async () => {
  let url = null;
  const connector = new DydxHistoryConnector("testnet", () => 1, async (u) => {
    url = u;
    return { ok: true, status: 200, json: async () => ({ candles: [] }) };
  });
  const result = await connector.historyDetailed("BTC-PERP", "candles", { startTime: 0, endTime: HOUR, interval: "1h" });
  assert.match(url, /indexer\.v4testnet\.dydx\.exchange\/v4\/candles\/perpetualMarkets\/BTC-USD\?resolution=H1/);
  assert.equal(result.observation.identity.network, "testnet");
  assert.equal(result.observation.reason, "ok");
});

test("history: an interval the venue does not support returns unsupported with no request made", async () => {
  let called = false;
  const connector = new DydxHistoryConnector("mainnet", () => 1, async () => {
    called = true;
    return { ok: true, status: 200, json: async () => ({ candles: [] }) };
  });
  const result = await connector.historyDetailed("BTC-PERP", "candles", { startTime: 0, endTime: HOUR, interval: "3m" });
  assert.equal(result.observation.reason, "unsupported");
  assert.equal(result.observation.value, null);
  assert.equal(called, false);
});

test("history: a non-candle feed is unsupported, never a fabricated series", async () => {
  const connector = new HyperliquidHistoryConnector("mainnet", () => 1, async () => { throw new Error("must not fetch"); });
  const result = await connector.historyDetailed("BTC-PERP", "trades", { startTime: 0, endTime: HOUR, interval: "1h" });
  assert.equal(result.observation.reason, "unsupported");
  assert.equal(result.requests, 0);
});

test("history: a Hyperliquid start before the 5000-candle retention window is clamped and reported as truncated", async () => {
  const now = 10_000 * HOUR;
  const requested = [];
  const connector = new HyperliquidHistoryConnector("mainnet", () => now, async (url, init) => {
    requested.push(JSON.parse(init.body).req);
    return { ok: true, status: 200, json: async () => [] };
  });
  const result = await connector.historyDetailed("BTC-PERP", "candles", { startTime: 0, endTime: now, interval: "1h" });
  assert.equal(result.truncated, true);
  assert.equal(result.effectiveStartTime, now - 5000 * HOUR);
  assert.equal(requested[0].startTime, now - 5000 * HOUR, "the request never reaches back past retention");
});

test("history: a start inside the retention window is not truncated", async () => {
  const now = 10_000 * HOUR;
  const connector = new HyperliquidHistoryConnector("mainnet", () => now, async () => ({ ok: true, status: 200, json: async () => [] }));
  const result = await connector.historyDetailed("BTC-PERP", "candles", { startTime: now - 10 * HOUR, endTime: now, interval: "1h" });
  assert.equal(result.truncated, false);
  assert.equal(result.effectiveStartTime, now - 10 * HOUR);
});

test("history: a dYdX request needing too many windows is rejected before any fetch (no retention clamp applies)", async () => {
  let called = false;
  const connector = new DydxHistoryConnector("mainnet", () => 1, async () => { called = true; return { ok: true, status: 200, json: async () => ({ candles: [] }) }; });
  await assert.rejects(
    connector.historyDetailed("BTC-PERP", "candles", { startTime: 0, endTime: 100_000 * HOUR, interval: "1m" }),
    /upstream requests; the limit is/,
  );
  assert.equal(called, false);
});

test("history: an upstream failure becomes an unavailable observation, never an empty series", async () => {
  const connector = new HyperliquidHistoryConnector("mainnet", () => 500, async () => ({ ok: false, status: 503, json: async () => null }));
  const result = await connector.historyDetailed("BTC-PERP", "candles", { startTime: 0, endTime: HOUR, interval: "1h" });
  assert.equal(result.observation.reason, "venue_unavailable");
  assert.equal(result.observation.value, null);
  assert.equal(connector.health().consecutiveFailures, 1);
  assert.match(connector.health().lastError, /HTTP 503/);
});

test("history: a success clears the failure count and stamps activity time", async () => {
  let fail = true;
  const connector = new HyperliquidHistoryConnector("mainnet", () => 700, async () => {
    if (fail) return { ok: false, status: 500, json: async () => null };
    return { ok: true, status: 200, json: async () => [] };
  });
  await connector.historyDetailed("BTC-PERP", "candles", { startTime: 0, endTime: HOUR, interval: "1h" });
  fail = false;
  await connector.historyDetailed("BTC-PERP", "candles", { startTime: 0, endTime: HOUR, interval: "1h" });
  assert.equal(connector.health().consecutiveFailures, 0);
  assert.equal(connector.health().lastActivityAt, 700);
});

test("registry lookup: a network not registered returns null rather than falling back", () => {
  const registry = createPerpHistoryRegistry({ ARRAKIS_HYPERLIQUID_NETWORK: "mainnet" });
  assert.equal(findHistoryConnector(registry, "hyperliquid", "testnet"), null);
  assert.ok(findHistoryConnector(registry, "dydx", "testnet"));
});
