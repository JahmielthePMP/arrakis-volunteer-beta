# ARRAKIS mainnet-parity implementation status

## Implemented in this build

- Hyperliquid market-data endpoint is selected by `ARRAKIS_HYPERLIQUID_NETWORK`; mainnet is the default and testnet is explicit.
- Venue registry reports the same selected Hyperliquid network as the market-data adapter.
- dYdX order-book acquisition uses the official v4 WebSocket initial subscription snapshot. Its timestamp is represented as `stream_receipt`, not misrepresented as an exchange timestamp.
- Server-side paper-order endpoint uses the registered venue adapter, instrument listing, current order book, and shared top-five-level fill estimator.
- Paper orders persist in SQLite and expose a read endpoint. The ledger records partial fills, unfilled size, fee assumption, slippage, and modeled latency.
- Paper endpoints explicitly return `executionEnabled: false`; no wallet signing or live order submission exists.
- Existing risk comparison guardrails are retained: no preferred venue when the decision gate is not ready, and buy-outlay versus sell-proceeds semantics remain distinct.
- API smoke test now checks the paper-order ledger's mode and execution-disabled invariant.

## Not yet production-complete

- Only Hyperliquid and dYdX have active perpetual-market data adapters. Solana, Ethereum, Arbitrum, Base, and other venues are not implemented merely because they appear in the roadmap or chain directory.
- Hyperliquid mainnet/testnet are market-data profiles. This build does not provide a Hyperliquid testnet order-execution connector.
- dYdX stream receipt time is a proxy; it is not an exchange-stamped book timestamp. Cross-venue comparison must continue to treat this limitation as a data-quality concern.
- The paper-order ledger is server-side, but the existing browser sandbox balances/positions still use local browser storage. They are not yet reconciled to this ledger.
- Simulated latency is a configurable model, not measured venue latency. Queue position, maker fills, funding settlement, liquidation engine, margin portfolio netting, and realistic matching-engine rejection semantics require further work.
- No live wallet connection, signing, transfer, or order execution has been implemented. This is intentional for the test phase.
- Hosted deployment must attach persistent storage for `ARRAKIS_DATA_DIR`; the default local filesystem may be ephemeral.

## Validation

Run from the project root:

```bash
npm ci
npm run build
npm run typecheck:server
npm run server
# in another terminal
npm run test:api
```

Node.js 22.5+ is required for `node:sqlite` and the built-in WebSocket client. Build/typecheck could not be executed in the packaging environment because npm dependency installation timed out and the required packages were not cached. Do not treat this package as release-certified until the commands above pass in an environment with dependency access.
