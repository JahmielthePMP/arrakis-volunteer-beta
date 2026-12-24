const JUPITER_PERPS_API = "https://perps-api.jup.ag/v1";
const REQUEST_TIMEOUT_MS = 8_000;

export const JUPITER_PERPS_MARKETS = [
  { asset: "SOL", mint: "So11111111111111111111111111111111111111112" },
  { asset: "ETH", mint: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs" },
  { asset: "BTC", mint: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh" },
] as const;

async function jupiterGet<T>(path: string): Promise<T> {
  const response = await fetch(`${JUPITER_PERPS_API}${path}`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Jupiter Perps API returned HTTP ${response.status}.`);
  }
  return response.json() as Promise<T>;
}

function finiteOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

// Jupiter position/account USD fields are raw integers with six decimals;
// market-stats prices are already human-readable decimal strings.
function rawUsdOrNull(value: unknown): number | null {
  const parsed = finiteOrNull(value);
  return parsed === null ? null : parsed / 1_000_000;
}

export async function getJupiterPerpsMarketStats() {
  const results = await Promise.allSettled(
    JUPITER_PERPS_MARKETS.map(async (market) => {
      const query = new URLSearchParams({ mint: market.mint });
      const payload = await jupiterGet<Record<string, unknown>>(`/market-stats?${query}`);
      return {
        venue: "jupiter-perps",
        network: "mainnet",
        chain: "solana",
        instrumentKind: "perpetual",
        asset: market.asset,
        mint: market.mint,
        price: finiteOrNull(payload.price),
        priceChange24h: finiteOrNull(payload.priceChange24H),
        high24h: finiteOrNull(payload.priceHigh24H),
        low24h: finiteOrNull(payload.priceLow24H),
        volume24h: finiteOrNull(payload.volume),
        updatedAt: new Date().toISOString(),
        executionEnabled: false,
      };
    }),
  );

  const markets = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
  const errors = results.flatMap((result, index) => result.status === "rejected"
    ? [`${JUPITER_PERPS_MARKETS[index].asset}: ${result.reason instanceof Error ? result.reason.message : "upstream unavailable"}`]
    : []);

  if (!markets.length) throw new Error(errors.join("; ") || "Jupiter Perps market data unavailable.");
  return { markets, errors, executionEnabled: false };
}

export async function getJupiterPerpsPositions(walletAddress: string) {
  const query = new URLSearchParams({ walletAddress, includeClosedPositions: "false" });
  const payload = await jupiterGet<Record<string, unknown>>(`/positions?${query}`);
  const rows = Array.isArray(payload.dataList) ? payload.dataList : [];
  const positions = rows.filter((row): row is Record<string, unknown> => (
    typeof row === "object" && row !== null && !Array.isArray(row)
  )).map((row) => ({
    venue: "jupiter-perps",
    network: "mainnet",
    chain: "solana",
    asset: typeof row.asset === "string" ? row.asset : "UNKNOWN",
    side: typeof row.side === "string" ? row.side : "unknown",
    positionPubkey: typeof row.positionPubkey === "string" ? row.positionPubkey : null,
    sizeUsd: rawUsdOrNull(row.sizeUsd),
    collateralUsd: rawUsdOrNull(row.collateralUsd),
    entryPriceUsd: rawUsdOrNull(row.entryPriceUsd),
    markPriceUsd: rawUsdOrNull(row.markPriceUsd),
    liquidationPriceUsd: rawUsdOrNull(row.liquidationPriceUsd),
    pnlAfterFeesUsd: rawUsdOrNull(row.pnlAfterFeesUsd),
    leverage: finiteOrNull(row.leverage),
    createdTime: finiteOrNull(row.createdTime),
    updatedTime: finiteOrNull(row.updatedTime),
  }));

  return { walletAddress, positions, count: positions.length, source: "Jupiter Perps API", executionEnabled: false };
}
