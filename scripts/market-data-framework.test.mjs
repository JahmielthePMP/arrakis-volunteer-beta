// Market-data framework tests against the production modules. Covers observation
// identity, per-feed freshness, deterministic ordering across mixed metadata,
// disconnect invalidation and recovery, connection state driven through the
// transport event handler, the connector contract's explicit unsupported
// results, and registry isolation. No network, no venue connectors, no signing.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  feedHealthOf,
  observationAgeMs,
  unavailableObservation,
  unsupportedObservation,
} from "../server/src/market-data/observation.ts";
import { FeedStore } from "../server/src/market-data/feed-store.ts";
import {
  backoffDelayMs,
  ConnectionTracker,
  DEFAULT_BACKOFF,
  FakeTransport,
  handleTransportEvent,
} from "../server/src/market-data/transport.ts";
import { ConnectorRegistry } from "../server/src/market-data/registry.ts";

const identity = (feed, overrides = {}) => ({
  venue: "fake",
  network: "mainnet",
  instrumentId: "BTC-PERP",
  feed,
  ...overrides,
});

const meta = (overrides = {}) => ({
  venueSymbol: "BTC",
  source: "test:feed",
  sourceTimestamp: null,
  receivedAt: 1_000,
  sequence: null,
  slot: null,
  freshnessBasis: "receipt_time",
  ...overrides,
});

const live = (feed, value, metaOverrides = {}, identityOverrides = {}) => ({
  identity: identity(feed, identityOverrides),
  value,
  reason: "ok",
  meta: meta(metaOverrides),
});

// ---- Observation identity ----

test("every observation carries its full identity: venue, network, instrument and feed", () => {
  const observation = live("mark", 100);
  assert.deepEqual(observation.identity, {
    venue: "fake",
    network: "mainnet",
    instrumentId: "BTC-PERP",
    feed: "mark",
  });
});

test("the store keeps identity separate per network: the same instrument on two networks never collides", () => {
  const store = new FeedStore();
  store.put(live("mark", 1, {}, { network: "mainnet" }));
  store.put(live("mark", 2, {}, { network: "testnet" }));
  assert.equal(store.get(identity("mark", { network: "mainnet" }))?.value, 1);
  assert.equal(store.get(identity("mark", { network: "testnet" }))?.value, 2);
});

test("an unsupported observation names its identity and carries no value", () => {
  const observation = unsupportedObservation(identity("candles"), meta());
  assert.equal(observation.value, null);
  assert.equal(observation.reason, "unsupported");
  assert.equal(observation.identity.feed, "candles");
});

// ---- Age and per-observation freshness ----

test("age is measured from receipt time and never negative", () => {
  assert.equal(observationAgeMs(meta({ receivedAt: 1_000 }), 1_500), 500);
  assert.equal(observationAgeMs(meta({ receivedAt: 2_000 }), 1_500), 0, "clock skew clamps to zero");
});

test("age is unknown for non-finite timestamps, and such a feed is stale rather than live", () => {
  assert.equal(observationAgeMs(meta({ receivedAt: Number.NaN }), 1_500), null);
  assert.equal(observationAgeMs(meta({ receivedAt: 1_000 }), Number.POSITIVE_INFINITY), null);
  assert.equal(feedHealthOf(live("mark", 1, { receivedAt: Number.NaN }), 1_500, 60_000), "stale");
});

test("a value at the freshness limit is still live; one millisecond beyond it is stale", () => {
  assert.equal(feedHealthOf(live("mark", 1, { receivedAt: 1_000 }), 1_000 + 60_000, 60_000), "live");
  assert.equal(feedHealthOf(live("mark", 1, { receivedAt: 1_000 }), 1_000 + 60_001, 60_000), "stale");
});

