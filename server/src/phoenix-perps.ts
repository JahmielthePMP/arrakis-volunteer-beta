import { buildUnsignedLegacyTransaction, type PhoenixInstructionDto } from "./solana-transaction.js";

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
    return symbol && PHOENIX_MAJOR_ASSETS.has(asset) && !["inactive", "delisted", "halted", "disabled", "paused", "closed", "tombstoned", "uninitialized"].includes(status);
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
    const leverageTiers = Array.isArray(row.leverageTiers) ? row.leverageTiers.map(objectValue) : [];
    const tierLeverages = leverageTiers.map((tier) => numberOrNull(tier.maxLeverage)).filter((value): value is number => value !== null);
    const maxLeverageFromTiers = tierLeverages.length ? Math.max(...tierLeverages) : null;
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
      maxLeverage: numberOrNull(row.maxLeverage, row.max_leverage) ?? maxLeverageFromTiers,
      baseLotsDecimals: numberOrNull(row.baseLotsDecimals, row.base_lots_decimals),
      tickSize: numberOrNull(row.tickSize, row.tick_size),
      status: String(row.marketStatus ?? row.status ?? "active"),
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
    `/v1/candles_v2/${encodeURIComponent(`${symbol}-PERP`)}?${query}`,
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
    symbol: `${symbol}-PERP`,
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


