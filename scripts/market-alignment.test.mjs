import { test } from "node:test";
import assert from "node:assert/strict";

import {
  assessCrossVenueAlignment,
} from "../server/src/market-alignment.ts";

test("snapshots 1000ms apart are aligned", () => {
  const result = assessCrossVenueAlignment([
    "2026-11-22T12:00:00.000Z",
    "2026-11-22T12:00:01.000Z",
  ]);

  assert.equal(result.crossVenueSnapshotsAligned, true);
  assert.equal(result.receiptSkewMs, 1000);
});

test("snapshots 2500ms apart are not aligned", () => {
  const result = assessCrossVenueAlignment([
    "2026-11-22T12:00:00.000Z",
    "2026-11-22T12:00:02.500Z",
  ]);

  assert.equal(result.crossVenueSnapshotsAligned, false);
  assert.equal(result.receiptSkewMs, 2500);
});

test("missing timestamp blocks alignment", () => {
  const result = assessCrossVenueAlignment([
    "2026-11-22T12:00:00.000Z",
    null,
  ]);

  assert.equal(result.crossVenueSnapshotsAligned, false);
  assert.equal(result.receiptSkewMs, null);
});