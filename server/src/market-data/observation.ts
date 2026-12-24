// Normalized observation envelope. Every market-data value, from any venue or
// transport, is wrapped in one of these. Each observation carries its own full
// identity, so it can be attributed without the store. Freshness is a property
// of each observation, never of a snapshot, and cached reads never reset age.

export interface FeedIdentity {
  venue: string;
  network: string;
  /** Normalized instrument identifier, e.g. "BTC-PERP". */
  instrumentId: string;
  /** Feed name, e.g. "mark", "book", "trades", "oracle". */
  feed: string;
}

export type FreshnessBasis = "venue_time" | "receipt_time" | "slot";

export type ObservationReason =
  | "ok"
  | "venue_unavailable"
  | "feed_disconnected"
  | "unsupported"
  | "invalid_value"
  | "not_yet_observed";

export interface SourceMetadata {
  /** Venue-specific identifier, kept verbatim alongside normalized fields. */
  venueSymbol: string;
  /** Transport and channel the value came from, e.g. "ws:l2Book", "rpc:accountSubscribe". */
  source: string;
  /** Timestamp reported by the venue, in ms, when trusted. */
  sourceTimestamp: number | null;
  /** Local wall-clock time the value was received, in ms. Always present. */
  receivedAt: number;
  /** Monotonic sequence number from the feed, when the feed provides one. */
  sequence: number | null;
  /** Solana slot, when the value came from on-chain state. */
  slot: number | null;
  freshnessBasis: FreshnessBasis;
}

export interface Observation<T> {
  identity: FeedIdentity;
  /** Null when the value is unavailable; `reason` then says why. Never zero. */
  value: T | null;
  reason: ObservationReason;
  meta: SourceMetadata;
}

export type FeedHealth = "live" | "stale" | "unavailable";

/**
 * Age of an observation, from its receipt time. Cache reads do not change
 * `receivedAt`, so age keeps growing while a value sits in a cache.
 */
export function observationAgeMs(meta: SourceMetadata, nowMs: number): number | null {
  if (!Number.isFinite(meta.receivedAt) || !Number.isFinite(nowMs)) return null;
  return Math.max(0, nowMs - meta.receivedAt);
}

/**
 * Derives feed health from one observation alone. Store-level invalidation (a
 * disconnect) is layered on top by FeedStore. Unknown age is never "live", and a
 * null value is never "live".
 */
export function feedHealthOf<T>(
  observation: Observation<T>,
  nowMs: number,
  maxAgeMs: number,
): FeedHealth {
  if (observation.value === null) return "unavailable";
  const age = observationAgeMs(observation.meta, nowMs);
  if (age === null) return "stale";
  return age <= maxAgeMs ? "live" : "stale";
}

/** An observation whose value is absent. The reason explains why; the value is never zero. */
export function unavailableObservation<T>(
  identity: FeedIdentity,
  meta: SourceMetadata,
  reason: Exclude<ObservationReason, "ok">,
): Observation<T> {
  return { identity, value: null, reason, meta };
}

/** Explicit answer for an operation a connector does not support. Never a fabricated value. */
export function unsupportedObservation<T>(identity: FeedIdentity, meta: SourceMetadata): Observation<T> {
  return unavailableObservation<T>(identity, meta, "unsupported");
}