export async function getPhoenixTraderState(authority: string, traderPdaIndex = 0) {
  if (!Number.isInteger(traderPdaIndex) || traderPdaIndex < 0 || traderPdaIndex > 255) {
    throw new Error("Invalid Phoenix trader PDA index.");
  }
  const query = new URLSearchParams({ traderPdaIndex: String(traderPdaIndex) });
  const response = await fetch(`${PHOENIX_API}/v1/trader/state/${encodeURIComponent(authority)}?${query}`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.status === 404) {
    return {
      authority, traderPdaIndex, slot: null, slotIndex: null, version: null,
      makerFeeOverrideMultiplier: null, takerFeeOverrideMultiplier: null,
      capabilities: null, subaccounts: [], hasTraderAccount: false, source: "Phoenix Trader State API",
    };
  }
  if (!response.ok) throw new Error(`Phoenix Trader State API returned HTTP ${response.status}.`);
  const payload = objectValue(await response.json().catch(() => ({})));
  const snapshot = objectValue(payload.snapshot);
  const capabilityRoot = objectValue(snapshot.capabilities);
  const capabilityAccess = objectValue(capabilityRoot.capabilities);
  const readCapability = (name: string) => {
    const item = objectValue(capabilityAccess[name]);
    return { immediate: item.immediate === true, viaColdActivation: item.viaColdActivation === true };
  };
  const capabilities = Object.keys(capabilityRoot).length ? {
    state: typeof capabilityRoot.state === "string" ? capabilityRoot.state : null,
    placeLimitOrder: readCapability("placeLimitOrder"),
    placeMarketOrder: readCapability("placeMarketOrder"),
    riskIncreasingTrade: readCapability("riskIncreasingTrade"),
    riskReducingTrade: readCapability("riskReducingTrade"),
    depositCollateral: readCapability("depositCollateral"),
    withdrawCollateral: readCapability("withdrawCollateral"),
  } : null;

  const subaccounts = Array.isArray(snapshot.subaccounts) ? snapshot.subaccounts.map((entry) => {
    const row = objectValue(entry);
    const margin = objectValue(row.margin);
    const marginPositions = objectValue(margin.positions);
    const triggerGroups = Array.isArray(row.triggers) ? row.triggers.map(objectValue) : [];
    const positions = Array.isArray(row.positions) ? row.positions.map(objectValue).map((position) => {
      const symbol = typeof position.symbol === "string" ? position.symbol : "";
      const triggerGroup = triggerGroups.find((item) => item.symbol === symbol) ?? {};
      const positionRisk = objectValue(marginPositions[symbol]);
      const pickArray = (primary: unknown, fallback: unknown) => Array.isArray(primary) ? primary : Array.isArray(fallback) ? fallback : [];
      return {
        symbol,
        basePositionLots: typeof position.basePositionLots === "string" ? position.basePositionLots : "0",
        entryPriceUsd: typeof position.entryPriceUsd === "string" ? position.entryPriceUsd : null,
        virtualQuotePositionLots: typeof position.virtualQuotePositionLots === "string" ? position.virtualQuotePositionLots : null,
        unsettledFundingQuoteLots: typeof position.unsettledFundingQuoteLots === "string" ? position.unsettledFundingQuoteLots : null,
        accumulatedFundingQuoteLots: typeof position.accumulatedFundingQuoteLots === "string" ? position.accumulatedFundingQuoteLots : null,
        takeProfitTriggers: pickArray(triggerGroup.takeProfitTriggers, position.takeProfitTriggers),
        stopLossTriggers: pickArray(triggerGroup.stopLossTriggers, position.stopLossTriggers),
        conditionalTakeProfitTriggers: pickArray(triggerGroup.conditionalTakeProfitTriggers, position.conditionalTakeProfitTriggers),
        conditionalStopLossTriggers: pickArray(triggerGroup.conditionalStopLossTriggers, position.conditionalStopLossTriggers),
        risk: {
          positionValue: typeof positionRisk.positionValue === "string" ? positionRisk.positionValue : null,
          positionInitialMargin: typeof positionRisk.positionInitialMargin === "string" ? positionRisk.positionInitialMargin : null,
          initialMargin: typeof positionRisk.initialMargin === "string" ? positionRisk.initialMargin : null,
          maintenanceMargin: typeof positionRisk.maintenanceMargin === "string" ? positionRisk.maintenanceMargin : null,
          backstopMargin: typeof positionRisk.backstopMargin === "string" ? positionRisk.backstopMargin : null,
          limitOrderMargin: typeof positionRisk.limitOrderMargin === "string" ? positionRisk.limitOrderMargin : null,
          liquidationPrice: typeof positionRisk.liquidationPrice === "string" ? positionRisk.liquidationPrice : null,
        },
      };
    }) : [];
    const orders = Array.isArray(row.orders) ? row.orders.flatMap((group) => {
      const orderGroup = objectValue(group);
      const symbol = typeof orderGroup.symbol === "string" ? orderGroup.symbol : "";
      return (Array.isArray(orderGroup.orders) ? orderGroup.orders : []).map((item) => {
        const order = objectValue(item);
        return {
          symbol,
          orderSequenceNumber: typeof order.orderSequenceNumber === "string" ? order.orderSequenceNumber : String(order.orderSequenceNumber ?? ""),
          side: typeof order.side === "string" ? order.side : "unknown",
          orderType: typeof order.orderType === "string" ? order.orderType : "unknown",
          priceUsd: typeof order.priceUsd === "string" ? order.priceUsd : null,
          sizeRemainingLots: typeof order.sizeRemainingLots === "string" ? order.sizeRemainingLots : "0",
          initialSizeLots: typeof order.initialSizeLots === "string" ? order.initialSizeLots : "0",
          reduceOnly: order.reduceOnly === true,
          status: typeof order.status === "string" ? order.status : "unknown",
          isConditionalOrder: order.isConditionalOrder === true,
          isStopLoss: order.isStopLoss === true,
        };
      });
    }) : [];
    const marginData = Object.keys(margin).length ? {
      effectiveCollateral: typeof margin.effectiveCollateral === "string" ? margin.effectiveCollateral : null,
      effectiveCollateralForWithdrawals: typeof margin.effectiveCollateralForWithdrawals === "string" ? margin.effectiveCollateralForWithdrawals : null,
      withdrawableQuoteCollateral: typeof margin.withdrawableQuoteCollateral === "string" ? margin.withdrawableQuoteCollateral : null,
      lockedDepositRemaining: typeof margin.lockedDepositRemaining === "string" ? margin.lockedDepositRemaining : null,
      unrealizedPnl: typeof margin.unrealizedPnl === "string" ? margin.unrealizedPnl : null,
      discountedUnrealizedPnl: typeof margin.discountedUnrealizedPnl === "string" ? margin.discountedUnrealizedPnl : null,
      unsettledFundingOwed: typeof margin.unsettledFundingOwed === "string" ? margin.unsettledFundingOwed : null,
      accumulatedFunding: typeof margin.accumulatedFunding === "string" ? margin.accumulatedFunding : null,
      portfolioValue: typeof margin.portfolioValue === "string" ? margin.portfolioValue : null,
      maintenanceMargin: typeof margin.maintenanceMargin === "string" ? margin.maintenanceMargin : null,
      cancelMargin: typeof margin.cancelMargin === "string" ? margin.cancelMargin : null,
      initialMargin: typeof margin.initialMargin === "string" ? margin.initialMargin : null,
      initialMarginForWithdrawals: typeof margin.initialMarginForWithdrawals === "string" ? margin.initialMarginForWithdrawals : null,
      riskState: typeof margin.riskState === "string" ? margin.riskState : null,
      riskTier: typeof margin.riskTier === "string" ? margin.riskTier : null,
    } : null;
    return {
      subaccountIndex: numberOrNull(row.subaccountIndex),
      sequence: numberOrNull(row.sequence),
      collateral: typeof row.collateral === "string" ? row.collateral : "0",
      marginError: typeof row.marginError === "string" ? row.marginError : null,
      margin: marginData,
      positions,
      orders,
      triggers: triggerGroups.map((group) => ({
        symbol: typeof group.symbol === "string" ? group.symbol : "",
        takeProfitTriggers: Array.isArray(group.takeProfitTriggers) ? group.takeProfitTriggers : [],
        stopLossTriggers: Array.isArray(group.stopLossTriggers) ? group.stopLossTriggers : [],
        conditionalTakeProfitTriggers: Array.isArray(group.conditionalTakeProfitTriggers) ? group.conditionalTakeProfitTriggers : [],
        conditionalStopLossTriggers: Array.isArray(group.conditionalStopLossTriggers) ? group.conditionalStopLossTriggers : [],
      })),
      spotCollaterals: Array.isArray(row.spotCollaterals) ? row.spotCollaterals.map((item) => {
        const collateral = objectValue(item);
        return {
          assetIndex: numberOrNull(collateral.assetIndex),
          symbol: typeof collateral.symbol === "string" ? collateral.symbol : "",
          balance: typeof collateral.balance === "string" ? collateral.balance : "0",
          decimals: numberOrNull(collateral.decimals),
          maxBalance: typeof collateral.maxBalance === "string" ? collateral.maxBalance : null,
        };
      }) : [],
    };
  }) : [];
  return {
    authority,
    traderPdaIndex: numberOrNull(payload.traderPdaIndex) ?? traderPdaIndex,
    slot: numberOrNull(payload.slot),
    slotIndex: numberOrNull(payload.slotIndex),
    version: numberOrNull(snapshot.version),
    makerFeeOverrideMultiplier: numberOrNull(snapshot.makerFeeOverrideMultiplier),
    takerFeeOverrideMultiplier: numberOrNull(snapshot.takerFeeOverrideMultiplier),
    capabilities,
    subaccounts,
    hasTraderAccount: subaccounts.length > 0,
    source: "Phoenix Trader State API",
  };
}

