// Venue-native perpetual candle fetchers, tested offline with an injected fetch.
// Covers request shape, pagination, rejected-row accounting, and error propagation.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fetchDydxPerpCandles,
  fetchHyperliquidPerpCandles,
} from "../server/src/venue-candle-fetch.ts";

const jsonResponse = (body, ok = true, status = 200) => ({
  ok,
  status,
  json: async () => body,
});

test("hyperliquid: posts candleSnapshot with coin, interval and window, and normalizes rows as perpetual", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return jsonResponse([
      { t: 3_600_000, T: 7_199_999, s: "BTC", i: "1h", o: "100", h: "110", l: "90", c: "105", v: "2" },
    ]);
  };
  const result = await fetchHyperliquidPerpCandles({
    coin: "BTC", interval: "1h", startTime: 3_600_000, endTime: 7_200_000,
    network: "mainnet", fetchImpl,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.hyperliquid.xyz/info");
  assert.equal(calls[0].body.type, "candleSnapshot");
  assert.equal(calls[0].body.req.coin, "BTC");
  assert.equal(calls[0].body.req.interval, "1h");
  assert.equal(result.candles.length, 1);
  assert.equal(result.candles[0].venue, "hyperliquid");
  assert.equal(result.candles[0].network, "mainnet");
  assert.equal(result.candles[0].instrumentKind, "perpetual");
  assert.equal(result.rejectedRows, 0);
});

test("hyperliquid: testnet uses the testnet info endpoint", async () => {
  let url = null;
  await fetchHyperliquidPerpCandles({
    coin: "ETH", interval: "1h", startTime: 0, endTime: 3_600_000, network: "testnet",
    fetchImpl: async (u) => { url = u; return jsonResponse([]); },
  });
  assert.equal(url, "https://api.hyperliquid-testnet.xyz/info");
});

test("hyperliquid: malformed rows are counted as rejected, never zero-filled into candles", async () => {
  const fetchImpl = async () => jsonResponse([
    { t: 0, T: 3_599_999, s: "BTC", i: "1h", o: "", h: "1", l: "1", c: "1", v: "1" },
    { t: 3_600_000, T: 7_199_999, s: "BTC", i: "1h", o: "100", h: "110", l: "90", c: "105", v: "2" },
  ]);
  const result = await fetchHyperliquidPerpCandles({
    coin: "BTC", interval: "1h", startTime: 0, endTime: 7_200_000, network: "mainnet", fetchImpl,
  });
  assert.equal(result.rejectedRows, 1);
  assert.equal(result.candles.length, 1);
  assert.equal(result.candles[0].openTime, 3_600_000);
});

test("hyperliquid: an upstream error status is thrown, not turned into an empty series", async () => {
  const fetchImpl = async () => jsonResponse(null, false, 429);
  await assert.rejects(
    fetchHyperliquidPerpCandles({ coin: "BTC", interval: "1h", startTime: 0, endTime: 3_600_000, network: "mainnet", fetchImpl }),
    /HTTP 429/,
  );
});

test("hyperliquid: an unexpected payload shape is an error", async () => {
  const fetchImpl = async () => jsonResponse({ not: "an array" });
  await assert.rejects(
    fetchHyperliquidPerpCandles({ coin: "BTC", interval: "1h", startTime: 0, endTime: 3_600_000, network: "mainnet", fetchImpl }),
    /Unexpected Hyperliquid/,
  );
});

test("hyperliquid: an unsupported interval is rejected before any request", async () => {
  let called = false;
  await assert.rejects(
    fetchHyperliquidPerpCandles({
      coin: "BTC", interval: "7m", startTime: 0, endTime: 1_000, network: "mainnet",
      fetchImpl: async () => { called = true; return jsonResponse([]); },
    }),
    /Unsupported candle interval/,
  );
  assert.equal(called, false);
});

test("dydx: requests the mapped resolution and ISO window, and normalizes rows as perpetual", async () => {
  let url = null;
  const fetchImpl = async (u) => {
    url = u;
    return jsonResponse({
      candles: [{
        startedAt: "2026-01-01T00:00:00.000Z", ticker: "BTC-USD", resolution: "H1",
        open: "100", high: "110", low: "90", close: "105", baseTokenVolume: "3",
      }],
    });
  };
  const start = Date.parse("2026-01-01T00:00:00.000Z");
  const result = await fetchDydxPerpCandles({
    ticker: "BTC-USD", interval: "1h", startTime: start, endTime: start + 3_600_000,
    network: "mainnet", fetchImpl,
  });
  assert.match(url, /\/candles\/perpetualMarkets\/BTC-USD\?resolution=H1/);
  assert.match(url, /fromISO=2026-01-01T00:00:00\.000Z/);
  assert.equal(result.candles.length, 1);
  assert.equal(result.candles[0].venue, "dydx");
  assert.equal(result.candles[0].instrumentKind, "perpetual");
});

test("dydx: an interval with no dYdX resolution is rejected before any request", async () => {
  let called = false;
  await assert.rejects(
    fetchDydxPerpCandles({
      ticker: "BTC-USD", interval: "3m", startTime: 0, endTime: 1_000, network: "mainnet",
      fetchImpl: async () => { called = true; return jsonResponse({ candles: [] }); },
    }),
    /no resolution/,
  );
  assert.equal(called, false);
});

test("dydx: a missing candles array is an error, not an empty series", async () => {
  const fetchImpl = async () => jsonResponse({ other: true });
  await assert.rejects(
    fetchDydxPerpCandles({ ticker: "BTC-USD", interval: "1h", startTime: 0, endTime: 3_600_000, network: "mainnet", fetchImpl }),
    /Unexpected dYdX/,
  );
});
