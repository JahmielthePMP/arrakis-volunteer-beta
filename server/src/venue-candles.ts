// Venue-native perpetual candle normalization. Pure: no I/O. Each function maps one
// venue's candle payload into a single internal shape that keeps venue, network,
// market and timestamp identity. Spot candles from Binance are never passed here;
// they belong to the supplementary spot-reference path in reference-data.ts.

import { strictNumeric } from "./dydx-normalization.js";
import { HISTORICAL_KLINE_INTERVAL_MS } from "./historical-klines.js";

export type PerpCandleVenue = "hyperliquid" | "dydx";

export interface PerpCandle {
  venue: PerpCandleVenue;
  network: "testnet" | "mainnet";
  /** Venue market identifier, kept verbatim, e.g. "BTC" (Hyperliquid) or "BTC-USD" (dYdX). */
  venueSymbol: string;
  /** Candle interval in the venue's own resolution label, e.g. "1h" (Hyperliquid) or "H1" (dYdX resolution). */
  interval: string;
  openTime: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Base-asset volume. */
  volume: number;
  /** Always "perpetual". Consumers must not mix this with spot candles. */
  instrumentKind: "perpetual";
}

const HYPERLIQUID_INTERVALS = new Set(["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "8h", "12h", "1d", "3d", "1w", "1M"]);

// dYdX resolution labels, mapped to the internal interval labels used elsewhere.
// Verified against docs.dydx.xyz CandleResolution: M1, M5, M15, M30, H1, H4, D1.
const DYDX_RESOLUTION_TO_INTERVAL: Record<string, string> = {
  M1: "1m",
  M5: "5m",
  M15: "15m",
  M30: "30m",
  H1: "1h",
  H4: "4h",
  D1: "1d",
};

export function dydxResolutionFor(interval: string): string | null {
  for (const [resolution, mapped] of Object.entries(DYDX_RESOLUTION_TO_INTERVAL)) {
    if (mapped === interval) return resolution;
  }
  return null;
}

export function isHyperliquidInterval(interval: string): boolean {
  return HYPERLIQUID_INTERVALS.has(interval) && HISTORICAL_KLINE_INTERVAL_MS[interval] !== undefined;
}

function parseTime(value: unknown): number | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function parseIsoTime(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Normalizes one row of Hyperliquid's `candleSnapshot` info response. The row
 * uses short keys: t/T open/close time, o/h/l/c open/high/low/close, v volume,
 * i interval, s coin. Any row with a missing or non-finite field is rejected
 * (null), never coerced to zero.
 */
export function normalizeHyperliquidCandle(
  row: unknown,
  network: "testnet" | "mainnet",
): PerpCandle | null {
  if (typeof row !== "object" || row === null) return null;
  const r = row as Record<string, unknown>;
  const openTime = parseTime(r.t);
  const closeTime = parseTime(r.T);
  const open = strictNumeric(r.o);
  const high = strictNumeric(r.h);
  const low = strictNumeric(r.l);
  const close = strictNumeric(r.c);
  const volume = strictNumeric(r.v);
  const interval = typeof r.i === "string" ? r.i : null;
  const venueSymbol = typeof r.s === "string" ? r.s : null;
  if (openTime === null || closeTime === null || open === null || high === null
    || low === null || close === null || volume === null || interval === null
    || venueSymbol === null || !isHyperliquidInterval(interval)) {
    return null;
  }
  if (closeTime <= openTime || high < low) return null;
  return {
    venue: "hyperliquid",
    network,
    venueSymbol,
    interval,
    openTime,
    closeTime,
    open,
    high,
    low,
    close,
    volume,
    instrumentKind: "perpetual",
  };
}

/**
 * Normalizes one row of dYdX v4 `/candles/perpetualMarkets/{ticker}`. Rows use
 * startedAt (ISO), resolution, open/high/low/close and baseTokenVolume. The
 * close time is derived from the resolution because the row does not report it.
 */
export function normalizeDydxCandle(
  row: unknown,
  network: "testnet" | "mainnet",
): PerpCandle | null {
  if (typeof row !== "object" || row === null) return null;
  const r = row as Record<string, unknown>;
  const resolution = typeof r.resolution === "string" ? r.resolution : null;
  const interval = resolution === null ? null : DYDX_RESOLUTION_TO_INTERVAL[resolution] ?? null;
  const openTime = parseIsoTime(r.startedAt);
  const ticker = typeof r.ticker === "string" ? r.ticker : null;
  const open = strictNumeric(r.open);
  const high = strictNumeric(r.high);
  const low = strictNumeric(r.low);
  const close = strictNumeric(r.close);
  const volume = strictNumeric(r.baseTokenVolume);
  if (interval === null || openTime === null || ticker === null || open === null
    || high === null || low === null || close === null || volume === null) {
    return null;
  }
  const closeTime = openTime + HISTORICAL_KLINE_INTERVAL_MS[interval];
  if (high < low) return null;
  return {
    venue: "dydx",
    network,
    venueSymbol: ticker,
    interval,
    openTime,
    closeTime,
    open,
    high,
    low,
    close,
    volume,
    instrumentKind: "perpetual",
  };
}

/**
 * Sorts, de-duplicates by openTime and keeps only candles whose open time lies in
 * [startTime, endTime). Rows that failed normalization must already be removed.
 */
export function finalizePerpCandles(candles: PerpCandle[], startTime: number, endTime: number): PerpCandle[] {
  const byOpen = new Map<number, PerpCandle>();
  for (const candle of candles) {
    if (candle.openTime < startTime || candle.openTime >= endTime) continue;
    if (!byOpen.has(candle.openTime)) byOpen.set(candle.openTime, candle);
  }
  return [...byOpen.values()].sort((a, b) => a.openTime - b.openTime);
}