export async function getPhoenixTradeHistory(
  authority: string,
  traderPdaIndex = 0,
  limit = 50,
  cursor?: string,
) {
  const query = new URLSearchParams({
    pdaIndex: String(traderPdaIndex),
    limit: String(Math.min(Math.max(Math.trunc(limit), 1), 100)),
  });
  if (cursor) query.set("cursor", cursor);
  const payload = objectValue(await phoenixGet<unknown>(
    `/v1/trader/${encodeURIComponent(authority)}/trades-history?${query}`,
  ));
  const data = Array.isArray(payload.data) ? payload.data.map(objectValue).map((row) => ({
    fillId: typeof row.fillId === "string" ? row.fillId : null,
    timestamp: typeof row.timestamp === "string" ? row.timestamp : null,
    marketSymbol: typeof row.marketSymbol === "string" ? row.marketSymbol : "",
    side: Number(row.baseLotsDelta) > 0 ? "buy" : Number(row.baseLotsDelta) < 0 ? "sell" : "unknown",
    baseLotsDelta: typeof row.baseLotsDelta === "string" ? row.baseLotsDelta : "0",
    price: typeof row.price === "string" ? row.price : null,
    realizedPnl: typeof row.realizedPnl === "string" ? row.realizedPnl : null,
    fees: typeof row.fees === "string" ? row.fees : null,
    liquidity: typeof row.liquidity === "string" ? row.liquidity : null,
    tradeType: typeof row.tradeType === "string" ? row.tradeType : null,
    instructionType: typeof row.instructionType === "string" ? row.instructionType : null,
    signature: typeof row.signature === "string" ? row.signature : null,
    slot: numberOrNull(row.slot),
    slotIndex: numberOrNull(row.slotIndex),
    eventIndex: numberOrNull(row.eventIndex),
    instructionIndex: numberOrNull(row.instructionIndex),
    orderSequenceNumber: numberOrNull(row.orderSequenceNumber),
    parentTwapId: typeof row.parentTwapId === "string" ? row.parentTwapId : null,
    subaccountIndex: numberOrNull(row.subaccountIndex),
  })) : [];
  return {
    authority,
    traderPdaIndex,
    data,
    count: data.length,
    hasMore: payload.hasMore === true,
    nextCursor: typeof payload.nextCursor === "string" ? payload.nextCursor : null,
    prevCursor: typeof payload.prevCursor === "string" ? payload.prevCursor : null,
    source: "Phoenix Trade History API",
  };
}


