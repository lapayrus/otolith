import assert from "node:assert/strict";
import test from "node:test";

import { OtolithClient } from "../dist/index.js";

test("the threads option is clamped to a finite 1..16 range", () => {
  const threads = (value: number | undefined) =>
    new OtolithClient(value === undefined ? {} : { threads: value })["threads"];
  assert.equal(threads(Infinity), 1);
  assert.equal(threads(Number.NaN), 1);
  assert.equal(threads(-4), 1);
  assert.equal(threads(0), 1);
  assert.equal(threads(100000), 16);
  assert.equal(threads(2.9), 2);
  assert.equal(threads(undefined), 1);
});
