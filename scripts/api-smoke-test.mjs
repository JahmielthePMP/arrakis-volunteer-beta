import { randomBytes } from "node:crypto";

const baseUrl = (process.env.ARRAKIS_API_BASE_URL || "http://127.0.0.1:3001").replace(/\/$/, "");
const betaCode = process.env.ARRAKIS_BETA_ACCESS_CODE || "";
const baseHeaders = { ...(betaCode ? { "X-ARRAKIS-BETA-CODE": betaCode } : {}) };
const username = `smoke_${randomBytes(5).toString("hex")}`;
const password = `Smoke-${randomBytes(12).toString("hex")}!`;
const secondUsername = `smoke2_${randomBytes(5).toString("hex")}`;
let testerToken = "";
let secondTesterToken = "";
let failed = 0;

async function request(path, options = {}) {
  const { auth = true, ...fetchOptions } = options;
  const headers = { ...baseHeaders, ...(fetchOptions.headers || {}) };
  if (testerToken && auth) headers.Authorization = `Bearer ${testerToken}`;
  return fetch(`${baseUrl}${path}`, { ...fetchOptions, headers, signal: AbortSignal.timeout(15000) });
}

try {
  if (betaCode) {
    const wrongPasswordResponse = await fetch(`${baseUrl}/api/beta/verify`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: `wrong-${randomBytes(8).toString("hex")}` }),
      signal: AbortSignal.timeout(15000),
    });
    if (wrongPasswordResponse.status !== 401) throw new Error(`Incorrect private-test password should return 401, got HTTP ${wrongPasswordResponse.status}.`);
    const validPasswordResponse = await fetch(`${baseUrl}/api/beta/verify`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: betaCode }), signal: AbortSignal.timeout(15000),
    });
    const validPasswordPayload = await validPasswordResponse.json().catch(() => null);
    if (!validPasswordResponse.ok || validPasswordPayload?.verified !== true) throw new Error("Configured private-test password was not accepted.");
    console.log("PASS shared private-test password gate");
  }
  const unauthenticated = await request("/api/tester/account", { auth: false });
  if (unauthenticated.status !== 401) throw new Error(`Unauthenticated account request should return 401, got HTTP ${unauthenticated.status}.`);
  console.log("PASS tester account rejects unauthenticated access");
  const response = await request("/api/testers/register", {
    method: "POST", auth: false,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.token) throw new Error(`Tester registration failed (HTTP ${response.status}): ${payload?.error || "invalid response"}`);
  testerToken = payload.token;
  const loginResponse = await request("/api/testers/login", {
    method: "POST", auth: false,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const loginPayload = await loginResponse.json().catch(() => null);
  if (!loginResponse.ok || !loginPayload?.token) throw new Error(`Tester login failed (HTTP ${loginResponse.status}).`);
  testerToken = loginPayload.token;
  const secondResponse = await request("/api/testers/register", {
    method: "POST", auth: false,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: secondUsername, password: `Smoke-${randomBytes(12).toString("hex")}!` }),
  });
  const secondPayload = await secondResponse.json().catch(() => null);
  if (!secondResponse.ok || !secondPayload?.token) throw new Error(`Second tester registration failed (HTTP ${secondResponse.status}).`);
  secondTesterToken = secondPayload.token;
  testerToken = secondTesterToken;
  const faucetResponse = await request("/api/tester/faucet", { method: "POST" });
  if (!faucetResponse.ok) throw new Error(`Tester faucet failed (HTTP ${faucetResponse.status}).`);
  const faucetCooldownResponse = await request("/api/tester/faucet", { method: "POST" });
  if (faucetCooldownResponse.status !== 429) throw new Error(`Faucet cooldown should return 429, got HTTP ${faucetCooldownResponse.status}.`);
  console.log("PASS server faucet cooldown");
  testerToken = loginPayload.token;
  const firstAccountResponse = await request("/api/tester/account");
  const firstAccountPayload = await firstAccountResponse.json().catch(() => null);
  if (!firstAccountResponse.ok || firstAccountPayload?.account?.balances?.USDC !== 5000) throw new Error("Tester account isolation failed: second tester's faucet changed the first tester's balance.");
  console.log("PASS tester registration/login and isolated server accounts");
  const watchlistAdd = await request("/api/wallets/watchlist", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chain: "solana", address: "11111111111111111111111111111111", label: "Smoke wallet" }) });
  const watchlistPayload = await watchlistAdd.json().catch(() => null);
  if (watchlistAdd.status !== 201 || !watchlistPayload?.wallet?.id || watchlistPayload?.signingEnabled !== false) throw new Error(`Read-only wallet watchlist add failed (HTTP ${watchlistAdd.status}).`);
  const watchlistRead = await request("/api/wallets/watchlist");
  const watchlistReadPayload = await watchlistRead.json().catch(() => null);
  if (!watchlistRead.ok || !watchlistReadPayload?.wallets?.some((wallet) => wallet.id === watchlistPayload.wallet.id)) throw new Error("Wallet watchlist did not persist for the tester.");
  const watchlistDelete = await request(`/api/wallets/watchlist/${watchlistPayload.wallet.id}`, { method: "DELETE" });
  if (!watchlistDelete.ok) throw new Error("Wallet watchlist delete failed.");
  const venueAccountAdd = await request("/api/venue-accounts/watchlist", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ venue: "hyperliquid", address: "0x0000000000000000000000000000000000000001", label: "Smoke perp account" }) });
  const venueAccountPayload = await venueAccountAdd.json().catch(() => null);
  if (venueAccountAdd.status !== 201 || !venueAccountPayload?.account?.id || venueAccountPayload?.signingEnabled !== false) throw new Error(`Read-only venue account watchlist add failed (HTTP ${venueAccountAdd.status}).`);
  const venueAccountRead = await request("/api/venue-accounts/watchlist");
  const venueAccountReadPayload = await venueAccountRead.json().catch(() => null);
  if (!venueAccountRead.ok || !venueAccountReadPayload?.accounts?.some((account) => account.id === venueAccountPayload.account.id)) throw new Error("Venue account watchlist did not persist for the tester.");
  const venueAccountDelete = await request(`/api/venue-accounts/watchlist/${venueAccountPayload.account.id}`, { method: "DELETE" });
  if (!venueAccountDelete.ok) throw new Error("Venue account watchlist delete failed.");
  console.log("PASS tester-isolated public-wallet and Hyperliquid account watchlists");
  const adminResponse = await request("/api/admin/testers", { auth: false });
  if (![401, 503].includes(adminResponse.status)) throw new Error(`Admin endpoint should reject missing admin credentials, got HTTP ${adminResponse.status}.`);
  console.log("PASS admin endpoint rejects unauthenticated access");
  testerToken = secondPayload.token;
  const logoutResponse = await request("/api/testers/logout", { method: "POST" });
  if (!logoutResponse.ok) throw new Error(`Tester logout failed (HTTP ${logoutResponse.status}).`);
  const revokedResponse = await request("/api/testers/me");
  if (revokedResponse.status !== 401) throw new Error(`Logged-out tester token should return 401, got HTTP ${revokedResponse.status}.`);
  console.log("PASS tester session revocation");
  testerToken = loginPayload.token;
} catch (error) {
  console.error(`FAIL tester registration: ${error instanceof Error ? error.message : "request failed"}`);
  process.exit(1);
}