export interface PhoenixLimitOrderInput {
  walletAddress: string;
  asset: "BTC" | "ETH" | "SOL";
  side: "long" | "short";
  collateralUsdc: string;
  leverage: number;
  limitPrice: number;
  postOnly: boolean;
  takeProfitUsd?: string;
  stopLossUsd?: string;
}

function usdcToBaseUnits(value: string): string {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(value);
  if (!match) throw new Error("USDC collateral must be a positive amount with up to six decimals.");
  const whole = BigInt(match[1]);
  const fraction = BigInt((match[2] ?? "").padEnd(6, "0") || "0");
  const units = whole * 1_000_000n + fraction;
  if (units <= 0n) throw new Error("USDC collateral must be greater than zero.");
  return units.toString();
}

export async function buildPhoenixLimitOrderTransaction(input: PhoenixLimitOrderInput) {
  const collateral = Number(input.collateralUsdc);
  if (!Number.isFinite(collateral) || collateral < 1 || collateral > 10_000) {
    throw new Error("USDC collateral must be between 1 and 10,000.");
  }
  if (!Number.isFinite(input.leverage) || input.leverage < 1.1 || input.leverage > 20) {
    throw new Error("Leverage must be between 1.1x and 20x.");
  }
  if (!Number.isFinite(input.limitPrice) || input.limitPrice <= 0) {
    throw new Error("Limit price must be greater than zero.");
  }

  const marketResponse = await getPhoenixPerpsMarkets();
  const market = marketResponse.markets.find((item) => item.asset === input.asset);
  if (!market || !["active", "postonly"].includes(market.status.toLowerCase())) {
    throw new Error("This Phoenix perpetual market is not currently accepting orders.");
  }
  if (market.status.toLowerCase() === "postonly" && !input.postOnly) {
    throw new Error("This Phoenix market is post-only; enable the post-only option to place a limit order.");
  }
  const baseLotsDecimals = market.baseLotsDecimals;
  if (baseLotsDecimals === null || baseLotsDecimals === undefined || baseLotsDecimals < 0 || baseLotsDecimals > 12) {
    throw new Error("Phoenix did not provide supported base-lot precision for this market.");
  }
  if (market.maxLeverage !== null && market.maxLeverage !== undefined && input.leverage > market.maxLeverage) {
    throw new Error(`Requested leverage exceeds the market maximum of ${market.maxLeverage}x.`);
  }

  const rawQuantity = (collateral * input.leverage) / input.limitPrice;
  const scale = 10 ** baseLotsDecimals;
  const quantity = Math.floor(rawQuantity * scale) / scale;
  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw new Error("Order size is below the minimum supported base-lot precision.");
  }
  const collateralUnits = usdcToBaseUnits(input.collateralUsdc);
  const takeProfit = input.takeProfitUsd ? Number(input.takeProfitUsd) : null;
  const stopLoss = input.stopLossUsd ? Number(input.stopLossUsd) : null;
  if (takeProfit !== null && (!Number.isFinite(takeProfit) || takeProfit <= 0)) throw new Error("Take-profit price must be greater than zero.");
  if (stopLoss !== null && (!Number.isFinite(stopLoss) || stopLoss <= 0)) throw new Error("Stop-loss price must be greater than zero.");
  if (input.side === "long" && ((takeProfit !== null && takeProfit <= input.limitPrice) || (stopLoss !== null && stopLoss >= input.limitPrice))) {
    throw new Error("For a long limit order, take profit must be above and stop loss below the limit price.");
  }
  if (input.side === "short" && ((takeProfit !== null && takeProfit >= input.limitPrice) || (stopLoss !== null && stopLoss <= input.limitPrice))) {
    throw new Error("For a short limit order, take profit must be below and stop loss above the limit price.");
  }
  const request = {
    authority: input.walletAddress,
    feePayer: input.walletAddress,
    positionAuthority: input.walletAddress,
    pdaIndex: 0,
    symbol: market.symbol,
    side: input.side === "long" ? "bid" : "ask",
    quantity,
    price: input.limitPrice,
    isPostOnly: input.postOnly,
    isReduceOnly: false,
    allowCrossAndIsolatedForAsset: true,
    targetLeverage: input.leverage,
    transferSpotCollateralAmounts: { USDC: Number(collateralUnits) },
    tpSl: takeProfit !== null || stopLoss !== null ? {
      ...(takeProfit !== null ? { takeProfitTriggerPrice: takeProfit } : {}),
      ...(stopLoss !== null ? { stopLossTriggerPrice: stopLoss } : {}),
    } : undefined,
  };

  const response = await fetch(`${PHOENIX_API}/v1/ix/place-isolated-limit-order`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = typeof objectValue(payload).error === "string" ? String(objectValue(payload).error) : `HTTP ${response.status}`;
    throw new Error(`Phoenix could not build the limit order: ${detail}`);
  }
  if (!Array.isArray(payload) || !payload.length) {
    throw new Error("Phoenix returned no limit-order instructions.");
  }
  const transaction = await buildUnsignedLegacyTransaction(payload as PhoenixInstructionDto[], input.walletAddress);
  return {
    venue: "phoenix",
    network: "mainnet",
    chain: "solana",
    asset: input.asset,
    symbol: market.symbol,
    side: input.side,
    orderType: "limit",
    limitPrice: input.limitPrice,
    quantity,
    notionalUsd: quantity * input.limitPrice,
    collateralUsdc: input.collateralUsdc,
    leverage: input.leverage,
    postOnly: input.postOnly,
    transaction,
    ...transaction,
    signingRequired: true,
    walletSubmissionSupported: true,
    executionEnabled: false,
    note: "Unsigned Phoenix limit-order transaction. The connected wallet must explicitly sign and submit it.",
  };
}


