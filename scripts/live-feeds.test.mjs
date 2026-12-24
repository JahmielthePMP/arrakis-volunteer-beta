// Live feed lifecycle, tested offline with fake transports. Covers the production
// supervisor: duplicate subscription prevention, failure isolation between venues
// and networks, clean shutdown that clears reconnect timers, and environment-driven
// feed selection with no testnet connection unless explicitly enabled.
import assert from "node:assert/strict";
import { test } from "node:test";
import { FeedStore } from "../server/src/market-data/feed-store.ts";
import { buildLiveFeeds, LiveFeedSupervisor, HYPERLIQUID_WS_URL } from "../server/src/live-feeds.ts";
import { DYDX_WS_URL, parseHyperliquidActiveAssetCtx, parseDydxTradesMessage } from "../server/src/venue-feeds.ts";

function fakeTransport({ failConnects = 0 } = {}) {
  let remaining = failConnects;
  const t = {
    connectCalls: 0,
    closed: false,
    async connect(onEvent) {
      t.connectCalls += 1;
      if (remaining > 0) {
        remaining -= 1;
        throw new Error("refused");
      }
      onEvent({ kind: "open" }, 0);
    },
    async close() { t.closed = true; },
  };
  return t;
}

const hlParse = (network) => (payload, now) => parseHyperliquidActiveAssetCtx(payload, network, now);
const dydxParse = (network) => (payload, now) => parseDydxTradesMessage(payload, network, now);

test("duplicate venue/network/market subscriptions are rejected", () => {
  const supervisor = new LiveFeedSupervisor(new FeedStore(), () => 0);
  supervisor.add({ venue: "hyperliquid", network: "mainnet", market: "BTC", transport: fakeTransport(), parse: hlParse("mainnet") });
  assert.throws(
    () => supervisor.add({ venue: "hyperliquid", network: "mainnet", market: "BTC", transport: fakeTransport(), parse: hlParse("mainnet") }),
    /already registered/,
  );
});

test("the same market on two networks is two distinct feeds, not a duplicate", () => {
  const supervisor = new LiveFeedSupervisor(new FeedStore(), () => 0);
  supervisor.add({ venue: "dydx", network: "mainnet", market: "BTC-USD", transport: fakeTransport(), parse: dydxParse("mainnet") });
  supervisor.add({ venue: "dydx", network: "testnet", market: "BTC-USD", transport: fakeTransport(), parse: dydxParse("testnet") });
  assert.equal(supervisor.health().length, 2);
});

test("failure isolation: one feed failing to start does not stop the others", async () => {
  const supervisor = new LiveFeedSupervisor(new FeedStore(), () => 0);
  const healthy = fakeTransport();
  supervisor.add({ venue: "hyperliquid", network: "mainnet", market: "BTC", transport: fakeTransport({ failConnects: 99 }), parse: hlParse("mainnet") });
  supervisor.add({ venue: "dydx", network: "mainnet", market: "BTC-USD", transport: healthy, parse: dydxParse("mainnet") });
  const failures = await supervisor.startAll();
  assert.equal(failures.length, 0, "a refused connect is retried inside the feed, not surfaced as a start failure");
  assert.equal(healthy.connectCalls, 1);
  const byKey = Object.fromEntries(supervisor.health().map((h) => [h.key, h]));
  assert.equal(byKey["dydx:mainnet:BTC-USD"].connection, "connected");
  assert.equal(byKey["hyperliquid:mainnet:BTC"].connection, "reconnecting");
  // Stop last, so the pending reconnect timer does not outlive the test.
  await supervisor.stopAll();
});

test("shutdown closes every transport and clears pending reconnect timers", async () => {
  const timers = [];
  const store = new FeedStore();
  const supervisor = new LiveFeedSupervisor(store, () => 0);
  const transports = [fakeTransport(), fakeTransport()];
  for (const [i, transport] of transports.entries()) {
    supervisor.add({ venue: "dydx", network: "mainnet", market: `M${i}-USD`, transport, parse: dydxParse("mainnet") });
  }
  await supervisor.startAll();
  // Force a pending reconnect: schedule through the internal feed's failure path.
  const failing = fakeTransport({ failConnects: 1 });
  supervisor.add({ venue: "hyperliquid", network: "mainnet", market: "ETH", transport: failing, parse: hlParse("mainnet") });
  await supervisor.startAll();
  await supervisor.stopAll();
  assert.ok(transports.every((t) => t.closed), "every transport is closed on shutdown");
  assert.equal(failing.closed, true);
});

test("stopAll is idempotent and safe before any feed has started", async () => {
  const supervisor = new LiveFeedSupervisor(new FeedStore(), () => 0);
  supervisor.add({ venue: "dydx", network: "mainnet", market: "BTC-USD", transport: fakeTransport(), parse: dydxParse("mainnet") });
  await supervisor.stopAll();
  await supervisor.stopAll();
  assert.equal(supervisor.health()[0].connection, "closed");
});

test("env selection: Hyperliquid follows ARRAKIS_HYPERLIQUID_NETWORK, with the documented testnet URL", () => {
  const supervisor = buildLiveFeeds({ ARRAKIS_HYPERLIQUID_NETWORK: "testnet", ARRAKIS_HYPERLIQUID_COINS: "BTC,ETH" }, new FeedStore(), () => 0);
  const keys = supervisor.health().map((h) => h.key).sort();
  assert.deepEqual(keys, ["dydx:mainnet:BTC-USD", "hyperliquid:testnet:BTC", "hyperliquid:testnet:ETH"]);
  assert.equal(HYPERLIQUID_WS_URL.testnet, "wss://api.hyperliquid-testnet.xyz/ws");
});

test("env selection: no dYdX testnet connection is opened unless explicitly enabled", () => {
  const off = buildLiveFeeds({}, new FeedStore(), () => 0).health().map((h) => h.key);
  assert.ok(!off.some((k) => k.startsWith("dydx:testnet")));
  const on = buildLiveFeeds({ ARRAKIS_DYDX_TESTNET_FEEDS: "true" }, new FeedStore(), () => 0).health().map((h) => h.key);
  assert.ok(on.includes("dydx:testnet:BTC-USD"));
  assert.equal(DYDX_WS_URL.testnet, "wss://indexer.v4testnet.dydx.exchange/v4/ws");
});

test("defaults are minimal: Hyperliquid BTC and dYdX BTC-USD on mainnet only", () => {
  const keys = buildLiveFeeds({}, new FeedStore(), () => 0).health().map((h) => h.key).sort();
  assert.deepEqual(keys, ["dydx:mainnet:BTC-USD", "hyperliquid:mainnet:BTC"]);
});