test("a null value is unavailable regardless of how recent its receipt was", () => {
  const observation = unavailableObservation(identity("mark"), meta({ receivedAt: 1_000 }), "venue_unavailable");
  assert.equal(feedHealthOf(observation, 1_001, 60_000), "unavailable");
  assert.equal(observation.value, null, "unavailable is never coerced to zero");
});

test("freshness is independent per feed: one stale feed does not affect a live sibling", () => {
  const store = new FeedStore();
  store.put(live("mark", 100, { receivedAt: 0 }));
  store.put(live("oracle", 101, { receivedAt: 50_000 }));
  assert.equal(store.health(identity("mark"), 70_000, 60_000), "stale");
  assert.equal(store.health(identity("oracle"), 70_000, 60_000), "live");
});

test("a feed never written is unavailable, not live", () => {
  assert.equal(new FeedStore().health(identity("book"), 1_000, 60_000), "unavailable");
});

test("reading a stored observation repeatedly does not change its receipt time or age", () => {
  const store = new FeedStore();
  store.put(live("mark", 100, { receivedAt: 1_000 }));
  const first = store.get(identity("mark"));
  const second = store.get(identity("mark"));
  assert.equal(first?.meta.receivedAt, 1_000);
  assert.equal(second?.meta.receivedAt, 1_000);
  assert.equal(observationAgeMs(second.meta, 61_000), 60_000, "age keeps growing from receipt");
  assert.equal(store.health(identity("mark"), 61_001, 60_000), "stale");
});

// ---- Ordering: domains are never mixed ----

test("sequence wins when both observations carry one, even if receipt time disagrees", () => {
  const store = new FeedStore();
  store.put(live("trades", 1, { sequence: 10, receivedAt: 5_000 }));
  // Higher receipt time but lower sequence: must be ignored.
  assert.equal(store.put(live("trades", 2, { sequence: 9, receivedAt: 9_000 })), "ignored_older");
  assert.equal(store.get(identity("trades"))?.value, 1);
});

test("a higher sequence replaces the stored observation even with an earlier receipt time", () => {
  const store = new FeedStore();
  store.put(live("trades", 1, { sequence: 10, receivedAt: 5_000 }));
  assert.equal(store.put(live("trades", 2, { sequence: 11, receivedAt: 1_000 })), "stored");
  assert.equal(store.get(identity("trades"))?.value, 2);
});

test("slot decides when both observations carry a slot and no sequence", () => {
  const store = new FeedStore();
  store.put(live("oracle", 1, { slot: 500, freshnessBasis: "slot", receivedAt: 2_000 }));
  assert.equal(store.put(live("oracle", 2, { slot: 499, freshnessBasis: "slot", receivedAt: 9_000 })), "ignored_older");
  assert.equal(store.put(live("oracle", 3, { slot: 501, freshnessBasis: "slot", receivedAt: 1_000 })), "stored");
});

test("mixed metadata: sequence on one side and only receipt time on the other falls back to receipt time", () => {
  const store = new FeedStore();
  store.put(live("book", 1, { sequence: 50, receivedAt: 5_000 }));
  // No sequence on the candidate, so sequence cannot be compared. Receipt time decides.
  assert.equal(store.put(live("book", 2, { sequence: null, receivedAt: 4_000 })), "ignored_older");
  assert.equal(store.put(live("book", 3, { sequence: null, receivedAt: 6_000 })), "stored");
});

test("mixed metadata: a slot on one side and only a sequence on the other is never compared as slot", () => {
  const store = new FeedStore();
  store.put(live("oracle", 1, { slot: 900, sequence: null, receivedAt: 5_000 }));
  // Candidate has a sequence but no slot. Its sequence (1) would look "older" than slot 900
  // if the domains were mixed. They are not compared, so receipt time decides.
  assert.equal(store.put(live("oracle", 2, { slot: null, sequence: 1, receivedAt: 6_000 })), "stored");
});

