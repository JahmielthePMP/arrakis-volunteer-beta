import test from "node:test";
import assert from "node:assert/strict";
import { detectProtectiveTrigger, resolveProtectiveTrigger } from "../server/src/paper-execution.ts";

test("long TP triggers from executable best bid at or above target", () => {
  assert.equal(detectProtectiveTrigger("LONG", 101, 100, 90), "TAKE_PROFIT");
  assert.equal(detectProtectiveTrigger("LONG", 100, 100, 90), "TAKE_PROFIT");
});

test("long SL triggers from executable best bid at or below target", () => {
  assert.equal(detectProtectiveTrigger("LONG", 89, 100, 90), "STOP_LOSS");
  assert.equal(detectProtectiveTrigger("LONG", 90, 100, 90), "STOP_LOSS");
});

test("short TP triggers from executable best ask at or below target", () => {
  assert.equal(detectProtectiveTrigger("SHORT", 89, 90, 110), "TAKE_PROFIT");
});

test("short SL triggers from executable best ask at or above target", () => {
  assert.equal(detectProtectiveTrigger("SHORT", 111, 90, 110), "STOP_LOSS");
});

test("does not trigger while executable price is between protective levels", () => {
  assert.equal(detectProtectiveTrigger("LONG", 95, 100, 90), null);
  assert.equal(detectProtectiveTrigger("SHORT", 95, 90, 110), null);
});

test("rejects invalid executable prices", () => {
  assert.equal(detectProtectiveTrigger("LONG", Number.NaN, 100, 90), null);
  assert.equal(detectProtectiveTrigger("SHORT", 0, 90, 110), null);
});

test("stop-loss takes precedence if malformed levels overlap", () => {
  assert.equal(detectProtectiveTrigger("LONG", 100, 90, 110), "STOP_LOSS");
});

test("a triggered stop-loss remains latched after price recovers", () => {
  assert.equal(resolveProtectiveTrigger("LONG", 105, 120, 90, "STOP_LOSS"), "STOP_LOSS");
});

test("a triggered take-profit remains latched while close liquidity is pending", () => {
  assert.equal(resolveProtectiveTrigger("SHORT", 105, 90, 120, "TAKE_PROFIT"), "TAKE_PROFIT");
});

test("an untriggered position still uses current executable price", () => {
  assert.equal(resolveProtectiveTrigger("LONG", 101, 100, 90, null), "TAKE_PROFIT");
  assert.equal(resolveProtectiveTrigger("LONG", 95, 100, 90, null), null);
});