export async function buildPhoenixTraderRegistration(walletAddress: string) {
  const response = await fetch(`${PHOENIX_API}/v1/exchange/build-register-ixs`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ traderAuthority: walletAddress, txFeePayer: walletAddress }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const payload = objectValue(await response.json().catch(() => ({})));
  if (!response.ok) {
    const detail = typeof payload.error === "string" ? payload.error : `HTTP ${response.status}`;
    throw new Error(`Phoenix could not prepare trader registration: ${detail}`);
  }
  if (!Array.isArray(payload.instructions) || payload.instructions.length === 0) {
    throw new Error("Phoenix returned no trader registration instructions.");
  }
  const transaction = await buildUnsignedLegacyTransaction(payload.instructions as PhoenixInstructionDto[], walletAddress);
  return {
    venue: "phoenix",
    network: "mainnet",
    chain: "solana",
    traderPda: typeof payload.traderPda === "string" ? payload.traderPda : null,
    traderOnboarder: typeof payload.traderOnboarder === "string" ? payload.traderOnboarder : null,
    maxPositions: numberOrNull(payload.maxPositions),
    includeRegisterTrader: payload.includeRegisterTrader === true,
    transaction,
    ...transaction,
    signingRequired: true,
    walletSubmissionSupported: true,
    executionEnabled: false,
    note: "Unsigned Phoenix trader registration transaction. Registration may require SOL for rent and network fees; the connected wallet must explicitly approve it.",
  };
}