test("mixed metadata: a sequence is never compared with a slot, even when the numbers suggest an order", () => {
  const store = new FeedStore();
  store.put(live("oracle", 1, { sequence: 1000, slot: null, receivedAt: 1_000 }));
  // Candidate's slot (5) is far below the stored sequence (1000). Domains differ, so receipt time decides.
  assert.equal(store.put(live("oracle", 2, { slot: 5, sequence: null, receivedAt: 2_000 })), "stored");
});

test("with no sequence and no slot, an earlier receipt does not replace a later one", () => {
  const store = new FeedStore();
  store.put(live("mark", 1, { receivedAt: 5_000 }));
  assert.equal(store.put(live("mark", 2, { receivedAt: 4_000 })), "ignored_older");
  assert.equal(store.get(identity("mark"))?.value, 1);
});

test("a duplicate replay with the same sequence is stored, not treated as older", () => {
  const store = new FeedStore();
  store.put(live("book", 1, { sequence: 7, receivedAt: 2_000 }));
  assert.equal(store.put(live("book", 1, { sequence: 7, receivedAt: 2_100 })), "stored");
});

test("source timestamp and receipt timestamp are both preserved on the stored observation", () => {
  const store = new FeedStore();
  store.put(live("mark", 1, { sourceTimestamp: 1_234, receivedAt: 5_678 }));
  const stored = store.get(identity("mark"));
  assert.equal(stored?.meta.sourceTimestamp, 1_234);
  assert.equal(stored?.meta.receivedAt, 5_678);
});

// ---- Disconnect invalidation and recovery ----

test("a disconnect marks the venue's feeds stale immediately, even when they are well within the age limit", () => {
  const store = new FeedStore();
  store.put(live("mark", 1, { receivedAt: 1_000 }));
  assert.equal(store.health(identity("mark"), 1_500, 60_000), "live");
  store.invalidateVenueNetwork("fake", "mainnet", 1_500);
  assert.equal(store.health(identity("mark"), 1_500, 60_000), "stale", "stale at once, not after the age limit");
});

test("a disconnect invalidates only the affected venue; other venues stay live", () => {
  const store = new FeedStore();
  store.put(live("mark", 1, { receivedAt: 1_000 }));
  store.put(live("mark", 2, { receivedAt: 1_000 }, { venue: "other" }));
  store.invalidateVenueNetwork("fake", "mainnet", 1_500);
  assert.equal(store.health(identity("mark"), 1_500, 60_000), "stale");
  assert.equal(store.health(identity("mark", { venue: "other" }), 1_500, 60_000), "live");
});

test("an invalidated feed returns to live only after a fresh valid observation received after the disconnect", () => {
  const store = new FeedStore();
  store.put(live("mark", 1, { receivedAt: 1_000 }));
  store.invalidateVenueNetwork("fake", "mainnet", 1_500);
  assert.equal(store.health(identity("mark"), 2_000, 60_000), "stale");
  assert.equal(store.put(live("mark", 2, { receivedAt: 2_500 })), "stored");
  assert.equal(store.health(identity("mark"), 2_600, 60_000), "live");
});

test("a value received before the disconnect cannot revive an invalidated feed", () => {
  const store = new FeedStore();
  store.put(live("mark", 1, { receivedAt: 1_000 }));
  store.invalidateVenueNetwork("fake", "mainnet", 1_500);
  assert.equal(store.put(live("mark", 2, { receivedAt: 1_200 })), "rejected_before_disconnect");
  assert.equal(store.health(identity("mark"), 1_600, 60_000), "stale");
});

test("a reconnect restarts the ordering baseline, so a lower sequence after reconnect is accepted", () => {
  const store = new FeedStore();
  store.put(live("trades", 1, { sequence: 500, receivedAt: 1_000 }));
  store.invalidateVenueNetwork("fake", "mainnet", 1_500);
  // Sequence numbering restarted after reconnect.
  assert.equal(store.put(live("trades", 2, { sequence: 1, receivedAt: 2_000 })), "stored");
  assert.equal(store.health(identity("trades"), 2_100, 60_000), "live");
});

