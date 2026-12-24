
import {
  BINANCE_KLINES_MAX_PER_REQUEST,
  mergeHistoricalCandles,
  planHistoricalFetch,
} from "./historical-klines.js";

export type ReferenceAsset = "BTC" | "ETH" | "SOL" | "BNB";

export type ReferenceProviderName = "binance" | "coinbase" | "kraken";

export type ReferenceStatus = "live" | "stale" | "unavailable";

export interface ReferencePrice {
  asset: ReferenceAsset;
  symbol: string;
  price: number;
  change24h: number;
  bid: number;
  ask: number;
}

export interface ReferenceCandle {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closeTime: number;
}

export interface ReferenceOrderBook {
  lastUpdateId: number;
  bids: Array<[number, number]>;
  asks: Array<[number, number]>;
}

export interface ReferenceProvider {
  readonly name: ReferenceProviderName;
  fetchPrices(assets: ReferenceAsset[]): Promise<ReferencePrice[]>;
  fetchKlines(
    asset: ReferenceAsset,
    interval: string,
    limit: number,
  ): Promise<ReferenceCandle[]>;
  fetchKlinesWindow(
    asset: ReferenceAsset,
    interval: string,
    startTime: number,
    endTime: number,
    limit: number,
  ): Promise<ReferenceCandle[]>;
  fetchHistoricalKlines(
    asset: ReferenceAsset,
    interval: string,
    startTime: number,
    endTime: number,
  ): Promise<ReferenceCandle[]>;
  fetchOrderBook(
    asset: ReferenceAsset,
    limit: number,
  ): Promise<ReferenceOrderBook>;
}

export interface ReferenceMetadata {
  source: ReferenceProviderName;
  sourceTimestamp: string | null;
  receivedAt: string;
  ageMs: number;
  status: ReferenceStatus;
  /** Non-null only for stale results; explains why the data may be outdated. */
  warning: string | null;
}

const BINANCE_BASE_URL = "https://data-api.binance.vision/api/v3";
const REQUEST_TIMEOUT_MS = 8_000;

function toFiniteNumber(value: unknown, field: string): number {
  const number = Number(value);

  if (!Number.isFinite(number)) {
    throw new Error(`Binance returned an invalid ${field}.`);
  }

  return number;
}

function toPositiveNumber(value: unknown, field: string): number {
  const number = toFiniteNumber(value, field);

  if (number <= 0) {
    throw new Error(`Binance returned a non-positive ${field}.`);
  }

  return number;
}

async function fetchBinance<T>(path: string): Promise<T> {
  const response = await fetch(`${BINANCE_BASE_URL}${path}`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`Binance returned HTTP ${response.status}.`);
  }

  return response.json() as Promise<T>;
}

function validateBinanceKlines(raw: unknown): ReferenceCandle[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("Binance returned an invalid candle response.");
  }

  return raw.map((row, index) => {
    if (!Array.isArray(row) || row.length < 7) {
      throw new Error(`Binance returned an invalid candle at index ${index}.`);
    }

    const openTime = toFiniteNumber(row[0], "candle open time");
    const open = toPositiveNumber(row[1], "candle open");
    const high = toPositiveNumber(row[2], "candle high");
    const low = toPositiveNumber(row[3], "candle low");
    const close = toPositiveNumber(row[4], "candle close");
    const volume = toFiniteNumber(row[5], "candle volume");
    const closeTime = toFiniteNumber(row[6], "candle close time");

    if (
      volume < 0 ||
      closeTime <= openTime ||
      high < low ||
      high < Math.max(open, close) ||
      low > Math.min(open, close)
    ) {
      throw new Error(
        `Binance returned inconsistent candle data at index ${index}.`,
      );
    }

    return {
      openTime,
      open,
      high,
      low,
      close,
      volume,
      closeTime,
    };
  });
}

