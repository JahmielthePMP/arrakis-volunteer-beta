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

function objectValue(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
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
      let pool: Record<string, unknown> = {};
      try {
        pool = await jupiterGet<Record<string, unknown>>(`/pool-info?${query}`);
      } catch {
        // Keep the market row; pool liquidity and fee fields remain unavailable.
      }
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
        openFeePercent: finiteOrNull(pool.openFeePercent),
        longBorrowRatePercent: finiteOrNull(pool.longBorrowRatePercent),
        shortBorrowRatePercent: finiteOrNull(pool.shortBorrowRatePercent),
        longUtilizationPercent: finiteOrNull(pool.longUtilizationPercent),
        shortUtilizationPercent: finiteOrNull(pool.shortUtilizationPercent),
        longAvailableLiquidity: finiteOrNull(pool.longAvailableLiquidity),
        shortAvailableLiquidity: finiteOrNull(pool.shortAvailableLiquidity),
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
    tpslRequests: Array.isArray(row.tpslRequests) ? row.tpslRequests.filter((item) => typeof item === "object" && item !== null).map((item) => {
      const request = item as Record<string, unknown>;
      return {
        requestType: typeof request.requestType === "string" ? request.requestType : "unknown",
        triggerPriceUsd: rawUsdOrNull(request.triggerPriceUsd),
        sizePercentage: finiteOrNull(request.sizePercentage),
        entirePosition: request.entirePosition === true,
      };
    }) : [],
  }));

  return { walletAddress, positions, count: positions.length, source: "Jupiter Perps API", executionEnabled: false };
}


export interface JupiterOpenPositionInput {
  walletAddress: string;
  asset: "BTC" | "ETH" | "SOL";
  side: "long" | "short";
  collateralUsdc: string;
  leverage: string;
  takeProfitUsd?: string;
  stopLossUsd?: string;
}

function decimalToBaseUnits(value: string, decimals: number): string {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) throw new Error("Collateral must be a positive decimal amount.");
  const whole = match[1];
  const fraction = match[2] ?? "";
  if (fraction.length > decimals) throw new Error("Collateral precision is too large.");
  const units = BigInt(whole) * (10n ** BigInt(decimals))
    + BigInt((fraction + "0".repeat(decimals)).slice(0, decimals) || "0");
  if (units <= 0n) throw new Error("Collateral must be greater than zero.");
  return units.toString();
}

