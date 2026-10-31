# ARRAKIS private-test runbook

## Access model

ARRAKIS uses two separate credentials during the private test:

1. **Shared private-test password** — admits invited participants to the test environment. Configure it on the backend as `ARRAKIS_BETA_ACCESS_CODE` (the existing variable name is retained for deployment compatibility). Set `VITE_REQUIRE_BETA_ACCESS=true` in the frontend build so the password screen is enabled.
2. **Individual tester username and password** — identifies each participant and isolates their server-side simulated balances, positions, orders and fills. Each tester must create an account or sign in after entering the shared password.

Do not use the shared password as a tester's personal account password. Share it privately, separately from the public site URL. Never put it in source code, Git, frontend environment variables, or chat logs.

## Safety boundaries

- All trading remains simulated. `executionEnabled` must remain `false`.
- Public wallet and venue-account monitoring is read-only. Never request seed phrases or private keys.
- The configured Hyperliquid network controls read-only market/account data; it does not enable order execution.
- Do not invite participants who expect durable account history until the service uses persistent storage. The default free Render blueprint uses ephemeral `/tmp` storage.

## Before inviting the first participants

- Confirm frontend production build, backend typecheck and API smoke checks pass.
- Confirm `ARRAKIS_BETA_ACCESS_CODE` and a separate `ARRAKIS_ADMIN_API_KEY` are configured in the backend secret environment.
- Confirm `VITE_REQUIRE_BETA_ACCESS=true` and the correct `VITE_API_BASE_URL` are set for the frontend production build.
- Confirm CORS allows only the deployed frontend origin.
- Confirm `ARRAKIS_DATA_DIR` points to persistent storage if tester accounts must survive restarts.
- Verify `/health`, `/api/paper-engine/status` and `/api/market-data/health`.
- Test one new tester, a second isolated tester, logout/session revocation, wallet watchlist isolation, simulated order placement and restart recovery.
- Keep a private record of the invited usernames and the time of each test session; never record their passwords.

## Tester instructions

1. Open the private ARRAKIS test URL.
2. Enter the shared private-test password supplied by the ARRAKIS team.
3. Create an individual tester username and password, or sign in if already registered.
4. Use only the simulated USDC balance for paper trading.
5. Report unexpected balances, stuck orders, stale market data, incorrect fills, TP/SL behaviour or wallet-monitoring errors with the approximate time and affected venue.
6. Do not submit private keys, seed phrases or sensitive wallet credentials. Public wallet addresses may be added for read-only monitoring.
