import assert from "node:assert/strict";
import { test } from "node:test";
import { folderName, mergeFolders } from "../ui/folders.ts";

test("cancelling the native dialog preserves the selection", () => {
  const original = ["C:\\Photos"];
  assert.deepEqual(mergeFolders(original, null), original);
});

test("multiple selections retain insertion order and suppress exact duplicates", () => {
  const original = ["C:\\样例集"];
  const merged = mergeFolders(original, ["D:\\旅拍", "C:\\样例集", "E:\\2026", "D:\\旅拍"]);
  assert.deepEqual(merged, ["C:\\样例集", "D:\\旅拍", "E:\\2026"]);
  assert.deepEqual(original, ["C:\\样例集"]);
});

test("a single folder response is accepted", () => {
  assert.deepEqual(mergeFolders([], "D:\\图库"), ["D:\\图库"]);
});

test("folder display names handle Unicode paths, UNC paths and drive roots", () => {
  assert.equal(folderName("D:\\旅行\\北海道\\"), "北海道");
  assert.equal(folderName("\\\\host\\archive\\"), "archive");
  assert.equal(folderName("C:\\"), "C:");
});
