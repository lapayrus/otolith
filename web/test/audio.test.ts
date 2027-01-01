import assert from "node:assert/strict";
import test from "node:test";

import { formatWords, type Word } from "../dist/index.js";

const word = (text: string, join = false): Word => ({ text, start: 0, end: 1, join });

test("formatWords joins with spaces unless join is set", () => {
  assert.equal(formatWords([word("Hello"), word(","), word("world")]), "Hello , world");
  assert.equal(formatWords([word("Hello"), word(",", true), word("world")]), "Hello, world");
  assert.equal(formatWords([word("你"), word("好", true)]), "你好");
});

test("formatWords keeps paragraph newlines without extra spaces", () => {
  assert.equal(
    formatWords([word("First."), word("\n", true), word("Second.")]),
    "First.\nSecond.",
  );
  assert.equal(
    formatWords([word("First."), word("\n\n", true), word("Third.")]),
    "First.\n\nThird.",
  );
});