function validateBinanceOrderBook(raw: unknown): ReferenceOrderBook {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Binance returned an invalid order book.");
  }

  const book = raw as Record<string, unknown>;

  const lastUpdateId = toFiniteNumber(
    book.lastUpdateId,
    "order book update ID",
  );

  if (!Number.isSafeInteger(lastUpdateId) || lastUpdateId < 0) {
    throw new Error("Binance returned an invalid order book update ID.");
  }

  function parseLevels(
    value: unknown,
    side: string,
  ): Array<[number, number]> {
    if (!Array.isArray(value) || value.length === 0) {
      throw new Error(`Binance returned an invalid ${side} side.`);
    }

    return value.map((level, index) => {
      if (!Array.isArray(level) || level.length < 2) {
        throw new Error(`Binance returned an invalid ${side} level.`);
      }

      const price = toPositiveNumber(level[0], `${side} price`);
      const quantity = toPositiveNumber(level[1], `${side} quantity`);

      if (index > 0) {
        const previous = value[index - 1] as unknown[];
        const previousPrice = Number(previous[0]);

        if (
          (side === "bid" && price > previousPrice) ||
          (side === "ask" && price < previousPrice)
        ) {
          throw new Error(
            `Binance returned incorrectly ordered ${side} levels.`,
          );
        }
      }

      return [price, quantity];
    });
  }

  const bids = parseLevels(book.bids, "bid");
  const asks = parseLevels(book.asks, "ask");

  if (bids[0][0] >= asks[0][0]) {
    throw new Error("Binance returned a crossed or inconsistent order book.");
  }

  return {
    lastUpdateId,
    bids,
    asks,
  };
}

export const binanceReferenceProvider: ReferenceProvider = {
  name: "binance",

  async fetchPrices(assets) {
    return Promise.all(
      assets.map(async (asset) => {
        const symbol = `${asset}USDT`;

        const [ticker, book] = await Promise.all([
          fetchBinance<{
            lastPrice: string;
            priceChangePercent: string;
          }>(`/ticker/24hr?symbol=${symbol}`),

          fetchBinance<{
            bidPrice: string;
            askPrice: string;
          }>(`/ticker/bookTicker?symbol=${symbol}`),
        ]);

        const price = toPositiveNumber(ticker.lastPrice, "last price");

        const change24h = toFiniteNumber(
          ticker.priceChangePercent,
          "24-hour change",
        );

        const bid = toPositiveNumber(book.bidPrice, "bid price");
        const ask = toPositiveNumber(book.askPrice, "ask price");

        if (bid > ask) {
          throw new Error(
            `Binance returned an inconsistent ${symbol} order quote.`,
          );
        }

        return {
          asset,
          symbol,
          price,
          change24h,
          bid,
          ask,
        };
      }),
    );
  },

  async fetchKlines(asset, interval, limit) {
    const raw = await fetchBinance<unknown>(
      `/klines?symbol=${asset}USDT&interval=${encodeURIComponent(interval)}&limit=${limit}`,
    );

    return validateBinanceKlines(raw);
  },

  // Paginated historical spot candles. Windows are fetched sequentially, so the
  // upstream load stays bounded and each batch respects the per-request cap.
  async fetchHistoricalKlines(asset, interval, startTime, endTime) {
    const plan = planHistoricalFetch({ interval, startTime, endTime });
    const batches: ReferenceCandle[][] = [];
    for (const window of plan.windows) {
      batches.push(
        await binanceReferenceProvider.fetchKlinesWindow(
          asset,
          interval,
          window.startTime,
          window.endTime,
          BINANCE_KLINES_MAX_PER_REQUEST,
        ),
      );
    }
    return mergeHistoricalCandles(batches, startTime, endTime);
  },
  async fetchKlinesWindow(asset, interval, startTime, endTime, limit) {
    const raw = await fetchBinance<unknown>(
      `/klines?symbol=${asset}USDT&interval=${encodeURIComponent(interval)}&startTime=${startTime}&endTime=${endTime}&limit=${limit}`,
    );

    // Binance returns an empty array when the window has no data; that is valid,
    // not an error, for history before the listing date.
    if (Array.isArray(raw) && raw.length === 0) return [];
    return validateBinanceKlines(raw);
  },

  async fetchOrderBook(asset, limit) {
    const raw = await fetchBinance<unknown>(
      `/depth?symbol=${asset}USDT&limit=${limit}`,
    );

    return validateBinanceOrderBook(raw);
  },
};

export interface ReferenceResult<T> {
  data: T;
  metadata: ReferenceMetadata;
}

