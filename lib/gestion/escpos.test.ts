import assert from "node:assert/strict";
import { test } from "node:test";
import { columns, escpos, wrap } from "./escpos.ts";

test("amount pushed to the right edge of 32 columns", () => {
  assert.deepEqual(columns("TOTAL", "84.00 MAD"), ["TOTAL                  84.00 MAD"]);
  assert.equal(columns("TOTAL", "84.00 MAD")[0].length, 32);
});

test("long product name wraps, amount on its own line when it cannot fit", () => {
  const out = columns("Coffret prestige chocolat noir et amandes", "1,250.00");
  assert.ok(out.every((l) => l.length <= 32));
  assert.ok(out[out.length - 1].endsWith(" 1,250.00"));
});

test("a word longer than the line is cut", () => {
  assert.deepEqual(wrap("x".repeat(40)), ["x".repeat(32), "x".repeat(8)]);
});

test("French accents in code page 1252, unknown characters as ?", () => {
  const bytes = Buffer.from(escpos([{ k: "text", text: "Espèces −5 ب" }]));
  assert.ok(bytes.includes(Buffer.from("Espèces -5 ?\n", "latin1")));
});

test("starts with reset and ends with a paper feed", () => {
  const bytes = escpos([{ k: "hr" }]);
  assert.deepEqual([...bytes.slice(0, 2)], [0x1b, 0x40]);
  assert.deepEqual([...bytes.slice(-3)], [0x1b, 0x64, 8]);
});
