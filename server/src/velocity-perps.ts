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
