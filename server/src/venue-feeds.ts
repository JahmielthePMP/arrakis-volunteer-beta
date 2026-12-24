// Managed live perpetual feeds for Hyperliquid, dYdX and Phoenix. Built on the shared
// market-data layer: ConnectionTracker and handleTransportEvent for state, a
// FeedTransport for I/O, and FeedStore for observations. Only schemas confirmed in
// the official docs are parsed. Nothing here submits orders.
//
// Verified schemas:
//   Hyperliquid activeAssetCtx: subscribe {method:"subscribe", subscription:{type:"activeAssetCtx", coin}};
//     message {channel:"activeAssetCtx", data:{coin, ctx:{markPx, oraclePx, funding, openInterest, ...}}}.
//   dYdX v4_trades: subscribe {type:"subscribe", channel:"v4_trades", id, batched:false};
//     update contents {trades: [{id, createdAt, side, price, size, type}]}.
//   Phoenix marketStatsV2: {channel, slot, stats:[{symbol, markPrice, oraclePrice,
//     currentFundingRate, openInterest, ...}]}; l2Book: {channel, coin, slot, bids, asks}.
// Not implemented because the schema is not confirmed: dYdX v4_orderbook level
// fields, the dYdX markets channel, and every Drift endpoint.

import type { FeedName } from "./market-data/connector.js";
import { FeedStore } from "./market-data/feed-store.js";
import {
  type BackoffPolicy,
  backoffDelayMs,
  ConnectionTracker,
  type FeedTransport,
  handleTransportEvent,
  type TransportEvent,
} from "./market-data/transport.js";
import {
  type FeedIdentity,
  type Observation,
  type SourceMetadata,
  unavailableObservation,
} from "./market-data/observation.js";
import { strictNumeric } from "./dydx-normalization.js";

export type FeedNetwork = "testnet" | "mainnet";

