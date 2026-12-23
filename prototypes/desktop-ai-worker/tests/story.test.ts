import assert from "node:assert/strict";
import { test } from "node:test";
import { album, move, type Photo } from "../ui/studio/model.ts";
import { moveStoryPhoto, removeStoryChapter, storyChapters, storySlots, visibleStory } from "../ui/studio/story.ts";

const dates = ["2026-01-04", "2026-01-05", "2026-02-06"];
const photos = new Map(["a", "b", "c"].map((sha, i) => [sha, { sha, capturedAt: dates[i] } as Photo]));
const old = { ...album("a", "旧工作稿"), order: ["a", "b", "c"] };

test("reopens old drafts as month chapters, then saves their authored order and covers", () => {
  const chapters = storyChapters(old, photos);
  assert.deepEqual(chapters.map(c => [c.title, c.keys]), [["2026-01", ["a", "b"]], ["2026-02", ["c"]]]);
  const reordered = move(chapters, 1, 0);
  reordered[0] = { ...reordered[0], title: "第二月", text: "开篇", cover: "c" };
  const reopened = JSON.parse(JSON.stringify({ ...old, storyChapters: reordered }));
  assert.deepEqual(visibleStory(reopened, photos).flatMap(c => c.keys), ["c", "a", "b"]);
  assert.deepEqual(storySlots(visibleStory(reopened, photos)), [
    { title: "第二月", text: "开篇", start: 0, end: 1, cover: 0 },
    { title: "2026-01", text: "", start: 1, end: 3, cover: null },
  ]);
  assert.deepEqual(storyChapters(old, photos), chapters);
});

test("moving, removing and hiding preserve picks and exclude unavailable chapter covers from export", () => {
  const initial = storyChapters(old, photos);
  initial[0].cover = "a";
  const moved = moveStoryPhoto(initial, "a", initial[1].id);
  assert.equal(moved[0].cover, undefined);
  assert.deepEqual(moved.map(c => c.keys), [["b"], ["c", "a"]]);
  const removed = removeStoryChapter(moved, moved[0].id);
  assert.deepEqual(removed[0].keys, ["b", "c", "a"]);
  const manual = { ...old, storyChapters: [{ ...removed[0], cover: "c" }] };
  assert.deepEqual(visibleStory({ ...manual, edits: { c: { hidden: true } } }, photos).map(c => [c.keys, c.cover]),
    [[["b", "a"], undefined]]);
  assert.equal(visibleStory(manual, photos)[0].cover, "c");
  assert.deepEqual(visibleStory({ ...manual, order: ["b", "a", "d"] }, photos)[0].keys, ["b", "a", "d"]);
  assert.deepEqual(old.order, ["a", "b", "c"]);
});
