# Solana Perpetual Venue Capabilities

ARRAKIS keeps each venue's market data and execution semantics separate. A price from one venue is never silently substituted for another venue's mark, oracle, or fill price.

## Current venue coverage

| Venue | Market data | Order book | Recent trades | Historical candles | Wallet execution |
| --- | --- | --- | --- | --- | --- |
| Jupiter Perps | Reference price, funding, OI, pool liquidity | Pool-based liquidity; not a central limit book | Venue data | Not currently exposed in the shared chart | Market orders, attached TP/SL, reduce-only close |
| Phoenix Eternal | Mark/trade price, funding and market metadata | Live L2 | Trade history and fills | Mark/trade candles | Isolated limit and post-only orders, attached TP/SL |
| Velocity | Oracle price, funding, OI and volume | Live DLOB L2, with REST snapshot fallback | Recent fills | Oracle candles | Read-only |
| Pacifica | Mark/oracle price, funding, OI, volume and market specs | Live book, with REST snapshot fallback | Live trades and REST history | Mark and trade candles | Market, limit, stop-market and stop-limit; cancel; position TP/SL; leverage and margin-mode settings |

The current market discovery whitelist is BTC, ETH and SOL. It deliberately excludes meme assets and unreviewed high-volatility listings.

## Execution and wallet requirements

- **Jupiter Perps:** Wallet Standard solana:signAndSendTransaction is required for signed Solana transactions.
- **Phoenix Eternal:** Wallet Standard solana:signAndSendTransaction is required. The current ARRAKIS ticket builds isolated limit-order instructions. Account state, open orders, fills, margin and liquidation information are read. Standard order cancellation is not exposed in ARRAKIS yet.
- **Pacifica:** Wallet Standard solana:signMessage is required. The backend prepares the canonical request, verifies the wallet's Ed25519 signature, and forwards the signed action. The wallet retains the private key; ARRAKIS never receives it. Requests use a short expiry window and client order IDs. A network timeout or server error is reported as an uncertain outcome: check positions and open orders before retrying.
- **Velocity:** Market data only. No execution controls are exposed.

Supported Pacifica actions include market orders, limit orders with GTC/IOC/ALO/TOB time-in-force, stop-market and stop-limit orders, reduce-only orders, attached TP/SL, position TP/SL updates, per-market leverage and margin mode, individual cancellation, and regular-order cancellation. Stop orders are cancelled individually.

Trailing stops and TWAP are not currently exposed as executable controls. They must not be represented as supported merely because a venue provides other conditional order types.

## Price semantics

- Jupiter reference prices are not labelled as mark prices.
- Phoenix candles use the venue's mark series when available and otherwise identify the trade series.
- Velocity chart candles are oracle prices, not fills or mark prices.
- Pacifica chart candles use the mark-price endpoint.
- Binance is supplementary spot reference data only; it is never substituted for a perpetual candle series.

## Live market data

The shared feed supervisor starts independent feeds for each venue/network and isolates failures:

- Hyperliquid activeAssetCtx
- dYdX v4_trades
- Phoenix marketStatsV2 and l2Book
- Velocity DLOB L2
- Pacifica prices, book and trades

The UI shows source and freshness status. A REST snapshot may be shown when a WebSocket book is unavailable, but it is labelled as a REST snapshot rather than live WebSocket depth.

## API surface

- GET /api/solana/markets — cross-venue BTC/ETH/SOL perpetual discovery and capability matrix.
- GET /api/solana/pacifica/markets, /live, /orderbook, /trades, /candles, /account — Pacifica public data and account reads.
- POST /api/solana/pacifica/prepare and /submit — wallet-message-signed Pacifica actions.
- GET /api/solana/velocity/markets, /live, /orderbook, /trades, /candles — Velocity data adapters.
- GET /api/solana/phoenix/* — Phoenix markets, books, candles, trader state and fills; transaction builders prepare instructions for wallet signing.
- GET /api/solana/jupiter/* and the corresponding POST routes — Jupiter market, position and wallet-transaction workflows.

## Operational boundaries

- Market-data connectivity and execution connectivity are separate.
- One venue disconnect must not stop other venue feeds.
- Unsupported order types and unavailable markets must be disabled, not simulated as live.
- A successful transaction build is not a confirmed on-chain fill.
- A signed Pacifica request is not reported as accepted until the exchange returns explicit success.
- The paper-trading account remains separate from every live venue account.
