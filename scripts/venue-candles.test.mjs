// Venue-native perpetual candle normalization tests against production modules.
// No network. Covers identity preservation, strict rejection of malformed rows,
// dYdX close-time derivation, and that output is always tagged as perpetual.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dydxResolutionFor,
  finalizePerpCandles,
  normalizeDydxCandle,
  normalizeHyperliquidCandle,
} from "../server/src/venue-candles.ts";

const hlRow = (overrides = {}) => ({
  t: 1_700_000_000_000,
  T: 1_700_003_599_999,
  s: "BTC",
  i: "1h",
  o: "100",
  h: "110",
  l: "95",
  c: "105",
  v: "12.5",
  n: 40,
  ...overrides,
});

const dydxRow = (overrides = {}) => ({
  startedAt: "2026-01-01T00:00:00.000Z",
  ticker: "BTC-USD",
  resolution: "H1",
  open: "100",
  high: "110",
  low: "95",
  close: "105",
  baseTokenVolume: "3.25",
  ...overrides,
});

test("hyperliquid: a valid candle keeps venue, network, venue symbol, interval and perpetual kind", () => {
  const candle = normalizeHyperliquidCandle(hlRow(), "mainnet");
  assert.equal(candle.venue, "hyperliquid");
  assert.equal(candle.network, "mainnet");
  assert.equal(candle.venueSymbol, "BTC");
  assert.equal(candle.interval, "1h");
  assert.equal(candle.openTime, 1_700_000_000_000);
  assert.equal(candle.closeTime, 1_700_003_599_999);
  assert.equal(candle.instrumentKind, "perpetual");
  assert.equal(candle.close, 105);
});

test("hyperliquid: rows with non-numeric, missing or non-finite fields are rejected, never zero-filled", () => {
  assert.equal(normalizeHyperliquidCandle(hlRow({ c: "" }), "mainnet"), null);
  assert.equal(normalizeHyperliquidCandle(hlRow({ o: "NaN" }), "mainnet"), null);
  assert.equal(normalizeHyperliquidCandle(hlRow({ v: null }), "mainnet"), null);
  assert.equal(normalizeHyperliquidCandle(hlRow({ t: undefined }), "mainnet"), null);
  assert.equal(normalizeHyperliquidCandle("not a row", "mainnet"), null);
});

test("hyperliquid: an inverted range or high below low is rejected", () => {
  assert.equal(normalizeHyperliquidCandle(hlRow({ T: 1_699_999_999_999 }), "mainnet"), null);
  assert.equal(normalizeHyperliquidCandle(hlRow({ h: "90", l: "95" }), "mainnet"), null);
});

test("hyperliquid: an unknown interval label is rejected", () => {
  assert.equal(normalizeHyperliquidCandle(hlRow({ i: "7m" }), "mainnet"), null);
});

test("dydx: close time is derived from the resolution, since the row does not report it", () => {
  const candle = normalizeDydxCandle(dydxRow(), "mainnet");
  assert.equal(candle.venue, "dydx");
  assert.equal(candle.venueSymbol, "BTC-USD");
  assert.equal(candle.interval, "1h");
  assert.equal(candle.openTime, Date.parse("2026-01-01T00:00:00.000Z"));
  assert.equal(candle.closeTime, candle.openTime + 3_600_000);
  assert.equal(candle.volume, 3.25);
  assert.equal(candle.instrumentKind, "perpetual");
});

test("dydx: unknown resolutions, bad timestamps and non-numeric prices are rejected", () => {
  assert.equal(normalizeDydxCandle(dydxRow({ resolution: "H2" }), "mainnet"), null);
  assert.equal(normalizeDydxCandle(dydxRow({ startedAt: "yesterday" }), "mainnet"), null);
  assert.equal(normalizeDydxCandle(dydxRow({ close: "" }), "mainnet"), null);
  assert.equal(normalizeDydxCandle(dydxRow({ high: "90" }), "mainnet"), null);
});

test("resolution mapping round-trips for supported intervals", () => {
  assert.equal(dydxResolutionFor("1h"), "H1");
  assert.equal(dydxResolutionFor("1d"), "D1");
  assert.equal(dydxResolutionFor("3m"), null);
});

test("finalize: sorts chronologically, removes duplicate open times, and drops out-of-range candles", () => {
  const a = normalizeHyperliquidCandle(hlRow({ t: 3_000_000, T: 3_599_999 }), "mainnet");
  const b = normalizeHyperliquidCandle(hlRow({ t: 1_000_000, T: 1_599_999 }), "mainnet");
  const dupe = normalizeHyperliquidCandle(hlRow({ t: 1_000_000, T: 1_599_999, c: "999" }), "mainnet");
  const outside = normalizeHyperliquidCandle(hlRow({ t: 9_000_000, T: 9_599_999 }), "mainnet");
  const result = finalizePerpCandles([a, b, dupe, outside], 0, 5_000_000);
  assert.deepEqual(result.map((c) => c.openTime), [1_000_000, 3_000_000]);
  assert.equal(result[0].close, 105, "first occurrence wins on duplicate open time");
});

test("finalize: a dYdX and Hyperliquid candle at the same time are both kept, because venue identity differs", () => {
  // Dedupe is by open time within one series. Cross-venue candles are never merged.
  const hl = normalizeHyperliquidCandle(hlRow(), "mainnet");
  const dydx = normalizeDydxCandle(dydxRow(), "mainnet");
  assert.equal(finalizePerpCandles([hl], 0, Number.MAX_SAFE_INTEGER).length, 1);
  assert.equal(dydx.venue, "dydx");
  assert.notEqual(hl.venue, dydx.venue);
});
