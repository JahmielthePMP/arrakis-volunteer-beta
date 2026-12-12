// Server-authoritative paper-account valuation. Pure: no I/O.
//
// Every value is explicit about its price basis:
//   - Position unrealized P&L uses a verified MARK for that position's venue and
//     pair. Missing or invalid marks are NEVER replaced by spot or oracle prices.
//   - Non-USDC token balances use a SPOT REFERENCE, labelled as such. They are
//     not mark prices.
//   - Realized P&L, unrealized P&L, margin and equity are separate fields.
//
// If any open position lacks a valid mark, the account valuation is "incomplete":
// no authoritative equity total is returned, and the unpriced positions are listed.

export type MarkSource = { venue: string; pair: string; markPrice: number | null; ageMs: number | null };

export type ValuationPosition = {
  id: string;
  asset: string;
  pair: string;
  venue: string;
  side: "LONG" | "SHORT";
  quantity: number;
  entryPrice: number;
  margin: number;
};

export type ValuationAccount = {
  balances: Record<string, number>;
  positions: ValuationPosition[];
  orders: Array<{ status: string; reservedMargin?: number; reservedFee?: number }>;
  fills: Array<{ pnl?: number }>;
};

export type PositionValuation =
  | { id: string; status: "priced"; markPrice: number; unrealizedPnl: number; priceBasis: "venue_mark" }
  | { id: string; status: "unpriced"; reason: string };

export type AccountValuation = {
  status: "complete" | "incomplete";
  // Authoritative totals only when status is "complete".
  equity: number | null;
  unrealizedPnl: number | null;
  // Realized P&L is already inside balances.USDC (closes credit margin + realized
  // P&L back to the ledger). It is reported for display only and is NOT added to equity.
  recentFillsRealizedPnl: number;
  usedMargin: number;
  reservedOrderFunds: number;
  balanceValue: number | null;
  balanceValueBasis: "spot_reference";
  positions: PositionValuation[];
  incompleteReasons: string[];
};

// A mark older than this is not used for valuation (matches the spread freshness rule).
export const VALUATION_MARK_MAX_AGE_MS = 60_000;

export function valuePosition(position: ValuationPosition, mark: MarkSource | undefined): PositionValuation {
  if (!mark) return { id: position.id, status: "unpriced", reason: `No mark source for ${position.venue} ${position.pair}.` };
  if (mark.markPrice === null || mark.markPrice === undefined) {
    return { id: position.id, status: "unpriced", reason: `${position.venue} exposes no confirmed mark for ${position.pair}.` };
  }
  if (!Number.isFinite(mark.markPrice) || mark.markPrice <= 0) {
    return { id: position.id, status: "unpriced", reason: `Mark for ${position.pair} is not a finite positive number.` };
  }
  if (mark.ageMs === null || mark.ageMs === undefined || !Number.isFinite(mark.ageMs)) {
    return { id: position.id, status: "unpriced", reason: `Age of the ${position.pair} mark is unknown.` };
  }
  if (mark.ageMs > VALUATION_MARK_MAX_AGE_MS) {
    return { id: position.id, status: "unpriced", reason: `Mark for ${position.pair} is stale.` };
  }
  const direction = position.side === "LONG" ? 1 : -1;
  const unrealizedPnl = (mark.markPrice - position.entryPrice) * position.quantity * direction;
  return { id: position.id, status: "priced", markPrice: mark.markPrice, unrealizedPnl, priceBasis: "venue_mark" };
}

export function valueAccount(
  account: ValuationAccount,
  marks: MarkSource[],
  spotReference: Record<string, number>,
): AccountValuation {
  const positions = account.positions.map((position) =>
    valuePosition(position, marks.find((mark) => mark.venue === position.venue && mark.pair === position.pair)),
  );
  const incompleteReasons = positions
    .filter((entry): entry is Extract<PositionValuation, { status: "unpriced" }> => entry.status === "unpriced")
    .map((entry) => entry.reason);

  const usedMargin = account.positions.reduce((total, position) => total + position.margin, 0);
  const reservedOrderFunds = account.orders
    .filter((order) => order.status === "OPEN")
    .reduce((total, order) => total + Number(order.reservedMargin || 0) + Number(order.reservedFee || 0), 0);
  const recentFillsRealizedPnl = account.fills.reduce((total, fill) => total + Number(fill.pnl || 0), 0);

  // Balance value uses spot reference for non-USDC assets, labelled as such.
  // Any asset without a reference is a gap that makes the balance value incomplete.
  let balanceValue: number | null = 0;
  for (const [asset, amount] of Object.entries(account.balances)) {
    const value = Number(amount ?? 0);
    if (!Number.isFinite(value)) {
      balanceValue = null;
      incompleteReasons.push(`Invalid ${asset} balance.`);
      continue;
    }
    if (asset === "USDC") {
      // Once any balance is unpriceable, keep the total unknown. Do not let a
      // later asset reset null to zero and accidentally expose a partial sum.
      if (balanceValue !== null) balanceValue += value;
      continue;
    }
    const reference = spotReference[asset];
    if (reference === undefined || !Number.isFinite(reference) || reference <= 0) {
      if (value !== 0) {
        balanceValue = null;
        incompleteReasons.push(`No spot reference for ${asset} balance.`);
      }
      continue;
    }
    if (balanceValue !== null) balanceValue += value * reference;
  }

  const priced = positions.filter((entry): entry is Extract<PositionValuation, { status: "priced" }> => entry.status === "priced");
  const unrealizedPnl = priced.reduce((total, entry) => total + entry.unrealizedPnl, 0);
  const complete = incompleteReasons.length === 0 && balanceValue !== null;

  return {
    status: complete ? "complete" : "incomplete",
    equity: complete ? (balanceValue as number) + usedMargin + reservedOrderFunds + unrealizedPnl : null,
    unrealizedPnl: positions.length === priced.length ? unrealizedPnl : null,
    recentFillsRealizedPnl,
    usedMargin,
    reservedOrderFunds,
    balanceValue,
    balanceValueBasis: "spot_reference",
    positions,
    incompleteReasons,
  };
}