type ReferenceCacheEntry = {
  value: unknown;
  source: ReferenceProviderName;
  receivedAt: number;
  expiresAt: number;
  staleUntil: number;
};

const referenceCache = new Map<string, ReferenceCacheEntry>();

const referenceRequestsInFlight = new Map<
  string,
  Promise<ReferenceCacheEntry>
>();

/**
 * Maximum number of cached responses. Keys are bounded by the route validators
 * (3 assets, 15 intervals, up to 500 candles), so this cap only guards against
 * unbounded growth. Entries with an in-flight request are never evicted.
 */
export const REFERENCE_CACHE_MAX_ENTRIES = 500;

let clock: () => number = () => Date.now();

/** Test-only: replace the wall clock. Pass `null` to restore the real clock. */
export function __setReferenceClockForTests(now: (() => number) | null): void {
  clock = now ?? (() => Date.now());
}

/** Test-only: clear cached responses and in-flight request bookkeeping. */
export function __resetReferenceCacheForTests(): void {
  referenceCache.clear();
  referenceRequestsInFlight.clear();
}

/**
 * Removes entries past their stale window, then evicts least-recently-stored
 * entries (Map insertion order) while over the cap. Never evicts a key that
 * currently has an in-flight request.
 */
function pruneReferenceCache(now: number): void {
  for (const [key, entry] of referenceCache) {
    if (entry.staleUntil <= now && !referenceRequestsInFlight.has(key)) {
      referenceCache.delete(key);
    }
  }

  if (referenceCache.size <= REFERENCE_CACHE_MAX_ENTRIES) return;

  for (const key of referenceCache.keys()) {
    if (referenceCache.size <= REFERENCE_CACHE_MAX_ENTRIES) break;
    if (!referenceRequestsInFlight.has(key)) referenceCache.delete(key);
  }
}

function createReferenceResult<T>(
  cached: ReferenceCacheEntry,
  status: ReferenceStatus,
): ReferenceResult<T> {
  const now = clock();

  return {
    data: structuredClone(cached.value) as T,
    metadata: {
      source: cached.source,
      sourceTimestamp: null,
      receivedAt: new Date(cached.receivedAt).toISOString(),
      ageMs: Math.max(0, now - cached.receivedAt),
      status,
      warning:
        status === "stale"
          ? `Serving last successful ${cached.source} data; the latest upstream request failed. Data is ${Math.max(0, now - cached.receivedAt)} ms old.`
          : null,
    },
  };
}

async function withReferenceCache<T>(
  source: ReferenceProviderName,
  key: string,
  ttlMs: number,
  staleWindowMs: number,
  loader: () => Promise<T>,
): Promise<ReferenceResult<T>> {
  const now = clock();
  pruneReferenceCache(now);
  const cached = referenceCache.get(key);

  if (cached && cached.expiresAt > now) {
    return createReferenceResult<T>(cached, "live");
  }

  const existingRequest = referenceRequestsInFlight.get(key);

  if (existingRequest) {
    try {
      const result = await existingRequest;

      return createReferenceResult<T>(result, "live");
    } catch (error) {
      if (cached && cached.staleUntil > clock()) {
        return createReferenceResult<T>(cached, "stale");
      }

      throw error;
    }
  }

  const request = (async (): Promise<ReferenceCacheEntry> => {
    const value = await loader();
    const receivedAt = clock();

    const entry: ReferenceCacheEntry = {
      value: structuredClone(value),
      source,
      receivedAt,
      expiresAt: receivedAt + ttlMs,
      staleUntil: receivedAt + ttlMs + staleWindowMs,
    };

    referenceCache.set(key, entry);

    return entry;
  })();

  referenceRequestsInFlight.set(key, request);

  try {
    const result = await request;

    return createReferenceResult<T>(result, "live");
  } catch (error) {
    if (cached && cached.staleUntil > clock()) {
      return createReferenceResult<T>(cached, "stale");
    }

    throw error;
  } finally {
    if (referenceRequestsInFlight.get(key) === request) {
      referenceRequestsInFlight.delete(key);
    }
  }
}

interface CachedReferenceProvider {
  readonly name: "binance";

  fetchPrices(
    assets: ReferenceAsset[],
  ): Promise<ReferenceResult<ReferencePrice[]>>;

