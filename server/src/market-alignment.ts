export const MAX_CROSS_VENUE_RECEIPT_SKEW_MS = 2_000;

export function assessCrossVenueAlignment(receivedAtValues: Array<string | null>) {
  const timestamps = receivedAtValues.map((value) =>
    typeof value === "string" ? Date.parse(value) : NaN,
  );

  const allReceiptTimesAvailable =
    timestamps.length > 0 && timestamps.every(Number.isFinite);

  const receiptSkewMs = allReceiptTimesAvailable
    ? Math.max(...timestamps) - Math.min(...timestamps)
    : null;

  return {
    crossVenueSnapshotsAligned:
      receiptSkewMs !== null &&
      receiptSkewMs <= MAX_CROSS_VENUE_RECEIPT_SKEW_MS,
    receiptSkewMs,
    maxAllowedReceiptSkewMs: MAX_CROSS_VENUE_RECEIPT_SKEW_MS,
  };
}
