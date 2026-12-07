import test from "node:test";
import assert from "node:assert/strict";
import {
  VISIT_RADIUS_METERS,
  MAX_VISIT_ACCURACY_METERS,
  MAX_VISIT_FIX_AGE_MS,
  getVisitEligibility,
} from "../../../visit.js";

const now = 1_800_000_000_000;

test("the geofence accepts a fresh, accurate fix inside the 65 m confidence radius", () => {
  assert.equal(VISIT_RADIUS_METERS, 65);
  assert.deepEqual(getVisitEligibility(28, 14, now - 2_000, now), { eligible: true, reason: "near" });
});

test("the reported GPS accuracy is included in the radius calculation", () => {
  assert.deepEqual(getVisitEligibility(52, 14, now, now), { eligible: false, reason: "too-far" });
});

test("a weak GPS fix cannot confirm a visit even at the destination", () => {
  assert.ok(MAX_VISIT_ACCURACY_METERS <= 35);
  assert.deepEqual(getVisitEligibility(2, MAX_VISIT_ACCURACY_METERS + 1, now, now), { eligible: false, reason: "inaccurate" });
});

test("stale location fixes cannot confirm a visit", () => {
  assert.ok(MAX_VISIT_FIX_AGE_MS <= 20_000);
  assert.deepEqual(getVisitEligibility(1, 4, now - MAX_VISIT_FIX_AGE_MS - 1, now), { eligible: false, reason: "stale" });
});

test("missing or invalid location values fail closed", () => {
  assert.deepEqual(getVisitEligibility(null, 4, now, now), { eligible: false, reason: "no-fix" });
  assert.deepEqual(getVisitEligibility(2, -1, now, now), { eligible: false, reason: "no-fix" });
});
