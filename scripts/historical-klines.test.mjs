// Historical spot-candle planning and merging, tested against the production
// module. Covers pagination windows, date boundaries, deduplication, chronological
// ordering, the request cap, interval selection and coverage reporting.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BINANCE_KLINES_MAX_PER_REQUEST,
  chooseIntervalForRange,
  describeCoverage,
  HISTORICAL_KLINE_INTERVAL_MS,
  HISTORICAL_KLINES_MAX_REQUESTS,
  HISTORICAL_MAX_CANDLES,
  HISTORY_FLOOR_MS,
  mergeHistoricalCandles,
  planHistoricalFetch,
  resolveRange,
} from "../server/src/historical-klines.ts";

const HOUR = 3_600_000;
const DAY = 86_400_000;

test("a single short window produces one request covering the whole range", () => {
  const plan = planHistoricalFetch({ interval: "1h", startTime: 0, endTime: 100 * HOUR });
  assert.equal(plan.windows.length, 1);
  assert.deepEqual(plan.windows[0], { startTime: 0, endTime: 100 * HOUR });
  assert.equal(plan.estimatedCandles, 100);
});

test("windows are contiguous, non-overlapping and each holds at most 1000 candles", () => {
  const start = 0;
  const end = 3_000 * HOUR;
  const plan = planHistoricalFetch({ interval: "1h", startTime: start, endTime: end });
  assert.equal(plan.windows[0].startTime, start);
  assert.equal(plan.windows.at(-1).endTime, end);
  for (let index = 1; index < plan.windows.length; index += 1) {
    assert.equal(plan.windows[index].startTime, plan.windows[index - 1].endTime, "contiguous");
  }
  for (const window of plan.windows) {
    const candles = (window.endTime - window.startTime) / HOUR;
    assert.ok(candles <= BINANCE_KLINES_MAX_PER_REQUEST, `window holds ${candles} candles`);
  }
});

test("the final window is clipped to endTime, not extended past it", () => {
  const end = 2_500 * HOUR + 7 * HOUR;
  const plan = planHistoricalFetch({ interval: "1h", startTime: 0, endTime: end });
  assert.equal(plan.windows.at(-1).endTime, end);
});

test("a request needing more than the cap is rejected, never truncated", () => {
  // 1m candles across 7 years far exceed 25 requests of 1000 candles.
  const sevenYears = 7 * 365 * DAY;
  assert.throws(
    () => planHistoricalFetch({ interval: "1m", startTime: 0, endTime: sevenYears }),
    /upstream requests; the limit is/,
  );
});

test("unsupported interval and non-positive duration are rejected", () => {
  assert.throws(() => planHistoricalFetch({ interval: "2s", startTime: 0, endTime: HOUR }), /Unsupported candle interval/);
  assert.throws(() => planHistoricalFetch({ interval: "1h", startTime: HOUR, endTime: HOUR }), /positive, finite duration/);
  assert.throws(() => planHistoricalFetch({ interval: "1h", startTime: 0, endTime: Number.NaN }), /positive, finite duration/);
});

test("seven years at a daily interval fits within the request cap", () => {
  const start = Date.UTC(2019, 0, 1);
  const end = Date.UTC(2026, 0, 1);
  assert.equal(chooseIntervalForRange(start, end) !== null, true);
  const plan = planHistoricalFetch({ interval: "1d", startTime: start, endTime: end });
  assert.ok(plan.windows.length <= HISTORICAL_KLINES_MAX_REQUESTS);
});

test("interval is chosen from the range; an explicit interval is honoured or rejected, never replaced", () => {
  const sevenYears = 7 * 365 * DAY;
  // The finest interval is picked for a short range.
  assert.equal(chooseIntervalForRange(0, DAY), "1m");
  // An explicit interval that exceeds the cap returns null rather than a different interval.
  assert.equal(chooseIntervalForRange(0, sevenYears, "1m"), null);
  assert.equal(chooseIntervalForRange(0, sevenYears, "1d"), "1d");
  assert.equal(chooseIntervalForRange(0, DAY, "bogus"), null);
});

