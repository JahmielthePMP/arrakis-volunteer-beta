# ARRAKIS paper execution patch

This package is based on the uploaded `perp-aggregator` project snapshot. It preserves the existing frontend and local configuration while adding a targeted paper-execution fix.

## Changes
- Protective TP/SL triggers now latch once detected. A temporary stale feed, missing close liquidity, or partial close no longer silently clears the trigger.
- Triggered positions persist `TRIGGERED_PENDING_CLOSE` state, trigger type/price/time, last attempt time, last executable price, and a retry/error explanation.
- The background matcher retries the remaining close quantity on subsequent cycles. Partial closes retain the trigger state until the remaining position is closed.
- Close fee assumptions are carried from the opening order into automatic and manual paper closes (legacy positions retain the 5 bps fallback).
- Initial partial fills are now correctly recorded as `PARTIALLY_FILLED`, rather than being labelled `FILLED`.
- Trade UI now distinguishes a triggered-but-still-closing TP/SL from an ordinary open protective order and explains that triggers use executable bid/ask prices.
- Added deterministic tests for long/short TP/SL direction, boundary prices, invalid prices, stop-loss precedence, and trigger latching.

## Tests
- 10 deterministic paper-trigger tests passed with Node 22.16.0 using `node --experimental-strip-types --test scripts/paper-execution.test.mjs`.
- TypeScript/production build and the full API smoke suite could not be completed in this environment because dependency installation did not finish. They must be run locally before deployment.

## Apply and verify
1. Back up the current project folder.
2. Extract this ZIP over the existing `perp-aggregator` folder, preserving your `.env` files and local database.
3. From the project root run:
   - `npm install`
   - `npm --prefix server install`
   - `npm run typecheck:server`
   - `npm run build`
   - `npm run test:paper`
   - `npm run test:api` (with the backend running and required private-test environment configured)
4. Do not deploy until all checks pass and the TP/SL workflow is verified with simulated funds.

No live venue orders, wallet signing, custody, or real-money execution were added or enabled.