// dYdX WebSocket endpoints, verified on docs.dydx.xyz/interaction/endpoints.
export const DYDX_WS_URL: Record<FeedNetwork, string> = {
  mainnet: "wss://indexer.dydx.trade/v4/ws",
  testnet: "wss://indexer.v4testnet.dydx.exchange/v4/ws",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function meta(source: string, receivedAt: number, venueSymbol: string): SourceMetadata {
  return {
    venueSymbol,
    source,
    sourceTimestamp: null,
    receivedAt,
    sequence: null,
    slot: null,
    freshnessBasis: "receipt_time",
  };
}

export function hyperliquidActiveAssetCtxSubscription(coin: string): unknown {
  return { method: "subscribe", subscription: { type: "activeAssetCtx", coin } };
}

export function dydxTradesSubscription(ticker: string): unknown {
  return { type: "subscribe", channel: "v4_trades", id: ticker, batched: false };
}

export function phoenixMarketStatsSubscription(symbols: string[]): unknown {
  return { type: "subscribe", subscription: { channel: "marketStatsV2", symbols } };
}

export function phoenixL2BookSubscription(coin: string): unknown {
  return { type: "subscribe", subscription: { channel: "l2Book", coin, bypassExecutionBand: true } };
}

/** Parses Phoenix's marketStatsV2 batch into distinct mark, oracle, funding and OI observations. */
export function parsePhoenixMarketStatsV2(payload: unknown, receivedAt: number): Observation<unknown>[] {
  if (!isRecord(payload) || payload.channel !== "marketStatsV2" || !Array.isArray(payload.stats)) return [];
  const slotValue = strictNumeric(payload.slot);
  const slot = slotValue !== null && Number.isSafeInteger(slotValue) && slotValue >= 0 ? slotValue : null;
  const observations: Observation<unknown>[] = [];
  for (const row of payload.stats) {
    if (!isRecord(row) || typeof row.symbol !== "string" || !row.symbol.trim()) continue;
    const symbol = row.symbol.trim().toUpperCase();
    const instrumentId = `${symbol}-PERP`;
    const timestamp = strictNumeric(row.timestamp);
    const source: SourceMetadata = {
      venueSymbol: symbol,
      source: "ws:marketStatsV2",
      sourceTimestamp: timestamp !== null && timestamp > 0 ? timestamp * 1000 : null,
      receivedAt,
      sequence: null,
      slot,
      freshnessBasis: slot === null ? "receipt_time" : "slot",
    };
    const fields: Array<[FeedName, unknown]> = [
      ["mark", row.markPrice],
      ["oracle", row.oraclePrice],
      ["funding", row.currentFundingRate],
      ["openInterest", row.openInterest],
      ["volume24h", row.dayVolumeUsd],
    ];
    for (const [feed, raw] of fields) {
      const identity: FeedIdentity = { venue: "phoenix", network: "mainnet", instrumentId, feed };
      const value = strictNumeric(raw);
      observations.push(value === null
        ? unavailableObservation(identity, source, "invalid_value")
        : { identity, value, reason: "ok", meta: source });
    }
  }
  return observations;
}

/** Parses Phoenix L2 tuples. A crossed, empty or malformed book is unavailable, never zero-filled. */
export function parsePhoenixL2Book(payload: unknown, receivedAt: number): Observation<unknown>[] {
  if (!isRecord(payload) || payload.channel !== "l2Book" || typeof payload.coin !== "string") return [];
  const coin = payload.coin.trim().toUpperCase();
  if (!coin || !Array.isArray(payload.bids) || !Array.isArray(payload.asks)) return [];
  const parseSide = (rows: unknown[]): Array<[number, number]> | null => {
    const levels: Array<[number, number]> = [];
    for (const row of rows) {
      if (!Array.isArray(row) || row.length < 2) return null;
      const price = strictNumeric(row[0]);
      const size = strictNumeric(row[1]);
      if (price === null || size === null || price <= 0 || size <= 0) return null;
      levels.push([price, size]);
    }
    return levels;
  };
  const bids = parseSide(payload.bids);
  const asks = parseSide(payload.asks);
  const identity: FeedIdentity = { venue: "phoenix", network: "mainnet", instrumentId: `${coin}-PERP`, feed: "book" };
  const slotValue = strictNumeric(payload.slot);
  const slot = slotValue !== null && Number.isSafeInteger(slotValue) && slotValue >= 0 ? slotValue : null;
  const timestamp = strictNumeric(payload.timestamp);
  const source: SourceMetadata = {
    venueSymbol: coin,
    source: "ws:l2Book",
    sourceTimestamp: timestamp !== null && timestamp > 0 ? timestamp * 1000 : null,
    receivedAt,
    sequence: null,
    slot,
    freshnessBasis: slot === null ? "receipt_time" : "slot",
  };
  if (!bids || !asks || !bids.length || !asks.length
    || bids.some((level, index) => index > 0 && level[0] > bids[index - 1][0])
    || asks.some((level, index) => index > 0 && level[0] < asks[index - 1][0])
    || bids[0][0] >= asks[0][0]) {
    return [unavailableObservation(identity, source, "invalid_value")];
  }
  const bestBid = bids[0][0];
  const bestAsk = asks[0][0];
  const spreadBps = ((bestAsk - bestBid) / ((bestAsk + bestBid) / 2)) * 10_000;
  return [{
    identity,
    value: { bids, asks, bestBid, bestAsk, spreadBps, slot, timestamp },
    reason: "ok",
    meta: source,
  }];
}

/** Normalizes Pacifica's prices, book and trade websocket channels. */
export function parsePacificaMessage(payload: unknown, receivedAt: number): Observation<unknown>[] {
  if (!isRecord(payload) || typeof payload.channel !== "string") return [];
  const channel = payload.channel;
  if (channel === "prices") {
    if (!Array.isArray(payload.data)) return [];
    const observations: Observation<unknown>[] = [];
    for (const raw of payload.data) {
      if (!isRecord(raw) || typeof raw.symbol !== "string") continue;
      const symbol = raw.symbol.toUpperCase();
      if (!["BTC", "ETH", "SOL"].includes(symbol)) continue;
      const sourceTimestamp = strictNumeric(raw.timestamp);
      const source: SourceMetadata = {
        venueSymbol: symbol,
        source: "ws:pacifica-prices",
        sourceTimestamp,
        receivedAt,
        sequence: null,
        slot: null,
        freshnessBasis: "receipt_time",
      };
      const values: Array<[string, unknown]> = [
        ["mark", strictNumeric(raw.mark)],
        ["oracle", strictNumeric(raw.oracle)],
        ["funding", strictNumeric(raw.funding)],
        ["openInterest", strictNumeric(raw.open_interest)],
        ["volume24h", strictNumeric(raw.volume_24h)],
      ];
      for (const [feed, value] of values) {
        if (value === null) continue;
        observations.push({
          identity: { venue: "pacifica", network: "mainnet", instrumentId: symbol, feed },
          value,
          reason: "ok",
          meta: source,
        });
      }
    }
    return observations;
  }
  if (channel === "book" && isRecord(payload.data)) {
    const data = payload.data;
    const symbol = typeof data.s === "string" ? data.s.toUpperCase() : "";
    if (!["BTC", "ETH", "SOL"].includes(symbol) || !Array.isArray(data.l)) return [];
    const parseSide = (raw: unknown) => Array.isArray(raw) ? raw.flatMap((item) => {
      if (!isRecord(item)) return [];
      const price = strictNumeric(item.p);
      const size = strictNumeric(item.a);
      if (price === null || size === null || price <= 0 || size < 0) return [];
      return [{ price, size, orderCount: strictNumeric(item.n) ?? 0 }];
    }) : [];
    const bids = parseSide(data.l[0]).sort((a, b) => b.price - a.price);
    const asks = parseSide(data.l[1]).sort((a, b) => a.price - b.price);
    const bestBid = bids[0]?.price ?? null;
    const bestAsk = asks[0]?.price ?? null;
    const spreadBps = bestBid !== null && bestAsk !== null && bestAsk > bestBid
      ? ((bestAsk - bestBid) / ((bestAsk + bestBid) / 2)) * 10_000 : null;
    const sequence = strictNumeric(data.li);
    const timestamp = strictNumeric(data.t);
    return [{
      identity: { venue: "pacifica", network: "mainnet", instrumentId: symbol, feed: "book" },
      value: { symbol, bids, asks, bestBid, bestAsk, spreadBps, timestamp, lastOrderId: sequence },
      reason: "ok",
      meta: {
        venueSymbol: symbol,
        source: "ws:pacifica-book",
        sourceTimestamp: timestamp,
        receivedAt,
        sequence,
        slot: null,
        freshnessBasis: sequence === null ? "receipt_time" : "sequence",
      },
    }];
  }
  if (channel === "trades" && Array.isArray(payload.data)) {
    const tradesBySymbol = new Map<string, Array<Record<string, unknown>>>();
    for (const raw of payload.data) {
      if (!isRecord(raw) || typeof raw.s !== "string") continue;
      const symbol = raw.s.toUpperCase();
      if (!["BTC", "ETH", "SOL"].includes(symbol)) continue;
      const price = strictNumeric(raw.p);
      const amount = strictNumeric(raw.a);
      const timestamp = strictNumeric(raw.t);
      if (price === null || amount === null || timestamp === null) continue;
      const trades = tradesBySymbol.get(symbol) ?? [];
      trades.push({
        id: strictNumeric(raw.h),
        price,
        amount,
        side: typeof raw.d === "string" ? raw.d : "unknown",
        cause: typeof raw.tc === "string" ? raw.tc : "normal",
        timestamp,
        lastOrderId: strictNumeric(raw.li),
      });
      tradesBySymbol.set(symbol, trades);
    }
    return [...tradesBySymbol.entries()].map(([symbol, trades]) => {
      const last = trades[trades.length - 1];
      const sequence = strictNumeric(last.lastOrderId);
      return {
        identity: { venue: "pacifica", network: "mainnet", instrumentId: symbol, feed: "trades" },
        value: { symbol, trades, count: trades.length },
        reason: "ok" as const,
        meta: {
          venueSymbol: symbol,
          source: "ws:pacifica-trades",
          sourceTimestamp: strictNumeric(last.timestamp),
          receivedAt,
          sequence,
          slot: null,
          freshnessBasis: sequence === null ? "receipt_time" as const : "sequence" as const,
        },
      };
    });
  }
  return [];
}

/** Parses Velocity's double-encoded DLOB L2 websocket envelope. */
export function parseVelocityOrderbookMessage(payload: unknown, receivedAt: number): Observation<unknown>[] {
  if (!isRecord(payload) || typeof payload.channel !== "string" || !payload.channel.startsWith("orderbook_perp_")) return [];
  let data: unknown = payload.data;
  if (typeof data === "string") {
    try { data = JSON.parse(data); } catch { return []; }
  }
  if (!isRecord(data) || typeof data.marketName !== "string") return [];
  const marketName = data.marketName.trim().toUpperCase();
  const identity: FeedIdentity = { venue: "velocity", network: "mainnet", instrumentId: marketName, feed: "book" };
  const slotValue = strictNumeric(data.slot);
  const slot = slotValue !== null && Number.isSafeInteger(slotValue) && slotValue >= 0 ? slotValue : null;
  const timestamp = strictNumeric(data.ts);
  const source: SourceMetadata = {
    venueSymbol: marketName,
    source: "ws:velocity-dlob",
    sourceTimestamp: timestamp !== null && timestamp > 0 ? timestamp : null,
    receivedAt,
    sequence: null,
    slot,
    freshnessBasis: slot === null ? "receipt_time" : "slot",
  };
  const parseSide = (rows: unknown): Array<{ price: number; size: number; sources: Record<string, number> }> | null => {
    if (!Array.isArray(rows)) return null;
    const levels: Array<{ price: number; size: number; sources: Record<string, number> }> = [];
    for (const raw of rows) {
      if (!isRecord(raw)) return null;
      const rawPrice = strictNumeric(raw.price);
      const rawSize = strictNumeric(raw.size);
      if (rawPrice === null || rawSize === null || rawPrice <= 0 || rawSize < 0) return null;
      const sourcesRaw = isRecord(raw.sources) ? raw.sources : {};
      const sources: Record<string, number> = {};
      for (const [key, value] of Object.entries(sourcesRaw)) {
        const amount = strictNumeric(value);
        if (amount !== null) sources[key] = amount / 1_000_000_000;
      }
      levels.push({ price: rawPrice / 1_000_000, size: rawSize / 1_000_000_000, sources });
    }
    return levels;
  };
  const bids = parseSide(data.bids);
  const asks = parseSide(data.asks);
  if (!bids || !asks) return [unavailableObservation(identity, source, "invalid_value")];
  bids.sort((a, b) => b.price - a.price);
  asks.sort((a, b) => a.price - b.price);
  const bestBid = bids[0]?.price ?? null;
  const bestAsk = asks[0]?.price ?? null;
  const spreadBps = bestBid !== null && bestAsk !== null && bestAsk > bestBid
    ? ((bestAsk - bestBid) / ((bestAsk + bestBid) / 2)) * 10_000
    : null;
  const markRaw = strictNumeric(data.markPrice);
  const oracleRaw = strictNumeric(data.oracle);
  return [{
    identity,
    value: {
      marketName,
      marketIndex: strictNumeric(data.marketIndex),
      bids,
      asks,
      bestBid,
      bestAsk,
      spreadBps,
      markPrice: markRaw === null ? null : markRaw / 1_000_000,
      oraclePrice: oracleRaw === null ? null : oracleRaw / 1_000_000,
      slot,
      timestamp,
      source: "Velocity DLOB",
    },
    reason: "ok",
    meta: source,
  }];
}

export function parsePhoenixMessage(payload: unknown, receivedAt: number): Observation<unknown>[] {
  return [
    ...parsePhoenixMarketStatsV2(payload, receivedAt),
    ...parsePhoenixL2Book(payload, receivedAt),
  ];
}

/**
 * Parses one Hyperliquid activeAssetCtx message into perp observations for mark,
 * oracle, funding and open interest. A non-numeric field becomes an unavailable
 * observation (reason invalid_value), never zero. Other channels yield nothing.
 */
export function parseHyperliquidActiveAssetCtx(
  payload: unknown,
  network: FeedNetwork,
  receivedAt: number,
): Observation<unknown>[] {
  if (!isRecord(payload) || payload.channel !== "activeAssetCtx" || !isRecord(payload.data)) return [];
  const { coin, ctx } = payload.data;
  if (typeof coin !== "string" || coin.length === 0 || !isRecord(ctx)) return [];

  const instrumentId = `${coin}-PERP`;
  const fields: Array<[FeedName, unknown]> = [
    ["mark", ctx.markPx],
    ["oracle", ctx.oraclePx],
    ["funding", ctx.funding],
    ["openInterest", ctx.openInterest],
  ];
  return fields.map(([feed, raw]) => {
    const identity: FeedIdentity = { venue: "hyperliquid", network, instrumentId, feed };
    const value = strictNumeric(raw);
    const source = meta("ws:activeAssetCtx", receivedAt, coin);
    return value === null
      ? unavailableObservation(identity, source, "invalid_value")
      : { identity, value, reason: "ok", meta: source };
  });
}

export interface DydxTradeRecord {
  id: string;
  createdAt: string;
  side: string;
  price: number;
  size: number;
  type: string;
}

/**
 * Parses one dYdX v4_trades update. Rows that fail validation are dropped, never
 * zero-filled. Returns one observation for the batch, or none when no row is valid.
 */
export function parseDydxTradesMessage(
  payload: unknown,
  network: FeedNetwork,
  receivedAt: number,
): Observation<unknown>[] {
  if (!isRecord(payload) || payload.channel !== "v4_trades" || typeof payload.id !== "string") return [];
  if (!isRecord(payload.contents) || !Array.isArray(payload.contents.trades)) return [];

  const trades: DydxTradeRecord[] = [];
  for (const row of payload.contents.trades) {
    if (!isRecord(row)) continue;
    const price = strictNumeric(row.price);
    const size = strictNumeric(row.size);
    if (
      price === null || size === null
      || typeof row.id !== "string" || typeof row.createdAt !== "string"
      || typeof row.side !== "string" || typeof row.type !== "string"
    ) continue;
    trades.push({ id: row.id, createdAt: row.createdAt, side: row.side, price, size, type: row.type });
  }
  if (trades.length === 0) return [];

  const ticker = payload.id;
  const identity: FeedIdentity = {
    venue: "dydx",
    network,
    instrumentId: `${ticker.replace(/-USD$/, "")}-PERP`,
    feed: "trades",
  };
  return [{ identity, value: trades, reason: "ok", meta: meta("ws:v4_trades", receivedAt, ticker) }];
}

export interface ManagedFeedOptions {
  venue: string;
  network: FeedNetwork;
  transport: FeedTransport;
  store: FeedStore;
  parse: (payload: unknown, receivedAt: number) => Observation<unknown>[];
  clock: () => number;
  schedule?: (fn: () => void, delayMs: number) => void;
  policy?: BackoffPolicy;
}

/**
 * One managed venue feed: connects through the transport, routes messages through
 * the parser into FeedStore, invalidates the venue/network's feeds on disconnect,
 * and reconnects with backoff. A failure here is contained to this feed.
 */
export class ManagedPerpFeed {
  private readonly tracker: ConnectionTracker;
  private readonly schedule: (fn: () => void, delayMs: number) => void;
  private stopped = true;
  private drops = 0;

  constructor(private readonly options: ManagedFeedOptions) {
    this.tracker = new ConnectionTracker(options.venue, options.policy);
    this.schedule = options.schedule ?? ((fn, delayMs) => { setTimeout(fn, delayMs); });
  }

  health() {
    return this.tracker.health();
  }

  async start(): Promise<void> {
    // Idempotent: a second start while running must not open a second connection
    // or a second subscription.
    if (!this.stopped) return;
    this.stopped = false;
    await this.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.tracker.onStopped();
    await this.options.transport.close();
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    this.tracker.onConnecting();
    try {
      await this.options.transport.connect((event, nowMs) => this.onEvent(event, nowMs));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const delay = this.tracker.onFailure(message);
      if (delay !== null && !this.stopped) this.schedule(() => { void this.connect(); }, delay);
    }
  }

  private onEvent(event: TransportEvent, nowMs: number): void {
    if (this.stopped) return;
    handleTransportEvent(this.tracker, event, nowMs);

    if (event.kind === "open") {
      this.drops = 0;
      return;
    }
    if (event.kind === "message") {
      for (const observation of this.options.parse(event.payload, nowMs)) {
        this.options.store.put(observation);
      }
      return;
    }
    // close: every feed of this venue and network is stale at the moment of disconnect.
    this.options.store.invalidateVenueNetwork(this.options.venue, this.options.network, nowMs);
    this.drops += 1;
    this.schedule(() => { void this.connect(); }, backoffDelayMs(this.drops, this.options.policy));
  }
}

export interface WebSocketLike {
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
}

/**
 * Real WebSocket transport. Sends its subscription messages on open and forwards
 * parsed JSON frames as message events. The socket factory is injectable so the
 * transport can be exercised without a network.
 */
export class WebSocketFeedTransport implements FeedTransport {
  private socket: WebSocketLike | null = null;

  constructor(
    private readonly url: string,
    private readonly subscriptions: unknown[],
    private readonly clock: () => number = () => Date.now(),
    private readonly factory: (url: string) => WebSocketLike = (u) =>
      new WebSocket(u) as unknown as WebSocketLike,
  ) {}

  connect(onEvent: (event: TransportEvent, nowMs: number) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = this.factory(this.url);
      this.socket = socket;
      let opened = false;
      socket.addEventListener("open", () => {
        opened = true;
        for (const message of this.subscriptions) socket.send(JSON.stringify(message));
        onEvent({ kind: "open" }, this.clock());
        resolve();
      });
      socket.addEventListener("message", (event) => {
        let payload: unknown;
        try {
          payload = JSON.parse(String(event.data));
        } catch {
          return;
        }
        onEvent({ kind: "message", payload }, this.clock());
      });
      socket.addEventListener("error", () => {
        if (!opened) reject(new Error("WebSocket connection failed"));
      });
      socket.addEventListener("close", () => {
        if (!opened) reject(new Error("WebSocket closed before opening"));
        else onEvent({ kind: "close", reason: "socket closed" }, this.clock());
      });
    });
  }

  async close(): Promise<void> {
    this.socket?.close();
    this.socket = null;
  }
}