test("the candle cap is the documented ceiling", () => {
  assert.equal(HISTORICAL_MAX_CANDLES, BINANCE_KLINES_MAX_PER_REQUEST * HISTORICAL_KLINES_MAX_REQUESTS);
});

test("resolveRange clamps ALL and any long range to the history floor", () => {
  const now = Date.UTC(2026, 11, 1);
  assert.equal(resolveRange("ALL", now).startTime, HISTORY_FLOOR_MS);
  assert.equal(resolveRange("7Y", now).startTime, now - 7 * 365 * DAY);
  // A range longer than the floor is clamped to the floor.
  assert.equal(resolveRange("7Y", Date.UTC(2018, 0, 1)).startTime, HISTORY_FLOOR_MS);
  assert.equal(resolveRange("1D", now).endTime, now);
});

test("deduplication removes a boundary candle echoed by two windows", () => {
  const a = { openTime: 1000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10, closeTime: 1999 };
  const b = { ...a, volume: 99 };
  const c = { openTime: 2000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 5, closeTime: 2999 };
  const merged = mergeHistoricalCandles([[a], [b, c]], 0, 10_000);
  assert.deepEqual(merged.map((candle) => candle.openTime), [1000, 2000]);
  assert.equal(merged[0].volume, 10, "first occurrence wins");
});

test("merged output is sorted chronologically even when batches arrive out of order", () => {
  const candle = (openTime) => ({ openTime, open: 1, high: 1, low: 1, close: 1, volume: 1, closeTime: openTime + 1 });
  const merged = mergeHistoricalCandles([[candle(3000)], [candle(1000)], [candle(2000)]], 0, 10_000);
  assert.deepEqual(merged.map((candle) => candle.openTime), [1000, 2000, 3000]);
});

test("candles outside the requested range are dropped at both boundaries", () => {
  const candle = (openTime) => ({ openTime, open: 1, high: 1, low: 1, close: 1, volume: 1, closeTime: openTime + 1 });
  // startTime is inclusive, endTime is exclusive.
  const merged = mergeHistoricalCandles([[candle(99), candle(100), candle(199), candle(200)]], 100, 200);
  assert.deepEqual(merged.map((candle) => candle.openTime), [100, 199]);
});

test("empty batches contribute nothing and do not throw", () => {
  assert.deepEqual(mergeHistoricalCandles([[], []], 0, 1000), []);
});

test("coverage reports a shortfall when the provider has no data for the start of the range", () => {
  const candle = (openTime) => ({ openTime, open: 1, high: 1, low: 1, close: 1, volume: 1, closeTime: openTime + 1 });
  const interval = HISTORICAL_KLINE_INTERVAL_MS["1d"];
  const start = 0;
  const end = 100 * DAY;
  const coverage = describeCoverage([candle(40 * DAY), candle(41 * DAY)], start, end, interval);
  assert.equal(coverage.complete, false);
  assert.equal(coverage.startsAfterRequest, true);
  assert.equal(coverage.returnedFirstOpenTime, 40 * DAY);
});

test("coverage is complete when data begins within one interval of the requested start", () => {
  const candle = (openTime) => ({ openTime, open: 1, high: 1, low: 1, close: 1, volume: 1, closeTime: openTime + 1 });
  const interval = HISTORICAL_KLINE_INTERVAL_MS["1d"];
  const coverage = describeCoverage([candle(0), candle(DAY)], 0, 2 * DAY, interval);
  assert.equal(coverage.complete, true);
});

test("empty result is reported as incomplete with no returned bounds", () => {
  const coverage = describeCoverage([], 0, DAY, HISTORICAL_KLINE_INTERVAL_MS["1h"]);
  assert.equal(coverage.complete, false);
  assert.equal(coverage.candleCount, 0);
  assert.equal(coverage.returnedFirstOpenTime, null);
});
