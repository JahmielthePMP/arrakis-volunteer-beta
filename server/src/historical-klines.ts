// Historical spot candle retrieval planning and merging. Pure: no I/O, so the
// pagination, boundary, deduplication and ordering rules are testable directly.
//
// Candle interval and historical range are separate inputs. The interval is
// chosen from the range so a multi-year chart never requests one-minute candles
// across years.

export const BINANCE_KLINES_MAX_PER_REQUEST = 1000;

// Hard ceiling on requests for one historical call. Bounds upstream load even if
// the window is misconfigured.
export const HISTORICAL_KLINES_MAX_REQUESTS = 25;

export const HISTORICAL_KLINE_INTERVAL_MS: Record<string, number> = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "30m": 1_800_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "12h": 43_200_000,
  "1d": 86_400_000,
  "1w": 604_800_000,
  "1M": 2_592_000_000,
};

export const SUPPORTED_HISTORICAL_INTERVALS = Object.keys(HISTORICAL_KLINE_INTERVAL_MS);

export type HistoricalRange = "1D" | "1W" | "1M" | "3M" | "6M" | "1Y" | "3Y" | "5Y" | "7Y" | "ALL";

const RANGE_MS: Record<Exclude<HistoricalRange, "ALL">, number> = {
  "1D": 86_400_000,
  "1W": 7 * 86_400_000,
  "1M": 30 * 86_400_000,
  "3M": 91 * 86_400_000,
  "6M": 182 * 86_400_000,
  "1Y": 365 * 86_400_000,
  "3Y": 3 * 365 * 86_400_000,
  "5Y": 5 * 365 * 86_400_000,
  "7Y": 7 * 365 * 86_400_000,
};

// Binance spot began in mid-2017 for BTC. ALL requests from this floor; the
// provider returns only what exists, and coverage reporting says so.
export const HISTORY_FLOOR_MS = Date.UTC(2017, 0, 1);

export type HistoricalPlan = {
  interval: string;
  startTime: number;
  endTime: number;
  // Sub-windows, each small enough for one request, in chronological order.
  windows: Array<{ startTime: number; endTime: number }>;
  estimatedCandles: number;
};

// Maximum candles a whole historical call may produce, across all windows.
export const HISTORICAL_MAX_CANDLES = BINANCE_KLINES_MAX_PER_REQUEST * HISTORICAL_KLINES_MAX_REQUESTS;

// Chooses the finest supported interval whose candle count for the span stays
// within HISTORICAL_MAX_CANDLES. An explicitly preferred interval is honoured or
// rejected, never silently replaced. Returns null when nothing fits.
export function chooseIntervalForRange(startTime: number, endTime: number, preferred?: string): string | null {
  const spanMs = endTime - startTime;
  const fits = (interval: string) => Math.ceil(spanMs / HISTORICAL_KLINE_INTERVAL_MS[interval]) <= HISTORICAL_MAX_CANDLES;

  if (preferred !== undefined) {
    if (HISTORICAL_KLINE_INTERVAL_MS[preferred] === undefined) return null;
    return fits(preferred) ? preferred : null;
  }
  return SUPPORTED_HISTORICAL_INTERVALS.find(fits) ?? null;
}

export function resolveRange(range: HistoricalRange, nowMs: number): { startTime: number; endTime: number } {
  if (range === "ALL") return { startTime: HISTORY_FLOOR_MS, endTime: nowMs };
  return { startTime: Math.max(HISTORY_FLOOR_MS, nowMs - RANGE_MS[range]), endTime: nowMs };
}

// Splits [startTime, endTime) into windows that each hold at most
// BINANCE_KLINES_MAX_PER_REQUEST candles at the given interval. The number of
// windows is capped; a plan that would exceed the cap is rejected, not truncated.
export function planHistoricalFetch(params: {
  interval: string;
  startTime: number;
  endTime: number;
}): HistoricalPlan {
  const intervalMs = HISTORICAL_KLINE_INTERVAL_MS[params.interval];
  if (intervalMs === undefined) {
    throw new Error(`Unsupported candle interval: ${params.interval}.`);
  }
  if (!Number.isFinite(params.startTime) || !Number.isFinite(params.endTime) || params.endTime <= params.startTime) {
    throw new Error("Historical window must have a positive, finite duration.");
  }

  const windowMs = BINANCE_KLINES_MAX_PER_REQUEST * intervalMs;
  const windows: Array<{ startTime: number; endTime: number }> = [];
  for (let start = params.startTime; start < params.endTime; start += windowMs) {
    windows.push({ startTime: start, endTime: Math.min(start + windowMs, params.endTime) });
  }

  if (windows.length > HISTORICAL_KLINES_MAX_REQUESTS) {
    throw new Error(
      `Requested history needs ${windows.length} upstream requests; the limit is ${HISTORICAL_KLINES_MAX_REQUESTS}. Choose a coarser interval or a shorter range.`,
    );
  }

  return {
    interval: params.interval,
    startTime: params.startTime,
    endTime: params.endTime,
    windows,
    estimatedCandles: Math.ceil((params.endTime - params.startTime) / intervalMs),
  };
}

export type RawCandleRow = {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closeTime: number;
};

// Merges candles from several windows: removes duplicates by openTime, sorts
// chronologically, and drops anything outside the requested range. Windows share
// no boundary by construction, but a provider may echo the boundary candle, so
// dedupe is still applied.
export function mergeHistoricalCandles(
  batches: RawCandleRow[][],
  startTime: number,
  endTime: number,
): RawCandleRow[] {
  const byOpenTime = new Map<number, RawCandleRow>();
  for (const batch of batches) {
    for (const candle of batch) {
      if (candle.openTime < startTime || candle.openTime >= endTime) continue;
      if (!byOpenTime.has(candle.openTime)) byOpenTime.set(candle.openTime, candle);
    }
  }
  return [...byOpenTime.values()].sort((a, b) => a.openTime - b.openTime);
}

export type HistoricalCoverage = {
  requestedStartTime: number;
  requestedEndTime: number;
  returnedFirstOpenTime: number | null;
  returnedLastOpenTime: number | null;
  // True when the first returned candle starts after the requested start, meaning
  // the provider has no earlier data for this range.
  startsAfterRequest: boolean;
  candleCount: number;
  complete: boolean;
};

export function describeCoverage(
  candles: RawCandleRow[],
  requestedStartTime: number,
  requestedEndTime: number,
  intervalMs: number,
): HistoricalCoverage {
  if (candles.length === 0) {
    return {
      requestedStartTime,
      requestedEndTime,
      returnedFirstOpenTime: null,
      returnedLastOpenTime: null,
      startsAfterRequest: true,
      candleCount: 0,
      complete: false,
    };
  }
  const first = candles[0].openTime;
  const last = candles[candles.length - 1].openTime;
  // A requested start earlier than one interval before the first candle means the
  // provider has no data for the leading part of the range.
  const startsAfterRequest = first - requestedStartTime >= intervalMs;
  return {
    requestedStartTime,
    requestedEndTime,
    returnedFirstOpenTime: first,
    returnedLastOpenTime: last,
    startsAfterRequest,
    candleCount: candles.length,
    complete: !startsAfterRequest,
  };
}
