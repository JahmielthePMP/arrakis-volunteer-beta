// Price-semantics rules, tested against the production dYdX normalization.
// Oracle must never populate mark, a missing mark is null, and malformed oracle
// values never produce a number.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mapDydxPerpetualMarkets } from "../server/src/dydx-normalization.ts";

const FIXED_TIME = "2026-12-02T00:00:00.000Z";

test("dYdX oraclePrice maps only to oraclePrice, never to markPrice", () => {
  const [market] = mapDydxPerpetualMarkets({ "BTC-USD": { ticker: "BTC-USD", oraclePrice: "77574" } }, FIXED_TIME);
  assert.equal(market.oraclePrice, 77574);
  assert.equal(market.markPrice, null);
});

test("markPrice stays null even when the raw payload carries a mark-like field", () => {
  const [market] = mapDydxPerpetualMarkets({ "SOL-USD": { ticker: "SOL-USD", oraclePrice: "96.8", markPrice: "97.1" } }, FIXED_TIME);
  assert.equal(market.markPrice, null);
  assert.equal(market.oraclePrice, 96.8);
});

test("missing oraclePrice yields null oracle and null mark", () => {
  const [market] = mapDydxPerpetualMarkets({ "ETH-USD": { ticker: "ETH-USD" } }, FIXED_TIME);
  assert.equal(market.oraclePrice, null);
  assert.equal(market.markPrice, null);
});

test("malformed or non-numeric oracle values never become numbers", () => {
  const malformed = ["", "abc", "NaN", "Infinity", "1e400", null, undefined, {}, []];
  for (const value of malformed) {
    const [market] = mapDydxPerpetualMarkets({ "X-USD": { ticker: "X-USD", oraclePrice: value } }, FIXED_TIME);
    assert.ok(market.oraclePrice === null || Number.isFinite(market.oraclePrice), `oracle ${String(value)} leaked as non-finite`);
    assert.equal(market.markPrice, null);
  }
});

test("multiple markets are each normalized independently", () => {
  const markets = mapDydxPerpetualMarkets({
    "BTC-USD": { ticker: "BTC-USD", oraclePrice: "77574" },
    "ETH-USD": { ticker: "ETH-USD", oraclePrice: "bad" },
    "SOL-USD": { ticker: "SOL-USD", oraclePrice: "96.8" },
  }, FIXED_TIME);
  assert.equal(markets.length, 3);
  assert.deepEqual(markets.map((market) => market.symbol), ["BTC-USD", "ETH-USD", "SOL-USD"]);
  assert.deepEqual(markets.map((market) => market.oraclePrice), [77574, null, 96.8]);
  assert.ok(markets.every((market) => market.markPrice === null));
});
