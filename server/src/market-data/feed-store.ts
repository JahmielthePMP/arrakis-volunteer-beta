// Per-feed observation store. Keeps the latest observation for each feed and
// reports freshness per feed.
//
// Ordering uses one domain per comparison and never mixes them:
//   1. sequence numbers, when both observations carry one;
//   2. Solana slots, when both carry one;
//   3. receipt time otherwise.
// Equal values in the chosen domain are not "older", so duplicate replays are
// stored rather than dropped.
//
// Disconnects invalidate the feeds of one venue and network at the moment of
// disconnect. An invalidated feed is stale regardless of age. It recovers only
// when a valid, non-null observation received at or after the disconnect arrives.
// That observation starts a new ordering baseline, because a reconnect may restart
// sequence numbering. Observations received before the disconnect are rejected,
// and a null observation received after it keeps the feed invalidated.

import {
  feedHealthOf,
  type FeedHealth,
  type FeedIdentity,
  type Observation,
} from "./observation.js";

export function feedKeyString(identity: FeedIdentity): string {
  return `${identity.venue}|${identity.network}|${identity.instrumentId}|${identity.feed}`;
}

export type WriteOutcome =
  | "stored"
  | "ignored_older"
  | "rejected_before_disconnect";

interface Entry {
  observation: Observation<unknown>;
  invalidated: boolean;
  /** Receipt time of the disconnect that invalidated this entry, in ms. */
  invalidatedAt: number | null;
}

export class FeedStore {
  private readonly entries = new Map<string, Entry>();

  put<T>(observation: Observation<T>): WriteOutcome {
    const id = feedKeyString(observation.identity);
    const current = this.entries.get(id);

    if (current && current.invalidated && current.invalidatedAt !== null) {
      const invalidatedAt = current.invalidatedAt;
      // Anything received before the disconnect, or with an unknown receipt time,
      // cannot revive the feed. The comparison is written so NaN is rejected.
      if (!(observation.meta.receivedAt >= invalidatedAt)) {
        return "rejected_before_disconnect";
      }
      // A null observation after the disconnect is recorded but does not clear
      // invalidation: the feed still has no valid value.
      if (observation.value === null) {
        this.entries.set(id, {
          observation: observation as Observation<unknown>,
          invalidated: true,
          invalidatedAt,
        });
        return "stored";
      }
      // First valid observation since the disconnect: new connection, new baseline.
      this.entries.set(id, {
        observation: observation as Observation<unknown>,
        invalidated: false,
        invalidatedAt: null,
      });
      return "stored";
    }

    if (current && isOlder(observation, current.observation)) return "ignored_older";

    this.entries.set(id, {
      observation: observation as Observation<unknown>,
      invalidated: false,
      invalidatedAt: null,
    });
    return "stored";
  }

  get<T>(identity: FeedIdentity): Observation<T> | null {
    const entry = this.entries.get(feedKeyString(identity));
    return entry ? (entry.observation as Observation<T>) : null;
  }

  /**
   * Feed health. A feed never written, or whose value is null, is unavailable.
   * A feed invalidated by a disconnect is stale immediately, whatever its age.
   * Otherwise health comes from the observation's own age.
   */
  health(identity: FeedIdentity, nowMs: number, maxAgeMs: number): FeedHealth {
    const entry = this.entries.get(feedKeyString(identity));
    if (!entry) return "unavailable";
    if (entry.observation.value === null) return "unavailable";
    if (entry.invalidated) return "stale";
    return feedHealthOf(entry.observation, nowMs, maxAgeMs);
  }

  /**
   * Invalidates the feeds of exactly one venue and network at the moment of
   * disconnect. Other networks of the same venue, and other venues, are not
   * affected. Returns the number of feeds invalidated.
   */
  invalidateVenueNetwork(venue: string, network: string, atMs: number): number {
    let count = 0;
    for (const entry of this.entries.values()) {
      const { identity } = entry.observation;
      if (identity.venue !== venue || identity.network !== network) continue;
      entry.invalidated = true;
      entry.invalidatedAt = atMs;
      count += 1;
    }
    return count;
  }

  /** Removes the feeds of exactly one venue and network. */
  clearVenueNetwork(venue: string, network: string): number {
    let removed = 0;
    for (const [id, entry] of this.entries) {
      const { identity } = entry.observation;
      if (identity.venue === venue && identity.network === network) {
        this.entries.delete(id);
        removed += 1;
      }
    }
    return removed;
  }
}

// Chooses the ordering domain for a comparison. Domains are never mixed:
// a sequence is compared only with a sequence, a slot only with a slot.
function isOlder(candidate: Observation<unknown>, current: Observation<unknown>): boolean {
  const a = candidate.meta;
  const b = current.meta;
  if (a.sequence !== null && b.sequence !== null) {
    return a.sequence < b.sequence;
  }
  if (a.slot !== null && b.slot !== null) {
    return a.slot < b.slot;
  }
  return a.receivedAt < b.receivedAt;
}
