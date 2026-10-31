# ARRAKIS — backend batch status

## Implemented in this batch

- Individual tester registration and sign-in behind the shared private-test password.
- Passwords stored as salted scrypt hashes; opaque bearer sessions stored as SHA-256 token hashes with 30-day expiry and logout revocation.
- Per-tester server-side sandbox accounts in SQLite, isolated from other testers.
- Server-issued USDC test faucet with a 24-hour cooldown.
- Authenticated, tester-scoped paper order history and account reads.
- Market paper orders use venue order-book snapshots and the shared fill estimator; fills update the server account and ledger in a SQLite transaction.
- Resting limit orders reserve margin and estimated fees; the background matcher checks fresh venue books, supports partial fills and allows cancellation of the remaining quantity.
- Server-side manual position close and background TP/SL checks use fresh market-book liquidity and freshness gates. Manual and automatic closes now share an isolated-margin loss cap that includes the closing fee.
- Admin-only tester summary endpoint protected by `ARRAKIS_ADMIN_API_KEY`.
- Frontend private-test flow now requires a tester account after the shared private-test password, hydrates/polls the server account, and routes market/limit orders, cancels, closes and faucet claims through the backend.
- Live venue execution, signing and custody remain disabled. Every trading response preserves `executionEnabled: false`.

## Persistence deployment requirement

The SQLite database stores tester identities, sessions, account balances, positions, orders, fills, and existing market/risk history. SQLite persistence is only durable if `ARRAKIS_DATA_DIR` points to persistent storage.

- `render.yaml` remains the existing free-plan configuration and uses `/tmp/arrakis-data`; this is ephemeral and **not suitable for durable tester accounts**.
- `render.persistent.yaml` is an optional Render Starter + 1 GB persistent-disk blueprint. It mounts `/var/data` and stores the DB under `/var/data/arrakis-data`. It may incur Render charges; do not deploy it without accepting the current plan and disk pricing.
- For a multi-instance production service, migrate SQLite to managed PostgreSQL before scaling horizontally. SQLite on a single persistent disk is a single-instance arrangement.

## Environment variables

Backend:

- `ARRAKIS_BETA_ACCESS_CODE` — required in production; private-test password shared separately with testers.
- `ARRAKIS_ADMIN_API_KEY` — strong private key for `GET /api/admin/testers`.
- `ARRAKIS_DATA_DIR` — durable mounted directory in production; use `/var/data/arrakis-data` with `render.persistent.yaml`.
- `CORS_ORIGINS` — exact deployed frontend origin(s).
- `ARRAKIS_HYPERLIQUID_NETWORK` — `testnet` or `mainnet`; this selects the market-data environment, not execution.
- AI provider keys remain backend-only.

Frontend build:

- `VITE_API_BASE_URL` — deployed API origin.
- `VITE_REQUIRE_BETA_ACCESS=true` — enables the shared-password step; individual tester authentication is always required.
- `VITE_PAPER_VENUE=hyperliquid` — default venue for paper orders. The venue adapter is read-only.

## Known limitations / next engineering pass

- An independent single-process paper matcher evaluates all tester accounts on a configurable interval (default 5 seconds), supports partial resting-limit fills, and evaluates TP/SL without requiring the tester UI to be open. It is a simulation worker, not an exchange-grade low-latency service.
- Per-venue market-data health is exposed at `/api/market-data/health`; it tracks the latest request status, latency, timestamp source and failures. It is request-driven rather than an always-on WebSocket monitor.
- Tester-isolated read-only chain-wallet watchlists and native SOL/ETH balance reads are available through `/api/wallets/watchlist` and `/api/wallets/watchlist/balances`. A separate Hyperliquid account watchlist reads account margin, positions and unrealized PnL from the configured network. SPL/ERC-20 holdings, NFTs, wallet transaction history and dYdX account state are not yet supported.
- Market and limit paper orders can be partially filled against the adapter's visible top-five book levels. Pre-trade order placement rejects stale/unverifiable books and applies configurable spread/slippage gates (20/10 bps defaults). The estimate is not a guarantee of real venue fills.
- The background matcher is interval-driven and runs while the API process is alive. It is not a continuously available execution daemon and does not run when the host sleeps or restarts.
- Swaps now use the authenticated `/api/tester/swap` endpoint and update the server account ledger. The browser stores only a display cache; legacy browser-local sandbox history is not automatically imported into a tester account.
- dYdX book freshness remains a stream-receipt proxy, not a verified venue timestamp. The risk engine must retain that warning.
- Authenticated tester API requests are serialized per account to prevent concurrent browser polls/actions from overwriting one another's balance and position snapshots.
- Admin summary is an API endpoint; there is no admin dashboard UI.
- The free Render configuration is ephemeral. Durable account storage requires the optional paid persistent-disk configuration or a managed database.
- No live venue execution adapter, wallet signing, custody, deposits, withdrawals, or real-money order submission is implemented. Changing a market-data network setting does not switch the paper executor to mainnet.

## Private-test access

- The access screen is labelled ARRAKIS PRIVATE TEST and asks for the shared private-test password first.
- Individual tester username/password authentication remains as the second layer, preserving account isolation.
- The backend environment variable `ARRAKIS_BETA_ACCESS_CODE` and existing API header remain unchanged for deployment compatibility.
- See `PRIVATE-TEST-RUNBOOK.md` for operator and tester instructions.

## Verification

This package includes a consolidated API smoke test covering tester registration/login, account isolation, faucet cooldown, session revocation, wallet watchlist CRUD/isolation, paper-engine status, market-data health, venues, markets, route/risk and AI status. The smoke test creates tester records that remain in SQLite. Run the production build, backend typecheck and smoke test after installing dependencies. A successful local run does not prove persistent-disk behavior on the deployed host; verify after deployment and restart.

Do not invite testers until the build/typecheck/smoke test pass and the deployment uses durable storage if tester history must survive restarts.
