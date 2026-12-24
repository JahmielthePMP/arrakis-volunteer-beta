// Managed venue feeds, tested offline. Covers the verified Hyperliquid activeAssetCtx
// and dYdX v4_trades schemas, strict rejection of bad values, network identity,
// and the managed lifecycle: store routing, disconnect invalidation, backoff
// reconnect, and contained connection failure.
import assert from "node:assert/strict";
import { test } from "node:test";
import { FeedStore } from "../server/src/market-data/feed-store.ts";
import {
  hyperliquidActiveAssetCtxSubscription,
  dydxTradesSubscription,
  parseHyperliquidActiveAssetCtx,
  parseDydxTradesMessage,
  ManagedPerpFeed,
} from "../server/src/venue-feeds.ts";

const hlPayload = (ctx = {}, coin = "BTC") => ({
  channel: "activeAssetCtx",
  data: {
    coin,
    ctx: { markPx: "100.5", oraclePx: "100.2", funding: "0.0001", openInterest: "5000", dayNtlVlm: "1", prevDayPx: "99", ...ctx },
  },
});

const dydxPayload = (trades) => ({
  type: "channel_data",
  channel: "v4_trades",
  id: "BTC-USD",
  contents: { trades },
});

const trade = (overrides = {}) => ({
  id: "t1", createdAt: "2026-01-01T00:00:00Z", side: "BUY", price: "100", size: "2", type: "LIMIT", ...overrides,
});

test("hyperliquid subscription matches the documented activeAssetCtx shape", () => {
  assert.deepEqual(hyperliquidActiveAssetCtxSubscription("BTC"), {
    method: "subscribe",
    subscription: { type: "activeAssetCtx", coin: "BTC" },
  });
});

test("dydx subscription matches the documented v4_trades shape", () => {
  assert.deepEqual(dydxTradesSubscription("BTC-USD"), { type: "subscribe", channel: "v4_trades", id: "BTC-USD", batched: false });
});

test("hyperliquid activeAssetCtx yields mark, oracle, funding and open interest as perpetual observations on the network", () => {
  const out = parseHyperliquidActiveAssetCtx(hlPayload(), "mainnet", 500);
  const byFeed = Object.fromEntries(out.map((o) => [o.identity.feed, o]));
  assert.equal(byFeed.mark.value, 100.5);
  assert.equal(byFeed.oracle.value, 100.2);
  assert.equal(byFeed.funding.value, 0.0001);
  assert.equal(byFeed.openInterest.value, 5000);
  for (const o of out) {
    assert.equal(o.identity.venue, "hyperliquid");
    assert.equal(o.identity.network, "mainnet");
    assert.equal(o.identity.instrumentId, "BTC-PERP");
    assert.equal(o.meta.receivedAt, 500);
  }
});

test("hyperliquid: a non-numeric field becomes an invalid_value observation, never zero", () => {
  const out = parseHyperliquidActiveAssetCtx(hlPayload({ markPx: "" }), "testnet", 1);
  const mark = out.find((o) => o.identity.feed === "mark");
  assert.equal(mark.reason, "invalid_value");
  assert.equal(mark.value, null);
  assert.equal(mark.identity.network, "testnet");
});

test("hyperliquid: other channels and malformed payloads yield nothing", () => {
  assert.deepEqual(parseHyperliquidActiveAssetCtx({ channel: "trades", data: {} }, "mainnet", 1), []);
  assert.deepEqual(parseHyperliquidActiveAssetCtx({ channel: "activeAssetCtx", data: { coin: "", ctx: {} } }, "mainnet", 1), []);
  assert.deepEqual(parseHyperliquidActiveAssetCtx("not json object", "mainnet", 1), []);
});

test("dydx v4_trades yields one trades observation keyed to a perpetual instrument with venue network identity", () => {
  const out = parseDydxTradesMessage(dydxPayload([trade()]), "mainnet", 9);
  assert.equal(out.length, 1);
  assert.equal(out[0].identity.venue, "dydx");
  assert.equal(out[0].identity.network, "mainnet");
  assert.equal(out[0].identity.instrumentId, "BTC-PERP");
  assert.equal(out[0].identity.feed, "trades");
  assert.equal(out[0].value[0].price, 100);
  assert.equal(out[0].value[0].size, 2);
  assert.equal(out[0].value[0].side, "BUY");
});

test("dydx: invalid trade rows are dropped, not zero-filled; an all-invalid batch yields nothing", () => {
  const mixed = parseDydxTradesMessage(dydxPayload([trade({ price: "" }), trade({ id: "t2" })]), "mainnet", 9);
  assert.equal(mixed[0].value.length, 1);
  assert.equal(mixed[0].value[0].id, "t2");
  assert.deepEqual(parseDydxTradesMessage(dydxPayload([trade({ size: null })]), "mainnet", 9), []);
});

