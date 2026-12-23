import { test } from "node:test";
import assert from "node:assert/strict";
import { reviewKey } from "../ui/reviewKeys.ts";
test("review shortcuts yield to editors, platform shortcuts and held keys", () => {
  for (const [key, value] of [
    ["p", "keep"],
    ["x", "reject"],
    ["u", "unmarked"],
    ["5", "5"],
  ]) {
    assert.equal(reviewKey(key, false, false, false)?.value, value);
    assert.equal(reviewKey(key, true, false, false), undefined);
    assert.equal(reviewKey(key, false, true, false), undefined);
    assert.equal(reviewKey(key, false, false, true), undefined);
  }
});
