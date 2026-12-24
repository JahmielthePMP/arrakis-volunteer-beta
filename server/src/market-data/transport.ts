// Fake transport and connection lifecycle. The transport is injected, so tests
// can drive connects, disconnects, messages and failures without any network
// access. Nothing here opens a socket or signs anything.

import type { ConnectionState, ConnectorHealth } from "./connector.js";

export type TransportEvent =
  | { kind: "open" }
  | { kind: "message"; payload: unknown }
  | { kind: "close"; reason: string };

export interface FeedTransport {
  connect(onEvent: (event: TransportEvent, nowMs: number) => void): Promise<void>;
  close(): Promise<void>;
}

/**
 * Deterministic fake transport. Tests push events with `emit` and can refuse
 * connects. The clock is injected, so event timestamps are exact and repeatable.
 */
export class FakeTransport implements FeedTransport {
  private handler: ((event: TransportEvent, nowMs: number) => void) | null = null;
  public connectAttempts = 0;
  public failNextConnects = 0;
  public closed = false;

  constructor(private readonly clock: () => number = () => 0) {}

  /**
   * Registers the handler. The handler receives each event with the injected
   * clock's time at the moment of delivery.
   */
  async connect(onEvent: (event: TransportEvent, nowMs: number) => void): Promise<void> {
    this.connectAttempts += 1;
    if (this.failNextConnects > 0) {
      this.failNextConnects -= 1;
      throw new Error("fake connect refused");
    }
    this.handler = onEvent;
    this.closed = false;
    onEvent({ kind: "open" }, this.clock());
  }

  async close(): Promise<void> {
    this.closed = true;
    this.handler = null;
  }

  /** Delivers an event through the registered handler, stamped with the injected clock. */
  emit(event: TransportEvent): void {
    this.handler?.(event, this.clock());
  }
}

export interface BackoffPolicy {
  initialMs: number;
  maxMs: number;
  /** Consecutive connect failures before the connector gives up until restarted. */
  maxAttempts: number;
}

export const DEFAULT_BACKOFF: BackoffPolicy = { initialMs: 500, maxMs: 30_000, maxAttempts: 10 };

/** Exponential backoff delay for the given consecutive failure count (1-based). */
export function backoffDelayMs(failures: number, policy: BackoffPolicy = DEFAULT_BACKOFF): number {
  const exponent = Math.max(0, failures - 1);
  return Math.min(policy.maxMs, policy.initialMs * 2 ** exponent);
}

/**
 * Connection state for one connector. Pure state machine with no timers. Tests
 * step it explicitly, or drive it through `handleTransportEvent`.
 */
export class ConnectionTracker {
  private state: ConnectionState = "idle";
  private failures = 0;
  private lastActivity: number | null = null;
  private lastError: string | null = null;

  constructor(
    private readonly venue: string,
    private readonly policy: BackoffPolicy = DEFAULT_BACKOFF,
  ) {}

  onConnecting(): void {
    this.state = this.failures === 0 ? "connecting" : "reconnecting";
  }

  /** A successful open: the connection is live and the failure count resets. */
  onOpen(nowMs: number): void {
    this.state = "connected";
    this.failures = 0;
    this.lastActivity = nowMs;
    this.lastError = null;
  }

  onActivity(nowMs: number): void {
    this.lastActivity = nowMs;
  }

  /** A connection dropped after it was open. Failures are not incremented; the next attempt decides. */
  onDisconnect(reason: string): void {
    this.state = "reconnecting";
    this.lastError = reason;
  }

  /** Records a failed connect attempt. Returns the delay before the next attempt, or null when exhausted. */
  onFailure(reason: string): number | null {
    this.failures += 1;
    this.lastError = reason;
    if (this.failures >= this.policy.maxAttempts) {
      this.state = "closed";
      return null;
    }
    this.state = "reconnecting";
    return backoffDelayMs(this.failures, this.policy);
  }

  onStopped(): void {
    this.state = "closed";
  }

  health(): ConnectorHealth {
    return {
      venue: this.venue,
      connection: this.state,
      lastActivityAt: this.lastActivity,
      consecutiveFailures: this.failures,
      lastError: this.lastError,
    };
  }
}

/**
 * Applies one transport event to the tracker. Open records a connection and
 * resets failures. Message records activity. Close records a disconnect. The
 * caller is responsible for invalidating the feeds on close.
 */
export function handleTransportEvent(
  tracker: ConnectionTracker,
  event: TransportEvent,
  nowMs: number,
): void {
  switch (event.kind) {
    case "open":
      tracker.onOpen(nowMs);
      return;
    case "message":
      tracker.onActivity(nowMs);
      return;
    case "close":
      tracker.onDisconnect(event.reason);
      return;
  }
}