const checks = [
  { name: "health endpoint", path: "/health", auth: false, validate: (payload) => payload?.status === "ok" && payload?.service === "arrakis-api" },
  { name: "venue registry", path: "/api/venues", validate: (payload) => Array.isArray(payload?.venues) && payload.venues.length > 0 && payload.executionEnabled === false },
  { name: "market-data health endpoint", path: "/api/market-data/health", auth: false, validate: (payload) => Array.isArray(payload?.feeds) && payload.totalFeeds === payload.feeds.length && payload.executionEnabled === false },
  { name: "paper engine status endpoint", path: "/api/paper-engine/status", auth: false, validate: (payload) => payload?.mode === "paper" && payload?.intervalMs >= 2000 && payload.executionEnabled === false },
  { name: "multi-venue market catalogue", path: "/api/markets?venue=all", validate: (payload) => Array.isArray(payload?.markets) && payload.markets.length > 0 && payload.markets.every((market) => ["mainnet", "testnet"].includes(market.network)) },
  { name: "route assessment", path: "/api/routes?symbol=SOL", validate: (payload) => payload?.executionEnabled === false && payload?.recommendation === null && Array.isArray(payload?.candidates) },
  { name: "risk assessment", path: "/api/risk-assessment", method: "POST", body: { symbol: "SOL", side: "buy", size: 1, assumedFeeBps: 5, maxSpreadBps: 20, maxSlippageBps: 10, maxOrderSize: 100 }, validate: (payload) => payload?.executionEnabled === false && Array.isArray(payload?.venues) && payload?.comparison && typeof payload.comparison.decisionReady === "boolean" },
  { name: "AI status endpoint", path: "/api/assistant/status", validate: (payload) => typeof payload?.configured === "boolean" && Array.isArray(payload?.tools) && payload?.executionEnabled === false },
  { name: "tester account persistence", path: "/api/tester/account", validate: (payload) => payload?.persistence === "server" && payload?.account?.balances?.USDC >= 5000 && Array.isArray(payload?.account?.positions) },
  { name: "tester-scoped paper order ledger", path: "/api/simulation/orders", validate: (payload) => payload?.mode === "paper" && payload?.persistence === "server" && payload?.executionEnabled === false && Array.isArray(payload?.orders) },
  { name: "tester identity endpoint", path: "/api/testers/me", validate: (payload) => payload?.tester?.username === username },
];

for (const check of checks) {
  try {
    const response = await request(check.path, {
      method: check.method || "GET",
      headers: check.body ? { "Content-Type": "application/json" } : undefined,
      body: check.body ? JSON.stringify(check.body) : undefined,
      auth: check.auth !== false,
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !check.validate(payload)) {
      failed += 1;
      console.error(`FAIL ${check.name}: HTTP ${response.status}`);
    } else console.log(`PASS ${check.name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${check.name}: ${error instanceof Error ? error.message : "request failed"}`);
  }
}

if (failed) {
  console.error(`\n${failed} check(s) failed. Start the ARRAKIS backend with npm run server and inspect the first failing endpoint.`);
  process.exitCode = 1;
} else console.log("\nARRAKIS backend smoke checks passed. All paper activity remains simulated; no venue orders are submitted.");
