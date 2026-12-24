# ARRAKIS Private Test

ARRAKIS is a multi-venue perpetual-trading terminal with an isolated paper-trading sandbox, live market data, risk analysis and a read-only AI Analyst. Sandbox balances, positions, paper orders and fills remain separate from live venue accounts. Live Solana venue actions are available only where the capability matrix marks them as supported and require explicit wallet approval. ARRAKIS does not store wallet private keys.

## Local development

- Install frontend dependencies: `npm ci`.
- Install backend dependencies: `npm --prefix server ci --include=dev`.
- Copy `server/.env.example` to `server/.env` and keep all secrets server-side.
- Start the frontend: `npm run dev`.
- Start the backend in another terminal: `npm run server`.
- Backend checks: `npm run typecheck:server` and `npm run test:api`.
- Production frontend build: `npm run build`.

Tester sign-in is required even in local development. In development, when no `ARRAKIS_BETA_ACCESS_CODE` is configured, testers can create accounts without the shared-password step.

## Solana perpetual venues

The terminal currently integrates Jupiter Perps, Phoenix Eternal, Velocity and Pacifica for BTC, ETH and SOL. Execution capabilities differ by venue: Jupiter supports wallet-signed market workflows, Phoenix supports wallet-signed isolated limit orders, Pacifica supports wallet-message-signed market/limit/stop workflows, and Velocity is market-data only.

Price sources remain distinct: Jupiter reference, Phoenix mark/trade, Velocity oracle and Pacifica mark. Binance is supplementary spot reference data only and is never substituted for perpetual candles.

See [Solana Venue Capabilities](./docs/solana-venue-capabilities.md) for supported order types, wallet requirements, data routes and current limitations. Trailing stops and TWAP are not currently exposed as executable controls.

## Backend configuration

### Beta access code (API admission barrier)

- Variable: `ARRAKIS_BETA_ACCESS_CODE` (server environment). Store it in `server/.env` locally or in the host's secret store. Never commit it.
- Request header: `X-ARRAKIS-BETA-CODE`. Every `/api/*` route requires this header to match the configured value, except `POST /api/beta/verify`, which the frontend uses to check the code.
- In production the server returns 503 for `/api/*` if the variable is unset, so the API cannot run open.
- In development, if the variable is unset, the header is not checked.
- The beta code is an admission barrier for the private test. It is not individual tester authentication. Each tester still signs in with their own username and password, and the server issues a bearer token (`Authorization: Bearer <token>`) that isolates their account. The beta code should not be used as a tester's password.

### Reference market data provider

- Variable: `ARRAKIS_REFERENCE_PROVIDER`. Default: `binance` (used when unset or empty).
- Supported values: `binance` only. Coinbase and Kraken are planned and are not implemented.
- Validation runs once at startup. An unsupported value stops the server with a configuration error.
- Startup validation makes no network request. A temporary outage of the upstream market-data provider does not prevent the server from starting.
- When the upstream provider fails at request time, `/api/reference/*` returns 502 with a generic message and no upstream detail. If a recent successful response is still inside its stale window, the server returns it with `status: "stale"` and a non-null `warning` field. Live responses always have `warning: null`.
- Cache TTLs: prices 5 s (stale window 30 s), order books 3 s (10 s), candles 60 s (300 s). The cache holds at most 500 entries. When it is full, the oldest-inserted entries are evicted first, and entries with an in-flight request are never evicted.
- This provider supplies supplementary spot reference data only. It is not a venue execution path and must never be substituted for a perpetual mark, oracle or venue candle series.

Run the reference provider tests with `npm --prefix server run test:paper`.

## Private test deployment

See [DEPLOYMENT-GUIDE.md](./DEPLOYMENT-GUIDE.md) and [PRIVATE-TEST-RUNBOOK.md](./PRIVATE-TEST-RUNBOOK.md). The frontend is prepared for Vercel; the Express API is prepared for Render. The private test uses a shared password plus individual tester credentials. Tester passwords are salted scrypt hashes and API sessions are opaque bearer tokens.

## Backend paper account

