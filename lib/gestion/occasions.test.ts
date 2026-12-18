import assert from "node:assert/strict";
import { test } from "node:test";
import { occurrence, upcomingOccasions } from "./occasions.ts";

test("Islamic feasts follow the Umm al-Qura calendar", () => {
  assert.equal(occurrence("ramadan", "2026-01-01").day, "2026-02-18");
  assert.equal(occurrence("eidFitr", "2026-01-01").day, "2026-03-20");
  assert.equal(occurrence("eidAdha", "2026-01-01").day, "2026-05-27");
});

test("Sunday-based days: last Sunday of May, third Sunday of June", () => {
  assert.equal(occurrence("mothersDay", "2027-01-01").day, "2027-05-30");
  assert.equal(occurrence("fathersDay", "2027-01-01").day, "2027-06-20");
});

test("an open window still counts, a closed one moves to next year", () => {
  assert.deepEqual(occurrence("newYear", "2026-12-25"), { key: "newYear", day: "2026-12-31", from: "2026-12-20", to: "2026-12-31" });
  assert.equal(occurrence("valentine", "2026-02-15").day, "2027-02-14");
});

test("last year's window is the previous occurrence", () => {
  const ramadan = upcomingOccasions("2026-12-18").find((o) => o.key === "ramadan")!;
  assert.equal(ramadan.day, "2027-02-08");
  assert.equal(ramadan.lastFrom, "2026-02-04"); // 18 Feb 2026 − 14 days
});
