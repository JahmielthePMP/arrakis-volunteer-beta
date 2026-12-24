// History-only perpetual venue connectors. They implement the VenueConnector
// contract. Historical candles are the only supported feed. Snapshot and
// subscribe are explicitly unsupported, and nothing here opens a socket or
// submits an order. Candle series are returned as observations and are not
// written into FeedStore: a series is not a per-feed latest value, so it does not
// fit FeedStore's ordering model.

import { ConnectorRegistry } from "./market-data/registry.js";
import type {
  ConnectorHealth,
  FeedCapabilities,
  FeedName,
  HistoryQuery,
  SubscribeResult,
  VenueConnector,
} from "./market-data/connector.js";
import {
  unavailableObservation,
  unsupportedObservation,
  type FeedHealth,
  type FeedIdentity,
  type Observation,
  type SourceMetadata,
} from "./market-data/observation.js";
import { HISTORICAL_KLINE_INTERVAL_MS, HISTORICAL_KLINES_MAX_REQUESTS } from "./historical-klines.js";
import {
  DYDX_MAX_CANDLES_PER_REQUEST,
  fetchDydxPerpCandles,
  fetchHyperliquidPerpCandles,
  HYPERLIQUID_MAX_CANDLES_PER_REQUEST,
  HYPERLIQUID_RETAINED_CANDLES,
  type FetchLike,
  type PerpCandleResult,
  type PerpNetwork,
} from "./venue-candle-fetch.js";
import { dydxResolutionFor, isHyperliquidInterval, type PerpCandle } from "./venue-candles.js";

export interface PerpHistoryResult {
  observation: Observation<PerpCandle[]>;
  rejectedRows: number;
  requests: number;
  /** True when the requested start fell before the venue's retained history and was clamped. */
  truncated: boolean;
  /** The start actually queried. Equals the requested start unless truncated. */
  effectiveStartTime: number;
}

export abstract class HistoryOnlyConnector implements VenueConnector {
  readonly capabilities: FeedCapabilities = {
    snapshot: new Set<FeedName>(),
    subscribe: new Set<FeedName>(),
    history: new Set<FeedName>(["candles"]),
  };

  private lastActivityAt: number | null = null;
  private consecutiveFailures = 0;
  private lastError: string | null = null;

  protected abstract readonly maxCandlesPerRequest: number;
  /** Most recent candles the venue retains per interval, or null when no cap is documented. */
  protected abstract readonly retainedCandles: number | null;

  constructor(
    readonly venue: string,
    readonly network: PerpNetwork,
    private readonly clock: () => number = () => Date.now(),
    protected readonly fetchImpl?: FetchLike,
  ) {}

  /** Whether this venue has a candle resolution for the interval. */
  abstract supportsInterval(interval: string): boolean;

  /** Venue market identifier for a normalized instrument, e.g. "BTC-PERP" to "BTC" or "BTC-USD". */
  abstract venueSymbolFor(instrumentId: string): string;

  protected abstract fetchCandles(
    venueSymbol: string,
    interval: string,
    startTime: number,
    endTime: number,
  ): Promise<PerpCandleResult>;

  /** Number of upstream requests a history call would make. Used to reject oversized ranges before any fetch. */
  requestCount(interval: string, startTime: number, endTime: number): number {
    const intervalMs = HISTORICAL_KLINE_INTERVAL_MS[interval];
    if (intervalMs === undefined) throw new Error(`Unsupported candle interval: ${interval}.`);
    return Math.ceil((endTime - startTime) / (this.maxCandlesPerRequest * intervalMs));
  }

  async start(): Promise<void> {
    // No socket to open. History is requested on demand.
  }

  async stop(): Promise<void> {
    // Nothing to close.
  }

  health(): ConnectorHealth {
    return {
      venue: this.venue,
      connection: "idle",
      lastActivityAt: this.lastActivityAt,
      consecutiveFailures: this.consecutiveFailures,
      lastError: this.lastError,
    };
  }

  async snapshot<T>(instrumentId: string, feed: FeedName): Promise<Observation<T>> {
    return unsupportedObservation<T>(this.identity(instrumentId, feed), this.meta("rest:snapshot", this.clock()));
  }

  subscribe(): SubscribeResult {
    return { supported: false, reason: "unsupported" };
  }

  latest<T>(): Observation<T> | null {
    return null;
  }

  feedHealth(): FeedHealth {
    return "unavailable";
  }

  async history<T>(instrumentId: string, feed: FeedName, query: HistoryQuery): Promise<Observation<T[]>> {
    const result = await this.historyDetailed(instrumentId, feed, query);
    return result.observation as unknown as Observation<T[]>;
  }

