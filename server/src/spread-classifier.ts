// Spread observation classifier. Pure: no I/O, no server side effects.
//
// Outcomes:
//   - "valid":       both legs have a confirmed, finite, positive, fresh mark.
//   - "unavailable": a leg could not be priced at all (fetch failed, market not
//                    listed, or no confirmed mark source). Nothing is stored.
//   - "invalid":     a leg has data that cannot be trusted (non-finite or
//                    non-positive mark, stale mark, or unknown receipt age).
//                    Nothing is stored.
//
// Precedence: if any leg is invalid the status is "invalid", because bad data is
// more serious than missing data. Each leg always reports its own code.
// A missing or invalid input is never represented as a zero spread.

export type LegReasonCode =
  | "ok"
  | "venue_fetch_failed"
  | "market_missing"
  | "mark_unconfirmed"
  | "mark_invalid"
  | "mark_stale"
  | "age_unknown";

export type SpreadLegInput = {
  venue: string;
  // The venue's upstream fetch failed in this sampling cycle.
  fetchFailed: boolean;
  // The requested instrument was present in a successful upstream response.
  marketFound: boolean;
  markPrice: number | null | undefined;
  // Age, in ms, of the last successful upstream receipt for this venue. Null or
  // undefined means the age is unknown, which is never treated as fresh.
  ageMs: number | null | undefined;
};

export type SpreadLegDiagnostic = { venue: string; code: LegReasonCode };

export type SpreadClassification =
  | {
      status: "valid";
      spreadPct: number;
      averagePrice: number;
      hyperliquidMark: number;
      dydxMark: number;
      legs: SpreadLegDiagnostic[];
    }
  | { status: "unavailable"; legs: SpreadLegDiagnostic[] }
  | { status: "invalid"; legs: SpreadLegDiagnostic[] };

// A mark older than this is stale and is not used for a spread.
export const SPREAD_MARK_MAX_AGE_MS = 60_000;

export const LEG_REASON_MESSAGES: Record<LegReasonCode, string> = {
  ok: "Mark confirmed and fresh.",
  venue_fetch_failed: "The venue's market-data request failed this cycle.",
  market_missing: "The instrument is not listed in the venue's response.",
  mark_unconfirmed: "The venue does not expose a confirmed mark price.",
  mark_invalid: "The mark price is not a finite positive number.",
  mark_stale: "The mark price is older than the freshness limit.",
  age_unknown: "The age of the mark price cannot be determined.",
};

function legCode(leg: SpreadLegInput): LegReasonCode {
  if (leg.fetchFailed) return "venue_fetch_failed";
  if (!leg.marketFound) return "market_missing";
  if (leg.markPrice === null || leg.markPrice === undefined) return "mark_unconfirmed";
  if (!Number.isFinite(leg.markPrice) || leg.markPrice <= 0) return "mark_invalid";
  if (leg.ageMs === null || leg.ageMs === undefined || !Number.isFinite(leg.ageMs)) return "age_unknown";
  if (leg.ageMs > SPREAD_MARK_MAX_AGE_MS) return "mark_stale";
  return "ok";
}

const UNAVAILABLE_CODES: ReadonlySet<LegReasonCode> = new Set(["venue_fetch_failed", "market_missing", "mark_unconfirmed"]);
const INVALID_CODES: ReadonlySet<LegReasonCode> = new Set(["mark_invalid", "mark_stale", "age_unknown"]);

export function classifySpreadObservation(
  hyperliquid: SpreadLegInput,
  dydx: SpreadLegInput,
): SpreadClassification {
  const legs: SpreadLegDiagnostic[] = [
    { venue: hyperliquid.venue, code: legCode(hyperliquid) },
    { venue: dydx.venue, code: legCode(dydx) },
  ];

  if (legs.some((leg) => INVALID_CODES.has(leg.code))) {
    return { status: "invalid", legs };
  }
  if (legs.some((leg) => UNAVAILABLE_CODES.has(leg.code))) {
    return { status: "unavailable", legs };
  }

  const hyperliquidMark = hyperliquid.markPrice as number;
  const dydxMark = dydx.markPrice as number;
  const averagePrice = (hyperliquidMark + dydxMark) / 2;
  const spreadPct = (Math.abs(hyperliquidMark - dydxMark) / averagePrice) * 100;
  return { status: "valid", spreadPct, averagePrice, hyperliquidMark, dydxMark, legs };
}

export type SpreadSampleStatusPayload = {
  // "not_sampled_yet" before the first sampler cycle; "sampler_error" when the
  // last cycle threw before classification. Never a numeric spread.
  status: SpreadClassification["status"] | "not_sampled_yet" | "sampler_error";
  legs: SpreadLegDiagnostic[];
  legMessages: Record<string, string>;
  reason: string | null;
};

// Single schema used by every /api/routes response path (success and error).
export function toSpreadSampleStatusPayload(
  classification: SpreadClassification | null,
  samplerError: string | null = null,
): SpreadSampleStatusPayload {
  if (samplerError) {
    return { status: "sampler_error", legs: [], legMessages: {}, reason: samplerError };
  }
  if (!classification) {
    return { status: "not_sampled_yet", legs: [], legMessages: {}, reason: null };
  }
  const problemLegs = classification.legs.filter((leg) => leg.code !== "ok");
  return {
    status: classification.status,
    legs: classification.legs,
    legMessages: Object.fromEntries(classification.legs.map((leg) => [leg.venue, LEG_REASON_MESSAGES[leg.code]])),
    reason: classification.status === "valid"
      ? null
      : problemLegs.map((leg) => `${leg.venue}: ${LEG_REASON_MESSAGES[leg.code]}`).join(" "),
  };
}