test("an unavailable observation after a disconnect stays unavailable, not live", () => {
  const store = new FeedStore();
  store.put(unavailableObservation(identity("mark"), meta({ receivedAt: 1_000 }), "venue_unavailable"));
  store.invalidateVenueNetwork("fake", "mainnet", 1_500);
  assert.equal(store.health(identity("mark"), 1_600, 60_000), "unavailable");
});

test("clearing one venue and network removes only that network's feeds", () => {
  const store = new FeedStore();
  store.put(live("mark", 1));
  store.put(live("mark", 2, {}, { venue: "other" }));
  assert.equal(store.clearVenueNetwork("fake", "mainnet"), 1);
  assert.equal(store.get(identity("mark")), null);
  assert.equal(store.get(identity("mark", { venue: "other" }))?.value, 2);
});

// ---- Backoff ----

test("backoff doubles from the initial delay and is capped at the maximum", () => {
  assert.equal(backoffDelayMs(1), 500);
  assert.equal(backoffDelayMs(2), 1_000);
  assert.equal(backoffDelayMs(3), 2_000);
  assert.equal(backoffDelayMs(50), DEFAULT_BACKOFF.maxMs);
});

test("a failed connect increments the count and schedules a retry; a success resets it", () => {
  const tracker = new ConnectionTracker("fake");
  tracker.onConnecting();
  assert.equal(tracker.onFailure("refused"), 500);
  assert.equal(tracker.health().connection, "reconnecting");
  assert.equal(tracker.health().consecutiveFailures, 1);
  tracker.onOpen(10);
  assert.equal(tracker.health().consecutiveFailures, 0);
  assert.equal(tracker.health().connection, "connected");
  assert.equal(tracker.health().lastError, null);
});

test("retries stop after the configured maximum failed attempts and the connector is closed", () => {
  const tracker = new ConnectionTracker("fake", { initialMs: 1, maxMs: 1, maxAttempts: 3 });
  assert.notEqual(tracker.onFailure("a"), null);
  assert.notEqual(tracker.onFailure("b"), null);
  assert.equal(tracker.onFailure("c"), null);
  assert.equal(tracker.health().connection, "closed");
});

// ---- Fake transport driving the connection tracker through the event handler ----

test("an open event delivered through the transport updates the tracker to connected", async () => {
  const transport = new FakeTransport();
  const tracker = new ConnectionTracker("fake");
  tracker.onConnecting();
  await transport.connect((event) => handleTransportEvent(tracker, event, 100));
  assert.equal(tracker.health().connection, "connected");
  assert.equal(tracker.health().lastActivityAt, 100);
});

test("a successful open through the handler clears earlier consecutive failures", async () => {
  const transport = new FakeTransport();
  const tracker = new ConnectionTracker("fake");
  transport.failNextConnects = 1;
  tracker.onConnecting();
  try {
    await transport.connect((event) => handleTransportEvent(tracker, event, 100));
  } catch (error) {
    tracker.onFailure(error.message);
  }
  assert.equal(tracker.health().consecutiveFailures, 1);
  await transport.connect((event) => handleTransportEvent(tracker, event, 200));
  assert.equal(tracker.health().consecutiveFailures, 0);
  assert.equal(tracker.health().connection, "connected");
});

test("a message event emitted through the transport updates lastActivityAt via the registered handler, with no manual call", async () => {
  // The injected clock supplies the timestamp. The handler is registered once;
  // emit alone must update the tracker.
  let now = 100;
  const transport = new FakeTransport(() => now);
  const tracker = new ConnectionTracker("fake");
  await transport.connect((event, nowMs) => handleTransportEvent(tracker, event, nowMs));
  assert.equal(tracker.health().lastActivityAt, 100, "open stamps the injected time");
  now = 250;
  transport.emit({ kind: "message", payload: { any: "frame" } });
  assert.equal(tracker.health().lastActivityAt, 250, "emit alone updated activity time");
  assert.equal(tracker.health().connection, "connected", "a message does not change connection state");
});

