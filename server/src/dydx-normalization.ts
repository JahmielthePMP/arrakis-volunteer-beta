import type { NormalizedMarket } from "./types.js";

// Strict decimal parser. Accepts a finite JS number, or a string that is a plain
// decimal literal. Everything else (empty strings, NaN/Infinity words, overflow
// to Infinity, objects, arrays, null, undefined) yields null. This deliberately
// avoids Number() coercion, where Number([]) === 0.
const DECIMAL_LITERAL = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

export function strictNumeric(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!DECIMAL_LITERAL.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

// Pure normalization of the dYdX v4 perpetualMarkets `markets` object. Kept free
// of server side effects so the production mapping can be tested directly.
// dYdX documents oraclePrice only; no confirmed mark-price source exists, so
// markPrice is null and oracle is never copied into it.
export function mapDydxPerpetualMarkets(markets: object, updatedAt = new Date().toISOString()): NormalizedMarket[] {
  return Object.entries(markets).map(([ticker, value]) => {
    const market = value as Record<string, unknown>;
    const symbol = String(market.ticker ?? ticker);
    const [baseFromSymbol, quoteFromSymbol] = symbol.split("-");

    return {
      venue: "dydx",
      network: "mainnet",
      symbol,
      baseAsset: String(market.baseAsset ?? baseFromSymbol ?? symbol),
      quoteAsset: String(market.quoteAsset ?? quoteFromSymbol ?? "USD"),
      markPrice: null,
      oraclePrice: strictNumeric(market.oraclePrice),
      fundingRate: strictNumeric(market.nextFundingRate),
      openInterest: strictNumeric(market.openInterest),
      priceChange24h: strictNumeric(market.priceChange24H),
      volume24h: strictNumeric(market.volume24H),
      updatedAt,
    };
  });
}
