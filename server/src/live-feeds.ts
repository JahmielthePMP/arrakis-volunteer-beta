// Production lifecycle for the verified live perpetual feeds: Hyperliquid
// activeAssetCtx, dYdX v4_trades, Phoenix marketStatsV2/l2Book, Velocity DLOB L2, and Pacifica prices/book/trades. Owns one ManagedPerpFeed per venue and
// network, starts them once, tracks their reconnect timers so shutdown can clear
// them, and isolates failures so one venue cannot disrupt another. It does not
// touch the existing dYdX order-book socket in index.ts, and it has no execution
// path.

import { FeedStore } from "./market-data/feed-store.js";
import type { FeedTransport } from "./market-data/transport.js";
import {
  DYDX_WS_URL,
  dydxTradesSubscription,
  hyperliquidActiveAssetCtxSubscription,
  ManagedPerpFeed,
  parseDydxTradesMessage,
  parseHyperliquidActiveAssetCtx,
  phoenixL2BookSubscription,
  phoenixMarketStatsSubscription,
  parsePacificaMessage,
  parsePhoenixMessage,
  parseVelocityOrderbookMessage,
  WebSocketFeedTransport,
  type FeedNetwork,
} from "./venue-feeds.js";

export const HYPERLIQUID_WS_URL: Record<FeedNetwork, string> = {
  mainnet: "wss://api.hyperliquid.xyz/ws",
  testnet: "wss://api.hyperliquid-testnet.xyz/ws",
};

export const PHOENIX_WS_URL = "wss://perp-api.phoenix.trade/v1/ws";
export const VELOCITY_DLOB_WS_URL = "wss://dlob.velocity.exchange/ws";
export const PACIFICA_WS_URL = "wss://ws.pacifica.fi/ws";

export interface LiveFeedSpec {
  venue: "hyperliquid" | "dydx" | "phoenix" | "velocity" | "pacifica";
  network: FeedNetwork;
  /** Venue market identifier for the subscription: a coin for Hyperliquid, a ticker for dYdX. */
  market: string;
  transport: FeedTransport;
  parse: (payload: unknown, receivedAt: number) => ReturnType<typeof parseDydxTradesMessage>;
}

export class LiveFeedSupervisor {
  private readonly feeds: Array<{ key: string; feed: ManagedPerpFeed }> = [];
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private running = false;

  constructor(
    readonly store: FeedStore,
    private readonly clock: () => number = () => Date.now(),
  ) {}

  /**
   * Adds one venue/network feed. Duplicate keys are rejected so a single venue
   * network never holds two subscriptions.
   */
  add(spec: LiveFeedSpec): void {
    const key = `${spec.venue}:${spec.network}:${spec.market}`;
    if (this.feeds.some((entry) => entry.key === key)) {
      throw new Error(`Live feed already registered: ${key}`);
    }
    const feed = new ManagedPerpFeed({
      venue: spec.venue,
      network: spec.network,
      transport: spec.transport,
      store: this.store,
      parse: (payload, receivedAt) => spec.parse(payload, receivedAt),
      clock: this.clock,
      schedule: (fn, delayMs) => {
        const timer = setTimeout(() => {
          this.timers.delete(timer);
          if (this.running) fn();
        }, delayMs);
        this.timers.add(timer);
      },
    });
    this.feeds.push({ key, feed });
  }

  /**
   * Starts every registered feed. A feed whose start throws is recorded and the
   * others still start. Nothing here throws to the caller.
   */
  async startAll(): Promise<Array<{ key: string; error: string }>> {
    this.running = true;
    const failures: Array<{ key: string; error: string }> = [];
    await Promise.all(this.feeds.map(async ({ key, feed }) => {
      try {
        await feed.start();
      } catch (error) {
        failures.push({ key, error: error instanceof Error ? error.message : String(error) });
      }
    }));
    return failures;
  }

  /** Stops every feed and clears pending reconnect timers. Safe to call more than once. */
  async stopAll(): Promise<void> {
    this.running = false;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    await Promise.allSettled(this.feeds.map(({ feed }) => feed.stop()));
  }

  health(): Array<{ key: string; connection: string; consecutiveFailures: number; lastError: string | null }> {
    return this.feeds.map(({ key, feed }) => {
      const h = feed.health();
      return { key, connection: h.connection, consecutiveFailures: h.consecutiveFailures, lastError: h.lastError };
    });
  }
}

