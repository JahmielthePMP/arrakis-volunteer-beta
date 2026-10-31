# ARRAKIS private test deployment

This release deploys the existing sandbox-only trading interface as a static Vite site on Vercel and its read-only analysis/market API as an Express service on Render.

## What this private test is (and is not)

- Shared-private-test-password-gated individual tester accounts, server-side SQLite sandbox balances, positions, paper orders and fills.
- Read-only market/risk data, per-venue feed health, and the AI Analyst. Chain-wallet watchlists read native SOL/ETH balances; a separate Hyperliquid account watchlist reads public account positions and margin. There is no wallet signing, smart-contract settlement, or real-money order execution.
- Tester passwords are salted scrypt hashes; API sessions are opaque bearer tokens. This is suitable for a controlled private simulation cohort, not real-money account security.
- Durable tester history requires the optional paid Render persistent-disk blueprint (`render.persistent.yaml`) or a managed database. The default free blueprint still stores data under `/tmp/arrakis-data`, which is ephemeral.

## 1. Prepare the repository safely

1. Extract this project so `package.json`, `render.yaml`, `vercel.json`, `src/`, and `server/` are at the repository root (not nested inside another `perp-aggregator/` directory).
2. Never commit `.env`, any API key, private key, `server/data/`, SQLite database files, or any backup/log file containing secrets. The included `.gitignore` excludes the normal secret and runtime-data paths; review `git status` before committing.
3. Create an **empty private GitHub repository**.
4. In PowerShell, open a terminal in this extracted project folder, then run:

   ```powershell
   git init
   git add .
   git status
   git commit -m "Prepare ARRAKIS private test"
   git branch -M main
   git remote add origin https://github.com/YOUR-USERNAME/YOUR-REPOSITORY.git
   git push -u origin main
   ```

   Replace the remote URL with the repository URL shown by GitHub. Confirm `git status` does not list `.env`, databases, or keys before you commit. If Git prompts for authentication, follow GitHub's sign-in flow; never paste a personal access token into chat.

## 2. Deploy the backend to Render

1. Sign in to Render and choose **New → Blueprint** (sometimes labelled Infrastructure as Code), then connect the private GitHub repository.
2. Render reads `render.yaml` and creates the `arrakis-api` web service from the `server/` directory.
3. Provide these environment variables when prompted or in the service's **Environment** screen:
   - `GEMINI_API_KEY`: the Gemini key, added only in Render's secret environment-variable UI.
   - `ARRAKIS_ADMIN_API_KEY`: a separate strong secret for the admin tester-summary endpoint.
   - `ARRAKIS_HYPERLIQUID_NETWORK=testnet`: keeps the default paper venue on Hyperliquid testnet market data; no exchange order execution is enabled.
   - `PAPER_MATCH_INTERVAL_MS=5000`: background simulated order/TP-SL evaluation interval (2,000–60,000 ms).
   - Optional server-only `ARRAKIS_SOLANA_RPC_URL`, `ARRAKIS_ETHEREUM_RPC_URL`, `ARRAKIS_ARBITRUM_RPC_URL`, `ARRAKIS_BASE_RPC_URL` for read-only wallet balance RPCs. Never put RPC credentials in `VITE_*` variables.
   - `ARRAKIS_BETA_ACCESS_CODE`: a strong random private-test password to share privately with invited testers. The legacy variable name is retained for compatibility.
   - `CORS_ORIGINS`: set temporarily to `https://arrakis-sandbox.vercel.app`, then replace it with the exact real Vercel site origin after step 3. Use origins only (scheme + hostname), no path or trailing slash.
   - `ARRAKIS_AI_PROVIDER` should be `gemini`; `GEMINI_MODEL` defaults to `gemini-3.5-flash-lite` in the Blueprint.
4. A random code can be generated in PowerShell with:

   ```powershell
   [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
   ```

   Save it in a password manager and share it with volunteers separately from the public URL. Do not put it in GitHub, `vercel.json`, source files, or a `VITE_*` variable.
5. Wait for the deploy to finish, then open `https://YOUR-RENDER-SERVICE.onrender.com/health`. It should return JSON with `status: "ok"`.