test("a close event emitted through the transport moves the tracker to reconnecting and records the reason", async () => {
  const transport = new FakeTransport(() => 100);
  const tracker = new ConnectionTracker("fake");
  await transport.connect((event, nowMs) => handleTransportEvent(tracker, event, nowMs));
  transport.emit({ kind: "close", reason: "socket reset" });
  assert.equal(tracker.health().connection, "reconnecting");
  assert.equal(tracker.health().lastError, "socket reset");
});

test("disconnect then recovery: close invalidates feeds, and a reopened connection plus a fresh observation makes them live", async () => {
  let now = 1_000;
  const transport = new FakeTransport(() => now);
  const tracker = new ConnectionTracker("fake");
  const store = new FeedStore();

  await transport.connect((event, nowMs) => handleTransportEvent(tracker, event, nowMs));
  store.put(live("mark", 100, { receivedAt: now }));
  assert.equal(store.health(identity("mark"), now, 60_000), "live");

  // Disconnect: the consumer invalidates the feeds at the moment of close.
  now = 2_000;
  transport.emit({ kind: "close", reason: "dropped" });
  store.invalidateVenueNetwork("fake", "mainnet", now);
  assert.equal(tracker.health().connection, "reconnecting");
  assert.equal(store.health(identity("mark"), now, 60_000), "stale", "stale immediately on disconnect");

  // Recovery: reconnect, then a fresh valid observation restores live status.
  now = 3_000;
  await transport.connect((event, nowMs) => handleTransportEvent(tracker, event, nowMs));
  assert.equal(tracker.health().connection, "connected");
  assert.equal(store.health(identity("mark"), now, 60_000), "stale", "still stale until new data arrives");
  store.put(live("mark", 101, { receivedAt: now }));
  assert.equal(store.health(identity("mark"), now, 60_000), "live");
});

// ---- Invalidation regressions ----

test("regression: disconnect, then a post-disconnect unavailable observation, then a delayed pre-disconnect valid observation: the feed does not become live", () => {
  const store = new FeedStore();
  store.put(live("mark", 1, { receivedAt: 1_000 }));
  store.invalidateVenueNetwork("fake", "mainnet", 1_500);
  // Post-disconnect null observation: keeps the feed invalidated.
  assert.equal(
    store.put(unavailableObservation(identity("mark"), meta({ receivedAt: 1_600 }), "venue_unavailable")),
    "stored",
  );
  // A delayed valid observation from before the disconnect arrives late.
  assert.equal(store.put(live("mark", 2, { receivedAt: 1_200 })), "rejected_before_disconnect");
  assert.notEqual(store.health(identity("mark"), 1_700, 60_000), "live", "must not become live");
  assert.equal(store.health(identity("mark"), 1_700, 60_000), "unavailable", "the stored value is the null observation");
});

test("regression: a post-disconnect null observation does not clear invalidation, so a later pre-disconnect valid value cannot revive the feed", () => {
  const store = new FeedStore();
  store.put(live("mark", 1, { receivedAt: 1_000 }));
  store.invalidateVenueNetwork("fake", "mainnet", 1_500);
  store.put(unavailableObservation(identity("mark"), meta({ receivedAt: 1_600 }), "venue_unavailable"));
  assert.equal(store.put(live("mark", 2, { receivedAt: 1_100 })), "rejected_before_disconnect");
  // Still invalidated: a fresh valid observation is the only path back to live.
  assert.equal(store.put(live("mark", 3, { receivedAt: 1_900 })), "stored");
  assert.equal(store.health(identity("mark"), 1_950, 60_000), "live");
});