/**
 * Builds the production feed set from configuration. Hyperliquid's market follows
 * ARRAKIS_HYPERLIQUID_NETWORK; the dYdX markets listed in ARRAKIS_DYDX_TRADE_TICKERS
 * are subscribed on mainnet, and on testnet only when ARRAKIS_DYDX_TESTNET_FEEDS is "true".
 * Defaults keep the set minimal, so no unexpected outbound connection is opened.
 */
export function buildLiveFeeds(
  env: NodeJS.ProcessEnv,
  store: FeedStore,
  clock: () => number = () => Date.now(),
): LiveFeedSupervisor {
  const supervisor = new LiveFeedSupervisor(store, clock);
  const hyperliquidNetwork: FeedNetwork = env.ARRAKIS_HYPERLIQUID_NETWORK === "testnet" ? "testnet" : "mainnet";
  const coins = (env.ARRAKIS_HYPERLIQUID_COINS ?? "BTC").split(",").map((c) => c.trim()).filter(Boolean);
  for (const coin of coins) {
    supervisor.add({
      venue: "hyperliquid",
      network: hyperliquidNetwork,
      market: coin,
      transport: new WebSocketFeedTransport(
        HYPERLIQUID_WS_URL[hyperliquidNetwork],
        [hyperliquidActiveAssetCtxSubscription(coin)],
        clock,
      ),
      parse: (payload, receivedAt) => parseHyperliquidActiveAssetCtx(payload, hyperliquidNetwork, receivedAt),
    });
  }

  const tickers = (env.ARRAKIS_DYDX_TRADE_TICKERS ?? "BTC-USD").split(",").map((t) => t.trim()).filter(Boolean);
  const dydxNetworks: FeedNetwork[] = env.ARRAKIS_DYDX_TESTNET_FEEDS === "true" ? ["mainnet", "testnet"] : ["mainnet"];
  for (const network of dydxNetworks) {
    for (const ticker of tickers) {
      supervisor.add({
        venue: "dydx",
        network,
        market: ticker,
        transport: new WebSocketFeedTransport(DYDX_WS_URL[network], [dydxTradesSubscription(ticker)], clock),
        parse: (payload, receivedAt) => parseDydxTradesMessage(payload, network, receivedAt),
      });
    }
  }
  // Phoenix uses one socket for the batched market-stats stream and the three
  // major-asset L2 books. The official protocol confirms these subscriptions.
  const phoenixSubscriptions = [
    phoenixMarketStatsSubscription(["BTC", "ETH", "SOL"]),
    phoenixL2BookSubscription("BTC"),
    phoenixL2BookSubscription("ETH"),
    phoenixL2BookSubscription("SOL"),
  ];
  supervisor.add({
    venue: "phoenix",
    network: "mainnet",
    market: "BTC,ETH,SOL",
    transport: new WebSocketFeedTransport(PHOENIX_WS_URL, phoenixSubscriptions, clock),
    parse: (payload, receivedAt) => parsePhoenixMessage(payload, receivedAt),
  });

  // Velocity's hosted DLOB stream publishes double-encoded L2 snapshots.
  // Subscribe to the same major perpetuals as the REST market explorer.
  const velocitySubscriptions = ["BTC-PERP", "ETH-PERP", "SOL-PERP"].map((market) => ({
    type: "subscribe",
    channel: "orderbook",
    marketType: "perp",
    market,
    grouping: 10,
  }));
  supervisor.add({
    venue: "velocity",
    network: "mainnet",
    market: "BTC,ETH,SOL",
    transport: new WebSocketFeedTransport(VELOCITY_DLOB_WS_URL, velocitySubscriptions, clock),
    parse: (payload, receivedAt) => parseVelocityOrderbookMessage(payload, receivedAt),
  });

  const pacificaSubscriptions = [
    { method: "subscribe", params: { source: "prices" } },
    ...["BTC", "ETH", "SOL"].flatMap((symbol) => [
      { method: "subscribe", params: { source: "book", symbol, agg_level: 10 } },
      { method: "subscribe", params: { source: "trades", symbol } },
    ]),
  ];
  supervisor.add({
    venue: "pacifica",
    network: "mainnet",
    market: "BTC,ETH,SOL",
    transport: new WebSocketFeedTransport(PACIFICA_WS_URL, pacificaSubscriptions, clock),
    parse: (payload, receivedAt) => parsePacificaMessage(payload, receivedAt),
  });

  return supervisor;
}