  /**
   * Historical candles with diagnostics: rejected-row count and request count.
   * Unsupported feeds or intervals return an explicit unsupported observation with
   * no request made. Upstream failures return an unavailable observation, never an
   * empty series.
   */
  async historyDetailed(instrumentId: string, feed: FeedName, query: HistoryQuery): Promise<PerpHistoryResult> {
    const identity = this.identity(instrumentId, feed);
    const interval = query.interval;
    if (feed !== "candles" || interval === null || !this.supportsInterval(interval)) {
      return { observation: unsupportedObservation(identity, this.meta("rest:candles", this.clock())), rejectedRows: 0, requests: 0, truncated: false, effectiveStartTime: query.startTime };
    }
    const { endTime } = query;
    if (!Number.isFinite(query.startTime) || !Number.isFinite(endTime) || endTime <= query.startTime) {
      throw new Error("Historical window must have a positive, finite duration.");
    }
    // Clamp to the venue's retained window and report it, rather than querying
    // history the venue does not hold.
    let startTime = query.startTime;
    let truncated = false;
    if (this.retainedCandles !== null) {
      // The retained window is measured back from the requested end, which tracks the
      // newest candles the caller asked for.
      const earliest = endTime - this.retainedCandles * HISTORICAL_KLINE_INTERVAL_MS[interval];
      if (startTime < earliest) {
        startTime = Math.min(earliest, endTime - 1);
        truncated = true;
      }
    }
    const requests = this.requestCount(interval, startTime, endTime);
    if (requests > HISTORICAL_KLINES_MAX_REQUESTS) {
      throw new Error(
        `Requested history needs ${requests} upstream requests; the limit is ${HISTORICAL_KLINES_MAX_REQUESTS}. Choose a coarser interval or a shorter range.`,
      );
    }

    try {
      const result = await this.fetchCandles(this.venueSymbolFor(instrumentId), interval, startTime, endTime);
      const receivedAt = this.clock();
      this.lastActivityAt = receivedAt;
      this.consecutiveFailures = 0;
      this.lastError = null;
      return {
        observation: {
          identity,
          value: result.candles,
          reason: "ok",
          meta: this.meta("rest:candles", receivedAt, this.venueSymbolFor(instrumentId)),
        },
        rejectedRows: result.rejectedRows,
        requests: result.requests,
        truncated,
        effectiveStartTime: startTime,
      };
    } catch (error) {
      this.consecutiveFailures += 1;
      this.lastError = error instanceof Error ? error.message : String(error);
      return {
        observation: unavailableObservation<PerpCandle[]>(identity, this.meta("rest:candles", this.clock()), "venue_unavailable"),
        rejectedRows: 0,
        requests: 0,
        truncated,
        effectiveStartTime: startTime,
      };
    }
  }

  private identity(instrumentId: string, feed: FeedName): FeedIdentity {
    return { venue: this.venue, network: this.network, instrumentId, feed };
  }

  private meta(source: string, receivedAt: number, venueSymbol = ""): SourceMetadata {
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
}

export class HyperliquidHistoryConnector extends HistoryOnlyConnector {
  protected readonly maxCandlesPerRequest = HYPERLIQUID_MAX_CANDLES_PER_REQUEST;
  // Hyperliquid's info-endpoint docs state: "Only the most recent 5000 candles are available."
  protected readonly retainedCandles = HYPERLIQUID_RETAINED_CANDLES;

  constructor(network: PerpNetwork, clock?: () => number, fetchImpl?: FetchLike) {
    super("hyperliquid", network, clock, fetchImpl);
  }

  supportsInterval(interval: string): boolean {
    return isHyperliquidInterval(interval);
  }

  venueSymbolFor(instrumentId: string): string {
    return instrumentId.replace(/-PERP$/, "");
  }

  protected fetchCandles(venueSymbol: string, interval: string, startTime: number, endTime: number) {
    return fetchHyperliquidPerpCandles({ coin: venueSymbol, interval, startTime, endTime, network: this.network, fetchImpl: this.fetchImpl });
  }
}

export class DydxHistoryConnector extends HistoryOnlyConnector {
  protected readonly maxCandlesPerRequest = DYDX_MAX_CANDLES_PER_REQUEST;
  // No retention cap is documented for dYdX candles, so none is enforced.
  protected readonly retainedCandles = null;

  constructor(network: PerpNetwork, clock?: () => number, fetchImpl?: FetchLike) {
    super("dydx", network, clock, fetchImpl);
  }

  supportsInterval(interval: string): boolean {
    return dydxResolutionFor(interval) !== null;
  }

  venueSymbolFor(instrumentId: string): string {
    return `${instrumentId.replace(/-PERP$/, "")}-USD`;
  }

  protected fetchCandles(venueSymbol: string, interval: string, startTime: number, endTime: number) {
    return fetchDydxPerpCandles({ ticker: venueSymbol, interval, startTime, endTime, network: this.network, fetchImpl: this.fetchImpl });
  }
}

/**
 * Registers the history-only connectors with explicit network identity. Hyperliquid
 * uses ARRAKIS_HYPERLIQUID_NETWORK, as the rest of the server does. dYdX is
 * registered on both networks; the API selects mainnet by default.
 */
export function createPerpHistoryRegistry(env: NodeJS.ProcessEnv = process.env): ConnectorRegistry {
  const registry = new ConnectorRegistry();
  const hyperliquidNetwork: PerpNetwork = env.ARRAKIS_HYPERLIQUID_NETWORK === "testnet" ? "testnet" : "mainnet";
  registry.register(new HyperliquidHistoryConnector(hyperliquidNetwork), true);
  registry.register(new DydxHistoryConnector("mainnet"), true);
  registry.register(new DydxHistoryConnector("testnet"), true);
  return registry;
}

export function findHistoryConnector(
  registry: ConnectorRegistry,
  venue: string,
  network: PerpNetwork,
): HistoryOnlyConnector | null {
  const match = registry.enabledConnectors().find((connector) => connector.venue === venue && connector.network === network);
  return match instanceof HistoryOnlyConnector ? match : null;
}
