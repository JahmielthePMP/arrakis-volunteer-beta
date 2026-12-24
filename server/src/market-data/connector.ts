// Connector contract. Deliberately small. Each operation either returns data,
// or states explicitly that the connector does not support it (an observation
// with reason "unsupported", or a subscription result with supported: false).
// No operation fabricates a value. Execution is not part of this contract.

import type { FeedHealth, FeedIdentity, Observation } from "./observation.js";

export type FeedName = "markets" | "mark" | "oracle" | "book" | "trades" | "funding" | "openInterest" | "volume24h" | "candles";

export interface FeedCapabilities {
  /** Feeds this connector can provide by snapshot. */
  snapshot: ReadonlySet<FeedName>;
  /** Feeds this connector can push as live updates. */
  subscribe: ReadonlySet<FeedName>;
  /** Feeds this connector can return historical series for. */
  history: ReadonlySet<FeedName>;
}

export interface HistoryQuery {
  startTime: number;
  endTime: number;
  /** Candle interval where relevant; null for non-candle feeds. */
  interval: string | null;
}

export type SubscribeResult =
  | { supported: false; reason: "unsupported" }
  | { supported: true; unsubscribe: () => void };

export type ConnectionState = "idle" | "connecting" | "connected" | "reconnecting" | "closed";

export interface ConnectorHealth {
  venue: string;
  connection: ConnectionState;
  /** Last time the connector saw any message or successful poll, in ms. */
  lastActivityAt: number | null;
  /** Consecutive failed attempts since the last successful open. */
  consecutiveFailures: number;
  lastError: string | null;
}

export interface VenueConnector {
  readonly venue: string;
  readonly network: string;
  readonly capabilities: FeedCapabilities;

  start(): Promise<void>;
  stop(): Promise<void>;

  health(): ConnectorHealth;

  /** One-off read. Unsupported feeds return an observation with reason "unsupported". */
  snapshot<T>(instrumentId: string, feed: FeedName): Promise<Observation<T>>;

  /** Live updates. Unsupported feeds return { supported: false } without side effects. */
  subscribe(
    instrumentId: string,
    feed: FeedName,
    onObservation: (observation: Observation<unknown>) => void,
  ): SubscribeResult;

  /** Historical series. Unsupported feeds return an observation with reason "unsupported". */
  history<T>(instrumentId: string, feed: FeedName, query: HistoryQuery): Promise<Observation<T[]>>;

  /** Latest stored observation for one feed of one instrument, or null if never observed. */
  latest<T>(instrumentId: string, feed: FeedName): Observation<T> | null;

  /** Freshness of one feed, derived from its own observation and any invalidation. */
  feedHealth(instrumentId: string, feed: FeedName, nowMs: number): FeedHealth;
}

export type { FeedIdentity };
