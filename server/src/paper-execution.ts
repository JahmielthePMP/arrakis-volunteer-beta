export type ProtectiveSide = "LONG" | "SHORT";
export type ProtectiveTriggerKind = "TAKE_PROFIT" | "STOP_LOSS";

/**
 * Detects a protective trigger using the executable side of the book:
 * best bid for a long close (sell), best ask for a short close (buy).
 * Stop-loss takes precedence if malformed legacy data makes both conditions true.
 */
export function detectProtectiveTrigger(
  side: ProtectiveSide,
  executablePrice: number,
  takeProfit: number | null | undefined,
  stopLoss: number | null | undefined,
): ProtectiveTriggerKind | null {
  if (!Number.isFinite(executablePrice) || executablePrice <= 0) return null;

  const hitTakeProfit = takeProfit != null && Number.isFinite(Number(takeProfit)) &&
    (side === "LONG" ? executablePrice >= Number(takeProfit) : executablePrice <= Number(takeProfit));
  const hitStopLoss = stopLoss != null && Number.isFinite(Number(stopLoss)) &&
    (side === "LONG" ? executablePrice <= Number(stopLoss) : executablePrice >= Number(stopLoss));

  if (hitStopLoss) return "STOP_LOSS";
  if (hitTakeProfit) return "TAKE_PROFIT";
  return null;
}

/**
 * A triggered protective close is a latched obligation: price recovery must
 * not cancel it while the paper engine is waiting for executable liquidity.
 */
export function resolveProtectiveTrigger(
  side: ProtectiveSide,
  executablePrice: number,
  takeProfit: number | null | undefined,
  stopLoss: number | null | undefined,
  latchedTrigger: ProtectiveTriggerKind | null = null,
): ProtectiveTriggerKind | null {
  if (latchedTrigger === "TAKE_PROFIT" || latchedTrigger === "STOP_LOSS") return latchedTrigger;
  return detectProtectiveTrigger(side, executablePrice, takeProfit, stopLoss);
}