The default service is on Render's free plan; expect cold starts after idle time. `/tmp/arrakis-data` is temporary, so tester accounts can be lost after restarts/redeploys. For durable tester accounts, replace the default blueprint spec with `render.persistent.yaml` (Render Starter + 1 GB persistent disk; charges apply) or migrate to managed PostgreSQL. Do not invite testers who expect durable history while using the free ephemeral filesystem.

## 3. Deploy the frontend to Vercel

1. In Vercel, choose **Add New → Project**, import the GitHub repository, and use the repository root as the project root.
2. Confirm the Vite framework settings: install `npm ci`, build `npm run build`, output directory `dist`.
3. Add these **environment variables** in Vercel (Production, and Preview only if you want preview deployments to require the same invite gate):
   - `VITE_API_BASE_URL=https://YOUR-RENDER-SERVICE.onrender.com`
   - `VITE_REQUIRE_BETA_ACCESS=true`
   - `VITE_PAPER_VENUE=hyperliquid` (paper venue adapter; still read-only)
4. Deploy. Copy the exact production origin from Vercel (for example `https://arrakis-sandbox.vercel.app`).
5. Return to Render → `arrakis-api` → Environment. Set `CORS_ORIGINS` to that exact origin, save, and redeploy. The frontend will need a new deployment only if you change its own Vercel environment variables.

`VITE_*` values are bundled into the browser application. Never place provider API keys, wallet secrets, or any confidential credential in them.

## 4. Invite and verify volunteer testers

1. Open the Vercel site in a private/incognito browser.
2. Enter the private test password, then create a tester username/password. Existing testers can sign in instead.
3. Confirm the tester account loads and market references appear.
4. Claim test funds, place a small paper market order, create a resting limit order, and verify the background matcher updates it without requiring account refresh. Exercise TP/SL with controlled test data before relying on the worker.
5. Add a public Solana/EVM address to the wallet watchlist and check native balance results. For Hyperliquid perp monitoring, add the account's public EVM address to the venue-account watchlist. Neither watchlist requests signing permissions.
6. Confirm a second tester account cannot see the first tester's balances, positions or orders.
7. Check the Render service logs for unexpected errors. The API's `/health` endpoint should remain available.
8. Admins can inspect aggregate tester activity with `GET /api/admin/testers`, the `X-ARRAKIS-ADMIN-KEY` header, and the private-test-password header when enabled. Keep both keys private; do not put either in Vercel or frontend code.
9. Send volunteers the Vercel URL and private test password separately.

The account API and admin summary exist, but there is no admin dashboard UI. Swap and paper trading activity are server-ledger-backed; the browser stores a display cache only. Legacy browser-local account history is not imported into the server account.

## 5. API smoke check

The included smoke test can also check the deployed API. In PowerShell:

```powershell
$env:ARRAKIS_API_BASE_URL = "https://YOUR-RENDER-SERVICE.onrender.com"
$env:ARRAKIS_BETA_ACCESS_CODE = "PASTE-YOUR-PRIVATE-TEST-PASSWORD-HERE"
npm run test:api
Remove-Item Env:ARRAKIS_API_BASE_URL
Remove-Item Env:ARRAKIS_BETA_ACCESS_CODE
```

This creates two smoke-test tester accounts (their records remain in SQLite) and checks identity/account isolation, faucet cooldown, session revocation, admin access rejection, market-data health endpoint shape and wallet-watchlist isolation/CRUD. Run it sparingly. It does not prove real exchange availability, verify the background matcher against deterministic replay books, prove AI answer quality, or verify persistence across a real host restart.

## Troubleshooting

- **CORS/network error in the browser:** set `CORS_ORIGINS` on Render to the exact Vercel origin, then redeploy.
- **“Private test password is not configured”:** set `ARRAKIS_BETA_ACCESS_CODE` in Render and redeploy.
- **AI not configured:** check `ARRAKIS_AI_PROVIDER=gemini` and `GEMINI_API_KEY` in Render; never put the key on Vercel.
- **Frontend tries localhost:** set `VITE_API_BASE_URL` in Vercel and redeploy because Vite embeds environment variables at build time.
- **First API request is slow:** Render free services may have a cold start after idle time.
