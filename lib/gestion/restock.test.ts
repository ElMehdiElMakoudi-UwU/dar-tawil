import assert from "node:assert/strict";
import { test } from "node:test";
import { restock } from "./restock.ts";

test("covers the days ahead plus the reorder level", () => {
  // 28 sold in 28 days = 1/day; 14 days + 5 minimum − 10 in stock = 9.
  assert.deepEqual(restock({ in_stock: 10, sold: 28, reorder_level: 5 }, 28, 14), { rate: 1, daysLeft: 10, suggest: 9 });
});

test("nothing to buy when stock already covers it", () => {
  assert.equal(restock({ in_stock: 50, sold: 28, reorder_level: 5 }, 28, 14).suggest, 0);
});

test("no sales: no days left figure, but still tops up to the reorder level", () => {
  assert.deepEqual(restock({ in_stock: 2, sold: 0, reorder_level: 5 }, 28, 14), { rate: 0, daysLeft: null, suggest: 3 });
});

test("rounds up to a whole unit, and returns net out", () => {
  assert.equal(restock({ in_stock: 0, sold: 1.5, reorder_level: 0 }, 28, 14).suggest, 1);
  assert.equal(restock({ in_stock: 0, sold: -2, reorder_level: 0 }, 28, 14).rate, 0);
});
