// Registry of enabled connectors. Only registered venues run, and a venue whose
// connector fails does not affect the others. Venues are disabled unless
// explicitly enabled, and no execution path exists here.

import type { VenueConnector } from "./connector.js";

export class ConnectorRegistry {
  private readonly connectors = new Map<string, { connector: VenueConnector; enabled: boolean }>();

  register(connector: VenueConnector, enabled: boolean): void {
    const id = `${connector.venue}:${connector.network}`;
    if (this.connectors.has(id)) {
      throw new Error(`Connector already registered: ${id}`);
    }
    this.connectors.set(id, { connector, enabled });
  }

  setEnabled(venue: string, network: string, enabled: boolean): void {
    const entry = this.connectors.get(`${venue}:${network}`);
    if (!entry) throw new Error(`Unknown connector: ${venue}:${network}`);
    entry.enabled = enabled;
  }

  enabledConnectors(): VenueConnector[] {
    return [...this.connectors.values()].filter((entry) => entry.enabled).map((entry) => entry.connector);
  }

  /**
   * Starts every enabled connector. A failure in one is recorded and does not
   * stop the others; the failures are returned so callers can report them.
   */
  async startAll(): Promise<Array<{ id: string; error: string }>> {
    const failures: Array<{ id: string; error: string }> = [];
    await Promise.all(
      this.enabledConnectors().map(async (connector) => {
        try {
          await connector.start();
        } catch (error) {
          failures.push({
            id: `${connector.venue}:${connector.network}`,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }),
    );
    return failures;
  }

  async stopAll(): Promise<void> {
    await Promise.all(this.enabledConnectors().map((connector) => connector.stop()));
  }
}
