const PACIFICA_API = "https://api.pacifica.fi/api/v1";
const PACIFICA_ASSETS = new Set(["BTC", "ETH", "SOL"]);
const PACIFICA_INTERVALS = new Set(["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "8h", "12h", "1d"]);
const REQUEST_TIMEOUT_MS = 12_000;

function objectValue(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function finiteOrNull(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

async function pacificaGet<T>(path: string): Promise<T> {
  const response = await fetch(`${PACIFICA_API}${path}`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const payload = objectValue(await response.json().catch(() => ({})));
  if (!response.ok || payload.success === false || (typeof payload.error === "string" && payload.error.length > 0)) {
    const detail = typeof payload.error === "string" ? payload.error : `HTTP ${response.status}`;
    throw new Error(`Pacifica API request failed: ${detail}`);
  }
  return payload.data as T;
}

export async function getPacificaMarkets() {
  const [marketInfo, prices] = await Promise.all([
    pacificaGet<unknown[]>("/info"),
    pacificaGet<unknown[]>("/info/prices"),
  ]);
  const priceBySymbol = new Map<string, Record<string, unknown>>();
  for (const item of Array.isArray(prices) ? prices : []) {
    const row = objectValue(item);
    if (typeof row.symbol === "string") priceBySymbol.set(row.symbol.toUpperCase(), row);
  }
  const markets = (Array.isArray(marketInfo) ? marketInfo : []).flatMap((item) => {
    const row = objectValue(item);
    const symbol = typeof row.symbol === "string" ? row.symbol.toUpperCase() : "";
    if (!PACIFICA_ASSETS.has(symbol)) return [];
    const price = priceBySymbol.get(symbol) ?? {};
    const markPrice = finiteOrNull(price.mark);
    const oraclePrice = finiteOrNull(price.oracle);
    const yesterdayPrice = finiteOrNull(price.yesterday_price);
    return [{
      venue: "pacifica",
      network: "mainnet",
      chain: "solana",
      instrumentKind: "perpetual",
      symbol,
      asset: symbol,
      status: "active",
      markPrice,
      midPrice: finiteOrNull(price.mid),
      oraclePrice,
      fundingRate: finiteOrNull(price.funding ?? row.funding_rate),
      nextFundingRate: finiteOrNull(price.next_funding ?? row.next_funding_rate),
      openInterestUsd: finiteOrNull(price.open_interest),
      openInterest: finiteOrNull(price.open_interest),
      volume24hUsd: finiteOrNull(price.volume_24h),
      volume24h: finiteOrNull(price.volume_24h),
      change24hPercent: oraclePrice !== null && yesterdayPrice !== null && yesterdayPrice > 0
        ? ((oraclePrice - yesterdayPrice) / yesterdayPrice) * 100 : null,
      tickSize: finiteOrNull(row.tick_size),
      lotSize: finiteOrNull(row.lot_size),
      minOrderSizeUsd: finiteOrNull(row.min_order_size),
      maxOrderSizeUsd: finiteOrNull(row.max_order_size),
      maxLeverage: finiteOrNull(row.max_leverage),
      isolatedOnly: row.isolated_only === true,
      makerFee: null,
      takerFee: null,
      priceBasis: "mark",
      sourceTimestamp: finiteOrNull(price.timestamp),
    }];
  });
  return {
    venue: "pacifica",
    network: "mainnet",
    chain: "solana",
    markets,
    updatedAt: new Date().toISOString(),
    source: "Pacifica REST API",
  };
}

export async function getPacificaOrderBook(symbol: string, aggLevel = 10) {
  if (!PACIFICA_ASSETS.has(symbol)) throw new Error("Unsupported Pacifica perpetual market.");
  const query = new URLSearchParams({ symbol, agg_level: String([1, 10, 100, 1000, 10000].includes(aggLevel) ? aggLevel : 10) });
  const payload = objectValue(await pacificaGet<unknown>(`/book?${query}`));
  const levels = Array.isArray(payload.l) ? payload.l : [];
  const parseSide = (value: unknown) => Array.isArray(value) ? value.flatMap((item) => {
    const row = objectValue(item);
    const price = finiteOrNull(row.p);
    const size = finiteOrNull(row.a);
    if (price === null || size === null || price <= 0 || size < 0) return [];
    return [{ price, size, orderCount: finiteOrNull(row.n) ?? 0 }];
  }) : [];
  const bids = parseSide(levels[0]).sort((a, b) => b.price - a.price);
  const asks = parseSide(levels[1]).sort((a, b) => a.price - b.price);
  const bestBid = bids[0]?.price ?? null;
  const bestAsk = asks[0]?.price ?? null;
  const spreadBps = bestBid !== null && bestAsk !== null && bestAsk > bestBid
    ? ((bestAsk - bestBid) / ((bestAsk + bestBid) / 2)) * 10_000 : null;
  return {
    venue: "pacifica",
    network: "mainnet",
    symbol,
    bids,
    asks,
    bestBid,
    bestAsk,
    spreadBps,
    timestamp: finiteOrNull(payload.t),
    lastOrderId: finiteOrNull(payload.li),
    source: "Pacifica REST order book",
  };
}

export async function getPacificaRecentTrades(symbol: string) {
  if (!PACIFICA_ASSETS.has(symbol)) throw new Error("Unsupported Pacifica perpetual market.");
  const query = new URLSearchParams({ symbol });
  const payload = await pacificaGet<unknown[]>(`/trades?${query}`);
  const trades = (Array.isArray(payload) ? payload : []).map(objectValue).flatMap((row) => {
    const price = finiteOrNull(row.price);
    const amount = finiteOrNull(row.amount);
    const timestamp = finiteOrNull(row.created_at);
    if (price === null || amount === null || timestamp === null) return [];
    return [{
      eventType: typeof row.event_type === "string" ? row.event_type : null,
      price,
      amount,
      side: typeof row.side === "string" ? row.side : "unknown",
      cause: typeof row.cause === "string" ? row.cause : "normal",
      createdAt: timestamp,
    }];
  });
  return { venue: "pacifica", network: "mainnet", symbol, trades, count: trades.length };
}

export async function getPacificaCandles(
  symbol: string,
  interval: string,
  startTime: number,
  endTime: number,
  priceBasis: "mark" | "trade" = "mark",
) {
  if (!PACIFICA_ASSETS.has(symbol) || !PACIFICA_INTERVALS.has(interval)) {
    throw new Error("Unsupported Pacifica market or candle interval.");
  }
  if (!Number.isSafeInteger(startTime) || !Number.isSafeInteger(endTime) || startTime <= 0 || endTime <= startTime) {
    throw new Error("Invalid Pacifica candle time range.");
  }
  const query = new URLSearchParams({ symbol, interval, start_time: String(startTime), end_time: String(endTime) });
  const path = priceBasis === "mark" ? "/kline/mark" : "/kline";
  const payload = await pacificaGet<unknown[]>(`${path}?${query}`);
  const candles = (Array.isArray(payload) ? payload : []).map(objectValue).flatMap((row) => {
    const time = finiteOrNull(row.t);
    const open = finiteOrNull(row.o);
    const high = finiteOrNull(row.h);
    const low = finiteOrNull(row.l);
    const close = finiteOrNull(row.c);
    if (time === null || open === null || high === null || low === null || close === null) return [];
    return [{ time: Math.floor(time / 1000), open, high, low, close, volume: finiteOrNull(row.v) ?? 0, trades: finiteOrNull(row.n) ?? 0 }];
  }).sort((a, b) => a.time - b.time);
  if (!candles.length) throw new Error("Pacifica returned no candles for the selected range.");
  return { venue: "pacifica", network: "mainnet", symbol, interval, priceBasis, candles, count: candles.length };
}

async function pacificaAccountArray(path: string, account: string, limit?: number) {
  const query = new URLSearchParams({ account });
  if (limit !== undefined) query.set("limit", String(Math.min(Math.max(Math.trunc(limit), 1), 100)));
  const result = await pacificaGet<unknown>(`${path}?${query}`);
  const payload = objectValue(result);
  return Array.isArray(result) ? result : Array.isArray(payload.data) ? payload.data : [];
}

export async function getPacificaAccountData(account: string) {
  const query = new URLSearchParams({ account });
  const results = await Promise.allSettled([
    pacificaGet<unknown>(`/account?${query}`),
    pacificaGet<unknown>(`/account/settings?${query}`),
    pacificaAccountArray("/positions", account),
    pacificaAccountArray("/orders", account),
    pacificaAccountArray("/trades/history", account, 50),
    pacificaAccountArray("/funding/history", account, 50),
    pacificaAccountArray("/account/balance/history", account, 50),
  ]);
  const value = (index: number) => results[index].status === "fulfilled" ? results[index].value : null;
  const errors = results.flatMap((result, index) => result.status === "rejected" ? [{ section: ["account", "settings", "positions", "openOrders", "trades", "fundingHistory", "balanceHistory"][index], message: result.reason instanceof Error ? result.reason.message : "Unavailable" }] : []);
  return {
    venue: "pacifica",
    network: "mainnet",
    account,
    accountInfo: value(0),
    settings: value(1),
    positions: value(2) ?? [],
    openOrders: value(3) ?? [],
    trades: value(4) ?? [],
    fundingHistory: value(5) ?? [],
    balanceHistory: value(6) ?? [],
    partial: errors.length > 0,
    errors,
    updatedAt: new Date().toISOString(),
  };
}