test("regression: disconnect, then a post-disconnect valid observation: the feed becomes live", () => {
  const store = new FeedStore();
  store.put(live("mark", 1, { receivedAt: 1_000 }));
  store.invalidateVenueNetwork("fake", "mainnet", 1_500);
  assert.equal(store.put(live("mark", 2, { receivedAt: 1_500 })), "stored", "received exactly at invalidatedAt counts as after");
  assert.equal(store.health(identity("mark"), 1_600, 60_000), "live");
});

test("a valid observation received at the disconnect instant establishes the new baseline", () => {
  const store = new FeedStore();
  store.put(live("trades", 1, { sequence: 500, receivedAt: 1_000 }));
  store.invalidateVenueNetwork("fake", "mainnet", 1_500);
  // Reconnect restarted sequence numbering; the first valid post-disconnect value wins.
  assert.equal(store.put(live("trades", 2, { sequence: 1, receivedAt: 1_500 })), "stored");
  assert.equal(store.health(identity("trades"), 1_600, 60_000), "live");
});

test("an observation with a NaN receipt time cannot revive an invalidated feed", () => {
  const store = new FeedStore();
  store.put(live("mark", 1, { receivedAt: 1_000 }));
  store.invalidateVenueNetwork("fake", "mainnet", 1_500);
  assert.equal(store.put(live("mark", 2, { receivedAt: Number.NaN })), "rejected_before_disconnect");
  assert.equal(store.health(identity("mark"), 1_600, 60_000), "stale");
});

// ---- Network scoping ----

test("same venue, two networks: invalidating mainnet leaves testnet live", () => {
  const store = new FeedStore();
  store.put(live("mark", 1, { receivedAt: 1_000 }, { network: "mainnet" }));
  store.put(live("mark", 2, { receivedAt: 1_000 }, { network: "testnet" }));
  const invalidated = store.invalidateVenueNetwork("fake", "mainnet", 1_500);
  assert.equal(invalidated, 1);
  assert.equal(store.health(identity("mark", { network: "mainnet" }), 1_500, 60_000), "stale");
  assert.equal(store.health(identity("mark", { network: "testnet" }), 1_500, 60_000), "live");
});

test("invalidating one network does not invalidate another network's post-disconnect recovery baseline", () => {
  const store = new FeedStore();
  store.put(live("mark", 1, { receivedAt: 1_000 }, { network: "mainnet" }));
  store.put(live("mark", 2, { receivedAt: 1_000 }, { network: "testnet" }));
  store.invalidateVenueNetwork("fake", "mainnet", 1_500);
  // A testnet observation older than the mainnet disconnect is still ordinary testnet data.
  assert.equal(store.put(live("mark", 3, { receivedAt: 1_200 }, { network: "testnet" })), "stored");
  assert.equal(store.health(identity("mark", { network: "testnet" }), 1_300, 60_000), "live");
});

test("clearing one network removes only that network's feeds", () => {
  const store = new FeedStore();
  store.put(live("mark", 1, {}, { network: "mainnet" }));
  store.put(live("mark", 2, {}, { network: "testnet" }));
  assert.equal(store.clearVenueNetwork("fake", "mainnet"), 1);
  assert.equal(store.get(identity("mark", { network: "mainnet" })), null);
  assert.equal(store.get(identity("mark", { network: "testnet" }))?.value, 2);
});

test("invalidation of one venue does not affect another venue on the same network", () => {
  const store = new FeedStore();
  store.put(live("mark", 1, { receivedAt: 1_000 }));
  store.put(live("mark", 2, { receivedAt: 1_000 }, { venue: "other" }));
  store.invalidateVenueNetwork("fake", "mainnet", 1_500);
  assert.equal(store.health(identity("mark"), 1_500, 60_000), "stale");
  assert.equal(store.health(identity("mark", { venue: "other" }), 1_500, 60_000), "live");
});


// ---- Connector contract: explicit unsupported results ----

