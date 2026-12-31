import assert from "node:assert/strict";
import test from "node:test";

import { readCString } from "../src/cstring.ts";

test("reads NUL-terminated strings longer than 64 KiB", () => {
  const text = "word ".repeat(20_000) + "end";
  assert.ok(text.length > 65_536);
  const encoded = new TextEncoder().encode(text);
  const bytes = new Uint8Array(encoded.length + 16);
  bytes.set(encoded, 4);
  bytes[4 + encoded.length] = 0;
  assert.equal(readCString(bytes, 4), text);
  assert.equal(readCString(bytes, 0), "");
});