  fetchKlines(
    asset: ReferenceAsset,
    interval: string,
    limit: number,
  ): Promise<ReferenceResult<ReferenceCandle[]>>;

  fetchKlinesWindow(
    asset: ReferenceAsset,
    interval: string,
    startTime: number,
    endTime: number,
    limit: number,
  ): Promise<ReferenceResult<ReferenceCandle[]>>;

  fetchHistoricalKlines(
    asset: ReferenceAsset,
    interval: string,
    startTime: number,
    endTime: number,
  ): Promise<ReferenceResult<ReferenceCandle[]>>;

  fetchOrderBook(
    asset: ReferenceAsset,
    limit: number,
  ): Promise<ReferenceResult<ReferenceOrderBook>>;
}

const cachedBinanceReferenceProvider: CachedReferenceProvider = {
  name: "binance",

  fetchPrices(assets: ReferenceAsset[]) {
    return withReferenceCache<ReferencePrice[]>(
      "binance",
      `prices:${JSON.stringify(assets)}`,
      5_000,
      30_000,
      () => binanceReferenceProvider.fetchPrices(assets),
    );
  },

  fetchKlines(asset: ReferenceAsset, interval: string, limit: number) {
    return withReferenceCache<ReferenceCandle[]>(
      "binance",
      `klines:${asset}:${interval}:${limit}`,
      60_000,
      300_000,
      () => binanceReferenceProvider.fetchKlines(asset, interval, limit),
    );
  },

  // Window bounds are part of the key: two different ranges never share an entry.
  fetchKlinesWindow(asset: ReferenceAsset, interval: string, startTime: number, endTime: number, limit: number) {
    return withReferenceCache<ReferenceCandle[]>(
      "binance",
      `klines-window:${asset}:${interval}:${startTime}:${endTime}:${limit}`,
      300_000,
      600_000,
      () => binanceReferenceProvider.fetchKlinesWindow(asset, interval, startTime, endTime, limit),
    );
  },

  // Whole-range history is cached under its full window, so a changed range
  // never reuses another range's entry.
  fetchHistoricalKlines(asset: ReferenceAsset, interval: string, startTime: number, endTime: number) {
    return withReferenceCache<ReferenceCandle[]>(
      "binance",
      `klines-history:${asset}:${interval}:${startTime}:${endTime}`,
      300_000,
      600_000,
      () => binanceReferenceProvider.fetchHistoricalKlines(asset, interval, startTime, endTime),
    );
  },

  fetchOrderBook(asset: ReferenceAsset, limit: number) {
    return withReferenceCache<ReferenceOrderBook>(
      "binance",
      `orderbook:${asset}:${limit}`,
      3_000,
      10_000,
      () => binanceReferenceProvider.fetchOrderBook(asset, limit),
    );
  },
};

/** Raised for invalid local configuration. Never raised for upstream outages. */
export class ReferenceConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReferenceConfigError";
  }
}

const SUPPORTED_REFERENCE_PROVIDERS: readonly string[] = ["binance"];

function configuredReferenceProviderName(): string {
  return (process.env.ARRAKIS_REFERENCE_PROVIDER || "binance").trim().toLowerCase();
}

/**
 * Validates local configuration only. Performs no network request, so an
 * upstream outage cannot prevent startup. Call once before the server listens.
 */
export function assertReferenceProviderConfig(): void {
  const configured = configuredReferenceProviderName();

  if (!SUPPORTED_REFERENCE_PROVIDERS.includes(configured)) {
    throw new ReferenceConfigError(
      `ARRAKIS_REFERENCE_PROVIDER must be one of: ${SUPPORTED_REFERENCE_PROVIDERS.join(", ")}.`,
    );
  }
}

export function getReferenceProvider(): CachedReferenceProvider {
  const configuredProvider = configuredReferenceProviderName();

  if (!SUPPORTED_REFERENCE_PROVIDERS.includes(configuredProvider)) {
    throw new ReferenceConfigError(
      `ARRAKIS_REFERENCE_PROVIDER must be one of: ${SUPPORTED_REFERENCE_PROVIDERS.join(", ")}.`,
    );
  }

  return cachedBinanceReferenceProvider;
}
