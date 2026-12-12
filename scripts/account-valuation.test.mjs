// Account valuation tests against the production module. Covers equity,
// unrealized P&L, missing and stale marks, spot-reference gaps, and the
// incomplete state. No value is substituted from another price source.
import assert from "node:assert/strict";
import { test } from "node:test";
import { valueAccount, valuePosition, VALUATION_MARK_MAX_AGE_MS } from "../server/src/account-valuation.ts";

const longPos = (overrides = {}) => ({
  id: "p1", asset: "SOL", pair: "SOL-USD", venue: "hyperliquid", side: "LONG",
  quantity: 2, entryPrice: 100, margin: 50, ...overrides,
});
const freshMark = (markPrice, overrides = {}) => ({ venue: "hyperliquid", pair: "SOL-USD", markPrice, ageMs: 1_000, ...overrides });

test("unrealized P&L for a long uses venue mark minus entry times quantity", () => {
  const v = valuePosition(longPos(), freshMark(110));
  assert.equal(v.status, "priced");
  assert.equal(v.unrealizedPnl, 20);
  assert.equal(v.priceBasis, "venue_mark");
});

test("unrealized P&L for a short is inverted", () => {
  const v = valuePosition(longPos({ side: "SHORT" }), freshMark(110));
  assert.equal(v.unrealizedPnl, -20);
});

test("equity = USDC + spot-valued tokens + margin + reserved funds + unrealized P&L", () => {
  const account = {
    balances: { USDC: 1000, SOL: 1 },
    positions: [longPos()],
    orders: [{ status: "OPEN", reservedMargin: 10, reservedFee: 1 }],
    fills: [{ pnl: 5 }],
  };
  const result = valueAccount(account, [freshMark(110)], { SOL: 100 });
  assert.equal(result.status, "complete");
  assert.equal(result.balanceValue, 1100);
  assert.equal(result.unrealizedPnl, 20);
  // 1100 (balances) + 50 (margin) + 11 (reserved) + 20 (unrealized)
  assert.equal(result.equity, 1181);
  assert.equal(result.balanceValueBasis, "spot_reference");
});

test("recent-fill realized P&L is reported separately and never added to equity", () => {
  const account = { balances: { USDC: 1000 }, positions: [], orders: [], fills: [{ pnl: 500 }] };
  const result = valueAccount(account, [], {});
  assert.equal(result.recentFillsRealizedPnl, 500);
  assert.equal(result.equity, 1000);
});

test("missing mark makes the account incomplete with no authoritative equity", () => {
  const account = { balances: { USDC: 1000 }, positions: [longPos()], orders: [], fills: [] };
  const result = valueAccount(account, [], {});
  assert.equal(result.status, "incomplete");
  assert.equal(result.equity, null);
  assert.equal(result.unrealizedPnl, null);
  assert.equal(result.positions[0].status, "unpriced");
});

test("dYdX position with no mark is unpriced, never valued from oracle or spot", () => {
  const account = { balances: { USDC: 1000 }, positions: [longPos({ venue: "dydx", pair: "SOL-USD" })], orders: [], fills: [] };
  const result = valueAccount(account, [{ venue: "dydx", pair: "SOL-USD", markPrice: null, ageMs: 1_000 }], { SOL: 100 });
  assert.equal(result.status, "incomplete");
  assert.match(result.positions[0].reason, /no confirmed mark/);
});

test("mark at freshness boundary is priced", () => { const v = valuePosition(longPos(), freshMark(110, { ageMs: VALUATION_MARK_MAX_AGE_MS })); assert.equal(v.status, "priced"); });

test("stale mark is unpriced", () => {
  const v = valuePosition(longPos(), freshMark(110, { ageMs: VALUATION_MARK_MAX_AGE_MS + 1 }));
  assert.equal(v.status, "unpriced");
  assert.match(v.reason, /stale/);
});

test("unknown mark age is unpriced, never fresh", () => {
  const v = valuePosition(longPos(), freshMark(110, { ageMs: null }));
  assert.equal(v.status, "unpriced");
  assert.match(v.reason, /unknown/);
});

test("invalid mark values are unpriced", () => {
  for (const markPrice of [0, -5, Number.NaN]) {
    assert.equal(valuePosition(longPos(), freshMark(markPrice)).status, "unpriced", `mark ${markPrice}`);
  }
});

test("no mark source for a position's venue is unpriced", () => {
  const v = valuePosition(longPos({ venue: "hyperliquid", pair: "ETH-USD" }), undefined);
  assert.equal(v.status, "unpriced");
});

test("non-USDC balance without spot reference makes balance value incomplete", () => {
  const account = { balances: { USDC: 1000, ETH: 2 }, positions: [], orders: [], fills: [] };
  const result = valueAccount(account, [], {});
  assert.equal(result.status, "incomplete");
  assert.equal(result.balanceValue, null);
  assert.match(result.incompleteReasons.join(" "), /No spot reference for ETH/);
});


test("a missing balance reference stays unknown even when later assets are priceable", () => {
  const account = { balances: { USDC: 1000, UNKNOWN: 2, SOL: 1 }, positions: [], orders: [], fills: [] };
  const result = valueAccount(account, [], { SOL: 100 });
  assert.equal(result.status, "incomplete");
  assert.equal(result.balanceValue, null);
  assert.equal(result.equity, null);
});

test("non-finite balances make the balance valuation incomplete", () => {
  const account = { balances: { USDC: 1000, SOL: Number.NaN }, positions: [], orders: [], fills: [] };
  const result = valueAccount(account, [], { SOL: 100 });
  assert.equal(result.status, "incomplete");
  assert.equal(result.balanceValue, null);
  assert.match(result.incompleteReasons.join(" "), /Invalid SOL balance/);
});

test("zero-amount asset without reference does not make the account incomplete", () => {
  const account = { balances: { USDC: 1000, ETH: 0 }, positions: [], orders: [], fills: [] };
  const result = valueAccount(account, [], {});
  assert.equal(result.status, "complete");
  assert.equal(result.equity, 1000);
});

test("one unpriced position among priced ones makes the total incomplete", () => {
  const account = {
    balances: { USDC: 1000 },
    positions: [longPos(), longPos({ id: "p2", venue: "dydx" })],
    orders: [], fills: [],
  };
  const result = valueAccount(account, [freshMark(110)], {});
  assert.equal(result.status, "incomplete");
  assert.equal(result.unrealizedPnl, null);
  assert.equal(result.positions.filter((p) => p.status === "priced").length, 1);
});
