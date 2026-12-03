// Spread classifier tests against the production module. Covers every per-leg
// reason code, mixed outcomes, status precedence and the spread calculation.
import assert from "node:assert/strict";
import { test } from "node:test";
import { classifySpreadObservation, SPREAD_MARK_MAX_AGE_MS } from "../server/src/spread-classifier.ts";

const good = (venue, overrides = {}) => ({
  venue,
  fetchFailed: false,
  marketFound: true,
  markPrice: 100,
  ageMs: 1_000,
  ...overrides,
});

const codeOf = (result, venue) => result.legs.find((leg) => leg.venue === venue).code;

test("valid: both legs confirmed and fresh yields a spread", () => {
  const result = classifySpreadObservation(good("hyperliquid", { markPrice: 101 }), good("dydx", { markPrice: 99 }));
  assert.equal(result.status, "valid");
  assert.equal(codeOf(result, "hyperliquid"), "ok");
  assert.equal(codeOf(result, "dydx"), "ok");
});

test("valid spread percentage is |a-b| / mean * 100", () => {
  const result = classifySpreadObservation(good("hyperliquid", { markPrice: 101 }), good("dydx", { markPrice: 99 }));
  assert.equal(result.status, "valid");
  assert.equal(result.averagePrice, 100);
  assert.ok(Math.abs(result.spreadPct - 2) < 1e-12);
});

test("identical marks produce zero spread only when both are valid", () => {
  const result = classifySpreadObservation(good("hyperliquid", { markPrice: 50 }), good("dydx", { markPrice: 50 }));
  assert.equal(result.status, "valid");
  assert.equal(result.spreadPct, 0);
});

test("venue_fetch_failed yields unavailable, not zero spread", () => {
  const result = classifySpreadObservation(good("hyperliquid"), good("dydx", { fetchFailed: true, markPrice: null }));
  assert.equal(result.status, "unavailable");
  assert.equal(codeOf(result, "dydx"), "venue_fetch_failed");
  assert.equal("spreadPct" in result, false);
});

test("market_missing yields unavailable", () => {
  const result = classifySpreadObservation(good("hyperliquid", { marketFound: false, markPrice: null }), good("dydx"));
  assert.equal(result.status, "unavailable");
  assert.equal(codeOf(result, "hyperliquid"), "market_missing");
});

test("mark_unconfirmed (dYdX null mark) yields unavailable with a distinct code", () => {
  const result = classifySpreadObservation(good("hyperliquid"), good("dydx", { markPrice: null }));
  assert.equal(result.status, "unavailable");
  assert.equal(codeOf(result, "dydx"), "mark_unconfirmed");
});

test("mark_invalid: zero, negative and non-finite marks are invalid", () => {
  for (const markPrice of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const result = classifySpreadObservation(good("hyperliquid", { markPrice }), good("dydx"));
    assert.equal(result.status, "invalid", `mark ${markPrice}`);
    assert.equal(codeOf(result, "hyperliquid"), "mark_invalid");
  }
});

test("mark_stale: age beyond the freshness limit is invalid", () => {
  const result = classifySpreadObservation(good("hyperliquid", { ageMs: SPREAD_MARK_MAX_AGE_MS + 1 }), good("dydx"));
  assert.equal(result.status, "invalid");
  assert.equal(codeOf(result, "hyperliquid"), "mark_stale");
});

test("age exactly at the limit is still fresh", () => {
  const result = classifySpreadObservation(good("hyperliquid", { ageMs: SPREAD_MARK_MAX_AGE_MS }), good("dydx"));
  assert.equal(result.status, "valid");
});

test("age_unknown: null, undefined and non-finite ages are never fresh", () => {
  for (const ageMs of [null, undefined, Number.NaN]) {
    const result = classifySpreadObservation(good("hyperliquid", { ageMs }), good("dydx"));
    assert.equal(result.status, "invalid", `age ${String(ageMs)}`);
    assert.equal(codeOf(result, "hyperliquid"), "age_unknown");
  }
});

test("status precedence: invalid outranks unavailable", () => {
  // dYdX is unavailable (fetch failed) while Hyperliquid has a stale mark.
  const result = classifySpreadObservation(
    good("hyperliquid", { ageMs: SPREAD_MARK_MAX_AGE_MS + 1 }),
    good("dydx", { fetchFailed: true }),
  );
  assert.equal(result.status, "invalid");
  assert.equal(codeOf(result, "dydx"), "venue_fetch_failed");
  assert.equal(codeOf(result, "hyperliquid"), "mark_stale");
});

test("mixed: one unavailable leg and one valid leg is unavailable, with per-leg codes", () => {
  const result = classifySpreadObservation(good("hyperliquid"), good("dydx", { markPrice: null }));
  assert.equal(result.status, "unavailable");
  assert.equal(codeOf(result, "hyperliquid"), "ok");
  assert.equal(codeOf(result, "dydx"), "mark_unconfirmed");
});

test("every result carries a leg entry for each venue", () => {
  const result = classifySpreadObservation(good("hyperliquid"), good("dydx", { markPrice: null }));
  assert.deepEqual(result.legs.map((leg) => leg.venue), ["hyperliquid", "dydx"]);
});
