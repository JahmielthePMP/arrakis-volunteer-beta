const PHOENIX_API = "https://perp-api.phoenix.trade";
const PHOENIX_MAJOR_ASSETS = new Set(["BTC", "ETH", "SOL"]);
const REQUEST_TIMEOUT_MS = 8_000;

async function phoenixGet<T>(path: string): Promise<T> {
  const response = await fetch(`${PHOENIX_API}${path}`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Phoenix Perps API returned HTTP ${response.status}.`);
  return response.json() as Promise<T>;
}

function objectValue(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function numberOrNull(...values: unknown[]): number | null {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function unwrapRows(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) return payload.map(objectValue);
  const root = objectValue(payload);
  for (const key of ["markets", "data", "items", "results"]) {
    if (Array.isArray(root[key])) return (root[key] as unknown[]).map(objectValue);
  }
  return [];
}

function marketSymbol(row: Record<string, unknown>): string {
  return String(row.symbol ?? row.marketSymbol ?? row.market_name ?? row.ticker ?? row.name ?? "").trim();
}

function marketAsset(symbol: string, row: Record<string, unknown>): string {
  const explicit = String(row.baseAsset ?? row.base_asset ?? row.underlying ?? "").trim().toUpperCase();
  if (explicit) return explicit;
  return symbol.toUpperCase().split(/[-/_]/)[0].replace(/PERP$/, "");
}

export async function getPhoenixPerpsMarkets() {
  const payload = await phoenixGet<unknown>("/v1/view/exchange/markets");
  const listed = unwrapRows(payload).filter((row) => {
    const symbol = marketSymbol(row);
    const asset = marketAsset(symbol, row);
    const status = String(row.marketStatus ?? row.status ?? "active").toLowerCase();
    return symbol && PHOENIX_MAJOR_ASSETS.has(asset) && !["inactive", "delisted", "halted", "disabled"].includes(status);
  });

  const results = await Promise.allSettled(listed.map(async (row) => {
    const symbol = marketSymbol(row);
    const asset = marketAsset(symbol, row);
    let markPayload: unknown = null;
    try {
      markPayload = await phoenixGet<unknown>(`/v1/market/${encodeURIComponent(symbol)}/mark-price`);
    } catch {
      // Preserve the market row with a null mark rather than substituting spot/oracle.
    }
    const mark = objectValue(markPayload);
    const markData = objectValue(mark.data);
    const markPriceObject = objectValue(mark.markPrice);
    return {
      venue: "phoenix",
      network: "mainnet",
      chain: "solana",
      instrumentKind: "perpetual",
      symbol,
      asset,
      baseAsset: asset,
      quoteAsset: String(row.quoteAsset ?? row.quote_asset ?? "USD"),
      markPrice: numberOrNull(markPriceObject.price, mark.markPrice, mark.mark_price, mark.price, markData.markPrice, markData.mark_price, markData.price),
      oraclePrice: numberOrNull(row.oraclePrice, row.oracle_price),
      fundingRate: numberOrNull(row.fundingRate, row.funding_rate),
      makerFeePercent: numberOrNull(row.makerFee, row.maker_fee),
      takerFeePercent: numberOrNull(row.takerFee, row.taker_fee),
      openInterest: numberOrNull(row.openInterest, row.open_interest),
      volume24h: numberOrNull(row.volume24h, row.volume_24h, row.volume),
      maxLeverage: numberOrNull(row.maxLeverage, row.max_leverage),
      status: String(row.status ?? "active"),
      updatedAt: new Date().toISOString(),
      executionEnabled: false,
    };
  }));

  const markets = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
  const errors = results.flatMap((result, index) => result.status === "rejected"
    ? [`${marketSymbol(listed[index])}: ${result.reason instanceof Error ? result.reason.message : "unavailable"}`]
    : []);
  if (!markets.length) throw new Error("Phoenix returned no supported BTC, ETH or SOL perpetual markets.");
  return { markets, errors, executionEnabled: false };
}

function normalizeBookSide(value: unknown): Array<[number, number]> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((level) => {
    if (Array.isArray(level) && level.length >= 2) {
      const price = numberOrNull(level[0]);
      const size = numberOrNull(level[1]);
      return price !== null && size !== null && price > 0 && size > 0 ? [[price, size] as [number, number]] : [];
    }
    const row = objectValue(level);
    const price = numberOrNull(row.price, row.priceUsd, row.price_usd);
    const size = numberOrNull(row.size, row.quantity, row.baseSize, row.base_size);
    return price !== null && size !== null && price > 0 && size > 0 ? [[price, size] as [number, number]] : [];
  });
}

export async function getPhoenixPerpsOrderBook(symbol: string) {
  const payload = objectValue(await phoenixGet<unknown>(`/v1/view/orderbook/${encodeURIComponent(symbol)}`));
  const data = objectValue(payload.data ?? payload.orderbook ?? payload);
  const bids = normalizeBookSide(data.bids ?? data.bidLevels ?? data.bid_levels).sort((a, b) => b[0] - a[0]).slice(0, 20);
  const asks = normalizeBookSide(data.asks ?? data.askLevels ?? data.ask_levels).sort((a, b) => a[0] - b[0]).slice(0, 20);
  if (!bids.length || !asks.length || bids[0][0] >= asks[0][0]) {
    throw new Error("Phoenix returned an incomplete or crossed order book.");
  }
  return {
    venue: "phoenix",
    network: "mainnet",
    chain: "solana",
    symbol,
    bids,
    asks,
    bestBid: bids[0][0],
    bestAsk: asks[0][0],
    spreadBps: ((asks[0][0] - bids[0][0]) / ((asks[0][0] + bids[0][0]) / 2)) * 10_000,
    updatedAt: new Date().toISOString(),
    executionEnabled: false,
  };
}


const PHOENIX_CANDLE_TIMEFRAMES = new Set(["1s", "5s", "1m", "5m", "15m", "30m", "1h", "4h", "1d"]);

export async function getPhoenixPerpsCandles(
  symbol: string,
  timeframe: string,
  from: number,
  to: number,
  limit = 10_000,
) {
  if (!PHOENIX_MAJOR_ASSETS.has(symbol) || !PHOENIX_CANDLE_TIMEFRAMES.has(timeframe)) {
    throw new Error("Unsupported Phoenix perpetual market or candle timeframe.");
  }
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to <= from) {
    throw new Error("Invalid Phoenix candle time range.");
  }
  const query = new URLSearchParams({
    timeframe,
    from: String(from),
    to: String(to),
    limit: String(Math.min(Math.max(Math.trunc(limit), 1), 10_000)),
    includePartial: "true",
    enableCache: "true",
  });
  const payload = objectValue(await phoenixGet<unknown>(
    `/v1/candles_v2/${encodeURIComponent(symbol)}?${query}`,
  ));
  const bars = Array.isArray(payload.bars) ? payload.bars.map(objectValue) : [];
  const normalized = bars.flatMap((bar) => {
    const time = numberOrNull(bar.time);
    const open = numberOrNull(bar.open);
    const high = numberOrNull(bar.high);
    const low = numberOrNull(bar.low);
    const close = numberOrNull(bar.close);
    if (time === null || open === null || high === null || low === null || close === null) return [];
    return [{
      time,
      trade: { open, high, low, close },
      mark: {
        open: numberOrNull(bar.markOpen),
        high: numberOrNull(bar.markHigh),
        low: numberOrNull(bar.markLow),
        close: numberOrNull(bar.markClose),
      },
      volume: numberOrNull(bar.volume),
      volumeQuote: numberOrNull(bar.volumeQuote),
      tradeCount: numberOrNull(bar.tradeCount),
      isFinal: typeof bar.isFinal === "boolean" ? bar.isFinal : null,
    }];
  }).sort((a, b) => a.time - b.time);
  if (!normalized.length) throw new Error("Phoenix returned no valid perpetual candles for this range.");
  const hasCompleteMarkSeries = normalized.every((bar) =>
    bar.mark.open !== null && bar.mark.high !== null && bar.mark.low !== null && bar.mark.close !== null
  );
  const candles = normalized.map((bar) => ({
    time: bar.time,
    ...(hasCompleteMarkSeries ? bar.mark : bar.trade),
    volume: bar.volume,
    volumeQuote: bar.volumeQuote,
    tradeCount: bar.tradeCount,
    isFinal: bar.isFinal,
  }));
  const page = objectValue(payload.page);
  return {
    venue: "phoenix",
    network: "mainnet",
    chain: "solana",
    instrumentKind: "perpetual",
    symbol,
    timeframe,
    priceBasis: hasCompleteMarkSeries ? "mark" : "trade",
    candles,
    count: candles.length,
    from: numberOrNull(payload.from) ?? from,
    to: numberOrNull(payload.to) ?? to,
    hasMore: page.hasMore === true,
    nextCursor: typeof page.nextCursor === "string" ? page.nextCursor : null,
    executionEnabled: false,
  };
}