test("dydx: the subscribed acknowledgement and other channels are ignored", () => {
  assert.deepEqual(parseDydxTradesMessage({ type: "subscribed", channel: "v4_trades", id: "BTC-USD", contents: {} }, "mainnet", 1), []);
});

// Fake transport whose connect resolves on demand and whose events are scripted.
function fakeTransport({ failConnects = 0 } = {}) {
  let handler = null;
  let remainingFailures = failConnects;
  const t = {
    connectCalls: 0,
    closed: false,
    async connect(onEvent) {
      t.connectCalls += 1;
      if (remainingFailures > 0) {
        remainingFailures -= 1;
        throw new Error("refused");
      }
      handler = onEvent;
      onEvent({ kind: "open" }, t.now ?? 0);
    },
    async close() { t.closed = true; handler = null; },
    emit(event, now = 0) { handler?.(event, now); },
  };
  return t;
}

test("managed feed routes messages into FeedStore and keeps the observation identity", async () => {
  const transport = fakeTransport();
  const store = new FeedStore();
  const feed = new ManagedPerpFeed({
    venue: "hyperliquid", network: "mainnet", transport, store,
    parse: (payload, now) => parseHyperliquidActiveAssetCtx(payload, "mainnet", now),
    clock: () => 0,
  });
  await feed.start();
  transport.emit({ kind: "message", payload: hlPayload() }, 1_000);
  const stored = store.get({ venue: "hyperliquid", network: "mainnet", instrumentId: "BTC-PERP", feed: "mark" });
  assert.equal(stored.value, 100.5);
  assert.equal(stored.meta.receivedAt, 1_000);
});

test("managed feed: a disconnect invalidates only its venue and network, then reconnects with backoff", async () => {
  const transport = fakeTransport();
  const store = new FeedStore();
  const scheduled = [];
  const feed = new ManagedPerpFeed({
    venue: "hyperliquid", network: "mainnet", transport, store,
    parse: (payload, now) => parseHyperliquidActiveAssetCtx(payload, "mainnet", now),
    clock: () => 0,
    schedule: (fn, delay) => scheduled.push({ fn, delay }),
  });
  await feed.start();
  transport.emit({ kind: "message", payload: hlPayload() }, 1_000);
  // A testnet observation for the same venue must survive a mainnet disconnect.
  store.put({ identity: { venue: "hyperliquid", network: "testnet", instrumentId: "BTC-PERP", feed: "mark" }, value: 7, reason: "ok", meta: { venueSymbol: "BTC", source: "t", sourceTimestamp: null, receivedAt: 1_000, sequence: null, slot: null, freshnessBasis: "receipt_time" } });

  transport.emit({ kind: "close", reason: "dropped" }, 2_000);
  assert.equal(store.health({ venue: "hyperliquid", network: "mainnet", instrumentId: "BTC-PERP", feed: "mark" }, 2_000, 60_000), "stale");
  assert.equal(store.health({ venue: "hyperliquid", network: "testnet", instrumentId: "BTC-PERP", feed: "mark" }, 2_000, 60_000), "live");
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].delay, 500, "first reconnect uses the initial backoff");

  await scheduled[0].fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(transport.connectCalls, 2);
  assert.equal(feed.health().connection, "connected");
});

test("managed feed: a refused connect is retried with backoff and never throws out of start", async () => {
  const transport = fakeTransport({ failConnects: 1 });
  const scheduled = [];
  const feed = new ManagedPerpFeed({
    venue: "dydx", network: "testnet", transport, store: new FeedStore(),
    parse: () => [], clock: () => 0,
    schedule: (fn, delay) => scheduled.push({ fn, delay }),
  });
  await feed.start();
  assert.equal(feed.health().consecutiveFailures, 1);
  assert.equal(scheduled.length, 1);
  assert.equal(feed.health().connection, "reconnecting");
});

test("managed feed: stop closes the transport and ignores later events", async () => {
  const transport = fakeTransport();
  const store = new FeedStore();
  const feed = new ManagedPerpFeed({
    venue: "hyperliquid", network: "mainnet", transport, store,
    parse: (payload, now) => parseHyperliquidActiveAssetCtx(payload, "mainnet", now), clock: () => 0,
  });
  await feed.start();
  await feed.stop();
  assert.equal(transport.closed, true);
  transport.emit({ kind: "message", payload: hlPayload() }, 1_000);
  assert.equal(store.get({ venue: "hyperliquid", network: "mainnet", instrumentId: "BTC-PERP", feed: "mark" }), null);
});