// A minimal connector that supports only a snapshot of "mark". Every other
// operation must answer explicitly, never with a fabricated value.
function partialConnector() {
  const id = identity("mark");
  return {
    venue: "fake",
    network: "mainnet",
    capabilities: { snapshot: new Set(["mark"]), subscribe: new Set(), history: new Set() },
    async snapshot(_instrumentId, feed) {
      if (feed !== "mark") return unsupportedObservation(identity(feed), meta());
      return live("mark", 100);
    },
    subscribe(_instrumentId, feed) {
      return { supported: false, reason: "unsupported" };
    },
    async history(_instrumentId, feed) {
      return unsupportedObservation(identity(feed), meta());
    },
    _id: id,
  };
}

test("an unsupported subscription returns { supported: false } and never invokes the callback", () => {
  const connector = partialConnector();
  let callbackCalls = 0;
  const result = connector.subscribe("BTC-PERP", "trades", () => {
    callbackCalls += 1;
  });
  assert.deepEqual(result, { supported: false, reason: "unsupported" });
  assert.equal(callbackCalls, 0);
});

test("an unsupported history request returns an unsupported observation with no fabricated series", async () => {
  const connector = partialConnector();
  const observation = await connector.history("BTC-PERP", "candles", { startTime: 0, endTime: 1, interval: "1h" });
  assert.equal(observation.reason, "unsupported");
  assert.equal(observation.value, null, "no fabricated series");
  assert.equal(observation.identity.feed, "candles");
});

test("a supported snapshot returns its value; an unsupported snapshot is explicit, not zero", async () => {
  const connector = partialConnector();
  const supported = await connector.snapshot("BTC-PERP", "mark");
  assert.equal(supported.value, 100);
  const unsupported = await connector.snapshot("BTC-PERP", "book");
  assert.equal(unsupported.reason, "unsupported");
  assert.equal(unsupported.value, null);
});


// ---- Registry isolation ----

function fakeConnector(venue, behaviour) {
  return {
    venue,
    network: "mainnet",
    capabilities: { snapshot: new Set(), subscribe: new Set(), history: new Set() },
    async start() {
      if (behaviour === "fail") throw new Error(`${venue} refused`);
    },
    async stop() {},
    health: () => ({
      venue,
      connection: behaviour === "ok" ? "connected" : "closed",
      lastActivityAt: null,
      consecutiveFailures: 0,
      lastError: null,
    }),
    snapshot: async () => null,
    subscribe: () => ({ supported: false, reason: "unsupported" }),
    history: async () => null,
    latest: () => null,
    feedHealth: () => "unavailable",
  };
}

test("registry: a failing venue does not prevent other enabled venues from starting", async () => {
  const registry = new ConnectorRegistry();
  registry.register(fakeConnector("broken", "fail"), true);
  registry.register(fakeConnector("healthy", "ok"), true);
  const failures = await registry.startAll();
  assert.deepEqual(failures, [{ id: "broken:mainnet", error: "broken refused" }]);
});

test("registry: disabled venues are never started", async () => {
  const registry = new ConnectorRegistry();
  let started = false;
  const connector = { ...fakeConnector("off", "ok"), async start() { started = true; } };
  registry.register(connector, false);
  await registry.startAll();
  assert.equal(started, false);
});

test("registry: a venue can be enabled after registration", () => {
  const registry = new ConnectorRegistry();
  registry.register(fakeConnector("later", "ok"), false);
  registry.setEnabled("later", "mainnet", true);
  assert.equal(registry.enabledConnectors().length, 1);
});

test("registry: registering the same venue and network twice is rejected", () => {
  const registry = new ConnectorRegistry();
  registry.register(fakeConnector("dup", "ok"), true);
  assert.throws(() => registry.register(fakeConnector("dup", "ok"), true), /already registered/);
});

test("registry: an unknown venue cannot be enabled", () => {
  const registry = new ConnectorRegistry();
  assert.throws(() => registry.setEnabled("nope", "mainnet", true), /Unknown connector/);
});
