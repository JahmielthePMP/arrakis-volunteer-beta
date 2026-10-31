# ARRAKIS Simplified Release — Integration and Test Plan

## Product rule
The main interface has one trading mode: ARRAKIS server-authoritative paper trading. Venue adapters provide read-only market books for simulated fills. This release adds tester-isolated read-only public-wallet watchlists and native balance reads; it does not request signing permissions or submit venue orders.

## First install and build checks
From the project root, run:

```bash
npm install
npm run build
npm run typecheck:server
npm run test:api
```

## Manual trading checks
1. Claim demo funds; verify USDC, ETH, SOL and BNB balances update.
2. Place a market long and short; confirm simulated positions appear.
3. Place a limit order away from the current reference price; verify it stays pending.
4. Cancel a pending order; confirm reserved margin is released.
5. Close a position; verify balances and history update.
6. Test TP/SL behavior only in sandbox; verify the UI labels these as simulated triggers.
7. Execute a test-token swap; confirm conversion and fee accounting.
8. Reload the page and verify the server account, balances, positions and history rehydrate from the backend.
9. Open Intelligence; check backend status and ask an actual question. Confirm the answer uses bounded account context and never claims to submit trades.

## Interpretation limits
The public spot candles/tickers are reference data, not futures fills or guarantees of executable depth. API smoke checks are not trading tests. Never present this release as a real exchange or an on-chain testnet trading interface.

## Deferred integration
Live venue execution, wallet signing, custody and on-chain settlement remain out of scope. The current Hyperliquid adapter is read-only market data for paper execution.


## Background services and wallet watchlists

- Paper matching runs independently of tester UI polling at `PAPER_MATCH_INTERVAL_MS` (default 5 seconds). It checks open/partially-filled limits and TP/SL for each tester, using per-tester serialization and a SQLite transaction for ledger updates.
- `/api/paper-engine/status` exposes matcher interval and last-cycle diagnostics.
- `/api/market-data/health` reports per-adapter order-book request health and stale-data diagnostics. A bounded retry is attempted after a transport failure. This is not yet a persistent WebSocket feed supervisor.
- Venue risk assessment compares spread, top-five executable depth, estimated slippage, fees and data-quality flags. It refuses to rank venues across different network environments. Funding rates are not folded into execution-cost ranking until funding intervals are normalized.
- `/api/wallets/watchlist` manages public wallet addresses per tester; `/api/wallets/watchlist/balances` reads native SOL/ETH only. `/api/venue-accounts/watchlist` and `/states` track public Hyperliquid account margin, positions and unrealized PnL on the configured network. Token/NFT holdings, transaction history and dYdX account state need additional providers/adapters and are outside this first test batch.
