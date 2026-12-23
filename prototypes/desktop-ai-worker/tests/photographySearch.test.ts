import assert from "node:assert/strict";
import test from "node:test";
import { photographyPhrase, searchWithPhotographyPhrase } from "../ui/studio/photographySearch.ts";

test("recognizes whole photography phrases and preserves unmatched constraints", () => {
  assert.equal(photographyPhrase(" 桌面模型摄影。 "), "tabletop scale model photography");
  assert.equal(photographyPhrase("逆光人像"), "backlit portrait");
  assert.equal(photographyPhrase("去年在上海拍的逆光人像"), undefined);
  assert.equal(photographyPhrase("桌面模型摄影但没有人物"), undefined);
});

test("only uses a replacement when the caller opts in and supplies a phrase", async () => {
  async function search(text: string) {
    return [text];
  }
  assert.deepEqual(await searchWithPhotographyPhrase("逆光人像", undefined, search), {
    result: ["逆光人像"],
    mode: "original",
  });
  assert.deepEqual(await searchWithPhotographyPhrase("逆光人像", "backlit portrait", search), {
    result: ["backlit portrait"],
    mode: "photography",
  });
});

test("uses the original input after an enhanced search failure", async () => {
  const calls: string[] = [];
  async function search(text: string) {
    calls.push(text);
    if (calls.length === 1) throw new Error("worker failure");
    return ["photo"];
  }
  assert.deepEqual(await searchWithPhotographyPhrase("逆光人像", "backlit portrait", search), {
    result: ["photo"],
    mode: "fallback",
  });
  assert.deepEqual(calls, ["backlit portrait", "逆光人像"]);
});
