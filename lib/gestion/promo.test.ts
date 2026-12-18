import assert from "node:assert/strict";
import { test } from "node:test";
import { maxDiscount, roundDiscount, scenario, upliftNeeded } from "./promo.ts";

// 100 MAD, cost 50, no variable charges: 50 of margin a unit.
const line = { price: 100, cost: 50, units: 10 };

test("a 10 % discount on a 50 % margin needs 25 % more volume", () => {
  // margin falls from 50 to 40: 50 / 40 − 1 = 0.25.
  assert.equal(upliftNeeded([line], 0.1, 0), 0.25);
});

test("promo costs raise the volume needed", () => {
  // 500 + 100 = 600 to earn back from 400: +50 %.
  assert.equal(upliftNeeded([line], 0.1, 0, 100), 0.5);
});

test("a discount at or past the margin can't be paid by volume", () => {
  assert.equal(upliftNeeded([line], 0.5, 0), null);
});

test("variable charges shrink with the discounted price", () => {
  // 100 × 0.9 × 0.9 − 50 = 31 against 100 × 0.9 − 50 = 40 before.
  assert.ok(Math.abs(upliftNeeded([line], 0.1, 0.1)! - (40 / 31 - 1)) < 1e-9);
});

test("max discount is the one whose needed uplift equals the expected one", () => {
  assert.ok(Math.abs(maxDiscount(line, 0.25, 0) - 0.1) < 1e-9);
  assert.equal(maxDiscount({ price: 100, cost: 120 }, 1, 0), 0);
});

test("scenario adds up revenue, margin and what the discount gave away", () => {
  assert.deepEqual(scenario([line], 0.1, 0.25, 0, 0), { revenue: 1125, margin: 500, givenAway: 125 });
});

test("discounts round down to 5 %", () => {
  assert.equal(roundDiscount(0.149), 0.1);
  assert.equal(roundDiscount(0.15), 0.15);
});
