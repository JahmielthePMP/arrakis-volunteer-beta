// Venue-native perpetual historical candle fetchers. Each fetcher takes an injected
// fetch implementation so tests run offline. Responses pass through the strict
// normalizers in venue-candles.ts; rows that fail normalization are dropped and
// counted, never zero-filled. Binance spot candles are not used here.

import {
  dydxResolutionFor,
  finalizePerpCandles,
  normalizeDydxCandle,
  normalizeHyperliquidCandle,
  type PerpCandle,
} from "./venue-candles.js";
import {
  HISTORICAL_KLINE_INTERVAL_MS,
  planHistoricalFetch,
} from "./historical-klines.js";

export type PerpNetwork = "testnet" | "mainnet";

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export interface PerpCandleResult {
  candles: PerpCandle[];
  /** Rows the venue returned that failed strict normalization. Reported, not hidden. */
  rejectedRows: number;
  /** Number of upstream requests made. */
  requests: number;
  instrumentKind: "perpetual";
}

export const HYPERLIQUID_INFO_URL: Record<PerpNetwork, string> = {
  mainnet: "https://api.hyperliquid.xyz/info",
  testnet: "https://api.hyperliquid-testnet.xyz/info",
};

export const DYDX_INDEXER_URL: Record<PerpNetwork, string> = {
  mainnet: "https://indexer.dydx.trade/v4",
  testnet: "https://indexer.v4testnet.dydx.exchange/v4",
};

// Hyperliquid docs (Pagination): time-range responses return at most 500 elements.
// Windows are sized to that bound so no request silently truncates.
export const HYPERLIQUID_MAX_CANDLES_PER_REQUEST = 500;
// Hyperliquid candleSnapshot retains only the most recent 5000 candles per interval
// (info-endpoint docs). Older starts are clamped and reported as truncated.
export const HYPERLIQUID_RETAINED_CANDLES = 5000;
// dYdX's candle endpoint is paged by limit; this stays within its documented maximum.
export const DYDX_MAX_CANDLES_PER_REQUEST = 1000;

async function postJson(fetchImpl: FetchLike, url: string, body: unknown, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Upstream returned HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function getJson(fetchImpl: FetchLike, url: string, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`Upstream returned HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Hyperliquid perpetual candles via the public info endpoint (candleSnapshot).
 * `coin` is the Hyperliquid coin name, e.g. "BTC". The interval must be one the
 * historical plan supports, and the window is split into bounded requests.
 */
export async function fetchHyperliquidPerpCandles(params: {
  coin: string;
  interval: string;
  startTime: number;
  endTime: number;
  network: PerpNetwork;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}): Promise<PerpCandleResult> {
  const fetchImpl = params.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const timeoutMs = params.timeoutMs ?? 10_000;
  const intervalMs = HISTORICAL_KLINE_INTERVAL_MS[params.interval];
  if (intervalMs === undefined) throw new Error(`Unsupported candle interval: ${params.interval}.`);

  const windowMs = HYPERLIQUID_MAX_CANDLES_PER_REQUEST * intervalMs;
  const windows: Array<{ startTime: number; endTime: number }> = [];
  for (let start = params.startTime; start < params.endTime; start += windowMs) {
    windows.push({ startTime: start, endTime: Math.min(start + windowMs, params.endTime) });
  }

  const candles: PerpCandle[] = [];
  let rejectedRows = 0;
  for (const window of windows) {
    const payload = await postJson(fetchImpl, HYPERLIQUID_INFO_URL[params.network], {
      type: "candleSnapshot",
      req: { coin: params.coin, interval: params.interval, startTime: window.startTime, endTime: window.endTime },
    }, timeoutMs);
    if (!Array.isArray(payload)) throw new Error("Unexpected Hyperliquid candle response.");
    for (const row of payload) {
      const candle = normalizeHyperliquidCandle(row, params.network);
      if (candle === null) rejectedRows += 1;
      else candles.push(candle);
    }
  }

  return {
    candles: finalizePerpCandles(candles, params.startTime, params.endTime),
    rejectedRows,
    requests: windows.length,
    instrumentKind: "perpetual",
  };
}

/**
 * dYdX v4 perpetual candles via the indexer. `ticker` is the dYdX market, e.g.
 * "BTC-USD". Pages by fromISO/toISO windows, with the resolution derived from the
 * interval and rejected if dYdX has no matching resolution.
 */
export async function fetchDydxPerpCandles(params: {
  ticker: string;
  interval: string;
  startTime: number;
  endTime: number;
  network: PerpNetwork;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}): Promise<PerpCandleResult> {
  const fetchImpl = params.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const timeoutMs = params.timeoutMs ?? 10_000;
  const resolution = dydxResolutionFor(params.interval);
  if (resolution === null) throw new Error(`dYdX has no resolution for interval ${params.interval}.`);
  const intervalMs = HISTORICAL_KLINE_INTERVAL_MS[params.interval];

  const windowMs = DYDX_MAX_CANDLES_PER_REQUEST * intervalMs;
  const candles: PerpCandle[] = [];
  let rejectedRows = 0;
  let requests = 0;
  for (let start = params.startTime; start < params.endTime; start += windowMs) {
    const end = Math.min(start + windowMs, params.endTime);
    const url = `${DYDX_INDEXER_URL[params.network]}/candles/perpetualMarkets/${encodeURIComponent(params.ticker)}`
      + `?resolution=${resolution}&fromISO=${new Date(start).toISOString()}`
      + `&toISO=${new Date(end).toISOString()}&limit=${DYDX_MAX_CANDLES_PER_REQUEST}`;
    const payload = await getJson(fetchImpl, url, timeoutMs);
    requests += 1;
    const rows = (payload as { candles?: unknown })?.candles;
    if (!Array.isArray(rows)) throw new Error("Unexpected dYdX candle response.");
    for (const row of rows) {
      const candle = normalizeDydxCandle(row, params.network);
      if (candle === null) rejectedRows += 1;
      else candles.push(candle);
    }
  }

  return {
    candles: finalizePerpCandles(candles, params.startTime, params.endTime),
    rejectedRows,
    requests,
    instrumentKind: "perpetual",
  };
}

// Re-exported so callers can size a request before fetching.
export { planHistoricalFetch };