export async function buildJupiterPerpsOpenPosition(input: JupiterOpenPositionInput) {
  const inputTokenAmount = decimalToBaseUnits(input.collateralUsdc, 6);
  const response = await fetch(`${JUPITER_PERPS_API}/positions/increase`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      asset: input.asset,
      inputToken: "USDC",
      inputTokenAmount,
      leverage: input.leverage,
      maxSlippageBps: "100",
      side: input.side,
      walletAddress: input.walletAddress,
      tpsl: [
        ...(input.takeProfitUsd ? [{ receiveToken: "USDC", triggerPrice: decimalToBaseUnits(input.takeProfitUsd, 6), requestType: "tp" }] : []),
        ...(input.stopLossUsd ? [{ receiveToken: "USDC", triggerPrice: decimalToBaseUnits(input.stopLossUsd, 6), requestType: "sl" }] : []),
      ],
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const payload = objectValue(await response.json().catch(() => ({})));
  if (!response.ok) {
    const detail = typeof payload.error === "string" ? payload.error : `HTTP ${response.status}`;
    throw new Error(`Jupiter could not build the position transaction: ${detail}`);
  }
  if (typeof payload.serializedTxBase64 !== "string" || !payload.serializedTxBase64) {
    throw new Error("Jupiter did not return a serialized transaction.");
  }
  const quote = objectValue(payload.quote);
  const normalizedQuote = {
    side: typeof quote.side === "string" ? quote.side : input.side,
    leverage: finiteOrNull(quote.leverage),
    averagePriceUsd: rawUsdOrNull(quote.averagePriceUsd),
    collateralUsdDelta: rawUsdOrNull(quote.collateralUsdDelta),
    liquidationPriceUsd: rawUsdOrNull(quote.liquidationPriceUsd),
    openFeeUsd: rawUsdOrNull(quote.openFeeUsd),
    outstandingBorrowFeeUsd: rawUsdOrNull(quote.outstandingBorrowFeeUsd),
    positionCollateralUsd: rawUsdOrNull(quote.positionCollateralUsd),
    positionSizeUsd: rawUsdOrNull(quote.positionSizeUsd),
    priceImpactFeeBps: finiteOrNull(quote.priceImpactFeeBps),
    priceImpactFeeUsd: rawUsdOrNull(quote.priceImpactFeeUsd),
    sizeUsdDelta: rawUsdOrNull(quote.sizeUsdDelta),
  };
  return {
    venue: "jupiter-perps",
    network: "mainnet",
    chain: "solana",
    asset: input.asset,
    side: input.side,
    collateralToken: "USDC",
    collateralAmount: input.collateralUsdc,
    maxSlippageBps: 100,
    quote: normalizedQuote,
    serializedTxBase64: payload.serializedTxBase64,
    txMetadata: objectValue(payload.txMetadata),
    tpsl: Array.isArray(payload.tpsl) ? payload.tpsl : [],
    signingRequired: true,
    walletSubmissionSupported: true,
    executionEnabled: false,
    note: "Unsigned mainnet transaction only. The connected wallet must explicitly sign and submit it.",
  };
}


export async function buildJupiterPerpsClosePosition(walletAddress: string, positionPubkey: string) {
  const response = await fetch(`${JUPITER_PERPS_API}/positions/decrease`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      entirePosition: true,
      maxSlippageBps: "100",
      positionPubkey,
      receiveToken: "USDC",
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const payload = objectValue(await response.json().catch(() => ({})));
  if (!response.ok) {
    const detail = typeof payload.error === "string" ? payload.error : `HTTP ${response.status}`;
    throw new Error(`Jupiter could not build the close transaction: ${detail}`);
  }
  if (typeof payload.serializedTxBase64 !== "string" || !payload.serializedTxBase64) {
    throw new Error("Jupiter did not return a serialized close transaction.");
  }
  const quote = objectValue(payload.quote);
  return {
    venue: "jupiter-perps",
    network: "mainnet",
    chain: "solana",
    walletAddress,
    positionPubkey,
    action: "close_entire_position",
    receiveToken: "USDC",
    maxSlippageBps: 100,
    quote: {
      side: typeof quote.side === "string" ? quote.side : null,
      leverage: finiteOrNull(quote.leverage),
      positionSizeUsd: rawUsdOrNull(quote.positionSizeUsd),
      positionCollateralUsd: rawUsdOrNull(quote.positionCollateralUsd),
      collateralUsdDelta: rawUsdOrNull(quote.collateralUsdDelta),
      liquidationPriceUsd: rawUsdOrNull(quote.liquidationPriceUsd),
      closeFeeUsd: rawUsdOrNull(quote.closeFeeUsd),
      totalFeeUsd: rawUsdOrNull(quote.totalFeeUsd),
      priceImpactFeeBps: finiteOrNull(quote.priceImpactFeeBps),
      priceImpactFeeUsd: rawUsdOrNull(quote.priceImpactFeeUsd),
      pnlAfterFeesUsd: rawUsdOrNull(quote.pnlAfterFeesUsd),
      transferAmountUsd: rawUsdOrNull(quote.transferAmountUsd),
    },
    serializedTxBase64: payload.serializedTxBase64,
    txMetadata: objectValue(payload.txMetadata),
    signingRequired: true,
    walletSubmissionSupported: true,
    executionEnabled: false,
    note: "Unsigned mainnet close transaction only. The connected wallet must explicitly sign and submit it.",
  };
}