- `POST /api/testers/register` and `POST /api/testers/login` create/authenticate individual testers after the invite gate.
- `GET /api/tester/account` returns the authenticated tester's server account.
- `POST /api/tester/faucet` grants 5,000 test USDC once every 24 hours.
- `POST /api/simulation/orders` creates market or limit paper orders using venue order-book snapshots. Market and limit orders can be partially filled; resting limits are evaluated by an independent background matcher (default 5-second interval), not only when a tester refreshes their account.
- `GET /api/simulation/orders` returns only the authenticated tester's orders.
- `POST /api/simulation/orders/:orderId/cancel` cancels a resting limit order.
- `POST /api/simulation/positions/:positionId/close` closes an open paper position against the visible book.
- The background matcher evaluates pending/partially-filled limit orders and TP/SL positions for all tester accounts, serializes each tester's work against authenticated API requests, and commits order/account changes together.
- New paper orders are blocked when the order book is stale/unverifiable or configured pre-trade spread/slippage thresholds are exceeded (defaults: 20 bps spread and 10 bps slippage).
- `GET /api/market-data/health` reports the most recent order-book request health, latency, timestamp source and consecutive failures per venue adapter.
- `GET/POST/DELETE /api/wallets/watchlist` manages tester-isolated public wallet addresses. `GET /api/wallets/watchlist/balances` reads native SOL/ETH balances over public RPC endpoints or configured RPC overrides.
- `GET/POST/DELETE /api/venue-accounts/watchlist` manages tester-isolated Hyperliquid account addresses. `GET /api/venue-accounts/watchlist/states` reads margin, positions, unrealized PnL and liquidation references from the configured Hyperliquid network.
- `POST /api/tester/swap` simulates asset conversion using server-fetched public Binance reference prices.
- `GET /api/admin/testers` returns aggregate tester activity when called with `X-ARRAKIS-ADMIN-KEY`.

All paper activity remains simulated. The backend does not sign or submit exchange orders; `executionEnabled` remains `false`.

## Persistence and network mode

- Hyperliquid market data defaults to **testnet** in the supplied Render configurations. Set `ARRAKIS_HYPERLIQUID_NETWORK=testnet` explicitly in the backend environment. dYdX remains a mainnet read-only adapter and must not be treated as the same network as Hyperliquid testnet.
- SQLite stores tester identities, sessions, balances, positions, orders, fills and market/risk history. `ARRAKIS_DATA_DIR` must point to durable storage for account history to survive host restarts.
- The default free Render blueprint uses `/tmp/arrakis-data`, which is ephemeral. `render.persistent.yaml` is an optional Render Starter + persistent-disk blueprint and may incur charges. Do not deploy it without accepting those costs.
- SQLite on one persistent disk is a single-instance arrangement. Move to managed PostgreSQL before horizontal scaling.
- dYdX book freshness uses stream receipt time as a proxy, not an exchange-provided timestamp. The risk gate must retain that warning.

## Known limitations

- The paper matcher is a single-process, interval-based simulator, not an exchange-grade matching engine. It uses fresh top-five snapshots, a default 5-second interval and sequential per-tester processing; it is not guaranteed low-latency or continuously available across restarts. Configure `PAPER_MATCH_INTERVAL_MS` between 2,000 and 60,000 ms.
- Chain-wallet tracking currently covers native SOL/ETH balances only. SPL/ERC-20 tokens, NFTs and transaction history require indexed data providers. Perp-account tracking currently supports public Hyperliquid account state only; dYdX account state and other venues are not yet integrated.
- Market-data health reflects each adapter's latest order-book request; it is not an always-on WebSocket monitor. dYdX timestamp remains stream-receipt based and cannot prove exchange snapshot age.
- Resting limit orders support partial fills, but only against the latest visible top-five book levels; no queue-position or hidden-liquidity model exists.
- Swap, paper orders, positions and fills are server-ledger-backed. The browser keeps a local display cache only; legacy browser-local account history is not imported automatically.
- Admin visibility is an API endpoint, not a dedicated dashboard.
- The chart is an initial analysis toolkit, not TradingView parity. See `RELEASE-STATUS.md` for the current implementation and remaining release gates.
- Changing `ARRAKIS_HYPERLIQUID_NETWORK` to mainnet only changes the read-only market-data source. It does not enable live execution. Mainnet trading still requires separate authenticated execution adapters, wallet authorization, order reconciliation, security review and explicit launch approval.
