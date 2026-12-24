const VELOCITY_DATA_API = "https://data.velocity.exchange";
const REQUEST_TIMEOUT_MS = 8_000;
const SUPPORTED_ASSETS = new Set(["BTC", "ETH", "SOL"]);

async function velocityGet<T>(path: string): Promise<T> {
  const response = await fetch(`${VELOCITY_DATA_API}${path}`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Velocity Data API returned HTTP ${response.status}.`);
  return response.json() as Promise<T>;
}

function finiteOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export async function getVelocityPerpsMarkets() {
  const payload = await velocityGet<unknown>("/stats/markets");
  if (!Array.isArray(payload)) throw new Error("Velocity returned an unexpected market statistics response.");
  const markets = payload.flatMap((value) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
    const row = value as Record<string, unknown>;
    const symbol = String(row.symbol ?? "");
    const asset = symbol.toUpperCase().split("-")[0];
    const status = String(row.status ?? "unknown").toLowerCase();
    if (row.marketType !== "perp" || !SUPPORTED_ASSETS.has(asset) || status !== "active") return [];
    return [{
      venue: "velocity",
      network: "mainnet",
      chain: "solana",
      instrumentKind: "perpetual",
      symbol,
      asset,
      baseAsset: asset,
      quoteAsset: "USD",
      // Velocity's stats endpoint documents oraclePrice, not a confirmed mark.
      // Keep markPrice null; never relabel oracle as mark.
      markPrice: null,
      oraclePrice: finiteOrNull(row.oraclePrice),
      fundingRate: finiteOrNull(row.fundingRate),
      fundingRate24hAvg: finiteOrNull(row.fundingRate24hAvg),
      openInterest: finiteOrNull(row.openInterest),
      volume24h: finiteOrNull(row.volume24h),
      marketIndex: finiteOrNull(row.marketIndex),
      status,
      updatedAt: new Date().toISOString(),
      executionEnabled: false,
    }];
  });
  if (!markets.length) throw new Error("Velocity returned no active BTC, ETH or SOL perpetual markets.");
  return { markets, count: markets.length, source: "Velocity Data API", executionEnabled: false };
}


const VELOCITY_CANDLE_RESOLUTIONS = new Set(["1", "5", "15", "60", "240", "D", "W", "M"]);
const VELOCITY_CANDLE_MIN_TS = 1_668_470_400;

export async function getVelocityPerpsCandles(
  asset: string,
  resolution: string,
  startTs: number,
  endTs: number,
  limit = 1_000,
) {
  if (!SUPPORTED_ASSETS.has(asset) || !VELOCITY_CANDLE_RESOLUTIONS.has(resolution)) {
    throw new Error("Unsupported Velocity perpetual market or candle resolution.");
  }
  if (!Number.isSafeInteger(startTs) || !Number.isSafeInteger(endTs) || startTs < VELOCITY_CANDLE_MIN_TS || endTs <= startTs) {
    throw new Error("Velocity candle range must begin on or after 2022-11-15 and end after it starts.");
  }
  const query = new URLSearchParams({
    startTs: String(startTs),
    endTs: String(endTs),
    limit: String(Math.min(Math.max(Math.trunc(limit), 1), 1_000)),
  });
  const payload = await velocityGet<Record<string, unknown>>(
    `/market/${encodeURIComponent(asset + "-PERP")}/candles/${encodeURIComponent(resolution)}?${query}`,
  );
  const records = Array.isArray(payload.records) ? payload.records : [];
  const candles = records.flatMap((value) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
    const row = value as Record<string, unknown>;
    const time = finiteOrNull(row.ts);
    const open = finiteOrNull(row.oracleOpen);
    const high = finiteOrNull(row.oracleHigh);
    const low = finiteOrNull(row.oracleLow);
    const close = finiteOrNull(row.oracleClose);
    if (time === null || open === null || high === null || low === null || close === null) return [];
    return [{
      time,
      open: open / 1_000_000,
      high: high / 1_000_000,
      low: low / 1_000_000,
      close: close / 1_000_000,
      fillOpen: finiteOrNull(row.fillOpen) === null ? null : (finiteOrNull(row.fillOpen) as number) / 1_000_000,
      fillHigh: finiteOrNull(row.fillHigh) === null ? null : (finiteOrNull(row.fillHigh) as number) / 1_000_000,
      fillLow: finiteOrNull(row.fillLow) === null ? null : (finiteOrNull(row.fillLow) as number) / 1_000_000,
      fillClose: finiteOrNull(row.fillClose) === null ? null : (finiteOrNull(row.fillClose) as number) / 1_000_000,
      quoteVolume: finiteOrNull(row.quoteVolume) === null ? null : (finiteOrNull(row.quoteVolume) as number) / 1_000_000,
      baseVolume: finiteOrNull(row.baseVolume) === null ? null : (finiteOrNull(row.baseVolume) as number) / 1_000_000_000,
    }];
  }).sort((a, b) => a.time - b.time);
  if (!candles.length) throw new Error("Velocity returned no oracle candles for this range.");
  return {
    venue: "velocity",
    network: "mainnet",
    chain: "solana",
    instrumentKind: "perpetual",
    symbol: `${asset}-PERP`,
    resolution,
    priceBasis: "oracle",
    candles,
    count: candles.length,
    startTs: candles[0].time,
    endTs: candles[candles.length - 1].time,
    executionEnabled: false,
  };
}


export async function getVelocityPerpsTrades(asset: string, limit = 20) {
  if (!SUPPORTED_ASSETS.has(asset)) throw new Error("Unsupported Velocity perpetual market.");
  const query = new URLSearchParams({ limit: String(Math.min(Math.max(Math.trunc(limit), 1), 50)) });
  const payload = await velocityGet<Record<string, unknown>>(
    `/market/${encodeURIComponent(asset + "-PERP")}/trades?${query}`,
  );
  const records = Array.isArray(payload.records) ? payload.records : [];
  const trades = records.flatMap((value) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
    const row = value as Record<string, unknown>;
    const baseRaw = finiteOrNull(row.baseAssetAmountFilled);
    const quoteRaw = finiteOrNull(row.quoteAssetAmountFilled);
    const timestamp = finiteOrNull(row.ts);
    if (baseRaw === null || quoteRaw === null || baseRaw <= 0 || timestamp === null) return [];
    const baseSize = baseRaw / 1_000_000_000;
    const quoteSize = quoteRaw / 1_000_000;
    return [{
      timestamp,
      price: quoteSize / baseSize,
      size: baseSize,
      quoteVolume: quoteSize,
      side: typeof row.takerOrderDirection === "string" ? row.takerOrderDirection.toLowerCase() : "unknown",
      takerFee: finiteOrNull(row.takerFee) === null ? null : (finiteOrNull(row.takerFee) as number) / 1_000_000,
      makerFee: finiteOrNull(row.makerFee) === null ? null : (finiteOrNull(row.makerFee) as number) / 1_000_000,
      oraclePrice: finiteOrNull(row.oraclePrice) === null ? null : (finiteOrNull(row.oraclePrice) as number) / 1_000_000,
      action: typeof row.action === "string" ? row.action : null,
      actionExplanation: typeof row.actionExplanation === "string" ? row.actionExplanation : null,
      txSig: typeof row.txSig === "string" ? row.txSig : null,
      slot: finiteOrNull(row.slot),
      marketIndex: finiteOrNull(row.marketIndex),
    }];
  });
  return { venue: "velocity", network: "mainnet", symbol: `${asset}-PERP`, trades, count: trades.length, source: "Velocity Data API" };
}


export async function getVelocityPerpsOrderBook(asset: string, depth = 20) {
  if (!SUPPORTED_ASSETS.has(asset)) throw new Error("Unsupported Velocity perpetual market.");
  const query = new URLSearchParams({
    marketName: `${asset}-PERP`,
    depth: String(Math.min(Math.max(Math.trunc(depth), 1), 100)),
    includeIndicative: "true",
  });
  const response = await fetch(`https://dlob.velocity.exchange/l2?${query}`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Velocity DLOB returned HTTP ${response.status}.`);
  const payload = await response.json() as Record<string, unknown>;
  const parseSide = (rows: unknown): Array<{ price: number; size: number; sources: Record<string, number> }> => {
    if (!Array.isArray(rows)) return [];
    return rows.flatMap((value) => {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
      const row = value as Record<string, unknown>;
      const price = finiteOrNull(row.price);
      const size = finiteOrNull(row.size);
      if (price === null || size === null || price <= 0 || size < 0) return [];
      const rawSources = typeof row.sources === "object" && row.sources !== null && !Array.isArray(row.sources)
        ? row.sources as Record<string, unknown> : {};
      const sources = Object.fromEntries(Object.entries(rawSources).flatMap(([key, raw]) => {
        const amount = finiteOrNull(raw);
        return amount === null ? [] : [[key, amount / 1_000_000_000]];
      }));
      return [{ price: price / 1_000_000, size: size / 1_000_000_000, sources }];
    });
  };
  const bids = parseSide(payload.bids).sort((a, b) => b.price - a.price);
  const asks = parseSide(payload.asks).sort((a, b) => a.price - b.price);
  const bestBid = bids[0]?.price ?? null;
  const bestAsk = asks[0]?.price ?? null;
  const spreadBps = bestBid !== null && bestAsk !== null && bestAsk > bestBid
    ? ((bestAsk - bestBid) / ((bestAsk + bestBid) / 2)) * 10_000 : null;
  const markRaw = finiteOrNull(payload.markPrice);
  const oracleRaw = finiteOrNull(payload.oracle);
  return {
    venue: "velocity",
    network: "mainnet",
    symbol: `${asset}-PERP`,
    bids,
    asks,
    bestBid,
    bestAsk,
    spreadBps,
    markPrice: markRaw === null ? null : markRaw / 1_000_000,
    oraclePrice: oracleRaw === null ? null : oracleRaw / 1_000_000,
    slot: finiteOrNull(payload.slot),
    timestamp: finiteOrNull(payload.ts),
    source: "Velocity DLOB REST snapshot",
  };
}
