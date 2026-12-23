import { test } from "node:test";
import assert from "node:assert/strict";
import {
  album,
  shortName,
  editPhotos,
  displayed,
  move,
  releaseLabel,
  scope,
  sharedAlbum,
  affected,
  remove,
  type Photo,
} from "../ui/studio/model.ts";
import { justifiedRows } from "../ui/studio/rows.ts";
const photos = ["A", "B", "C"].map((sha) => ({ sha, path: sha, rootId: 1 }) as Photo);
const [a, b, c] = photos;
const project = { ...album("one", "First"), roots: [1, 2] };
const picked = editPhotos(editPhotos(project, [b], { flag: "精选" }), photos, { flag: "精选" });
test("stable batch, idempotent pick, remove and append, independent manual order", () => {
  assert.deepEqual(picked.picks, ["B", "A", "C"]);
  const ordered = { ...picked, order: move(picked.order, 2, 0) };
  assert.deepEqual(displayed(ordered), ["C", "B", "A"]);
  assert.deepEqual(editPhotos(ordered, [a], { flag: "精选" }).order, ordered.order);
  const out = editPhotos(ordered, [b], { flag: "排除" });
  assert.deepEqual(displayed(out), ["C", "A"]);
  assert.deepEqual(editPhotos(out, [b], { flag: "精选" }).picks, ["A", "C", "B"]);
  assert.deepEqual(editPhotos(out, [b], { flag: "待处理" }).picks, ["A", "C"]);
  assert.equal(project.edits.B, undefined);
});
test("hide clears cover, keeps pick and never changes another album", () => {
  const hidden = editPhotos({ ...picked, cover: "A" }, [a], { hidden: true, caption: "x" });
  assert.equal(hidden.cover, "");
  assert.deepEqual(displayed(hidden), ["B", "C"]);
  assert.deepEqual(hidden.picks, picked.picks);
  assert.equal(picked.edits.A.caption, undefined);
  assert.deepEqual(displayed(editPhotos(hidden, [a], { hidden: false })), picked.order);
});
test("scope, overlapping roots, both removal choices and missing photos", () => {
  const raw = [...photos, { ...c, rootId: 2 }, { ...a, sha: "outside", rootId: 3 }];
  assert.equal(scope(project, raw).size, 3);
  assert.equal(scope(album("empty", "empty"), raw).size, 0);
  assert.equal(affected(picked, raw, 1).length, 2);
  assert.deepEqual(remove(picked, raw, 1, false).order, ["C"]);
  const keep = remove(picked, raw, 1, true);
  assert.equal(scope(keep, raw).get("B")?.missing, undefined);
  assert.equal(scope(keep, []).get("B")?.missing, true);
  assert.deepEqual(keep.order, picked.order);
});

test("smart albums keep explicitly selected pinned photos without copying other source decisions", () => {
  const raw = [...photos, { ...c, rootId: 2 }];
  const source = remove({ ...picked, libraryId: "original" }, raw, 1, true);
  const current = [...scope(source, raw).values()];
  const pinned = current.find((p) => p.sha === a.sha)!;
  const member = current.find((p) => p.sha === c.sha)!;
  const excluded = { ...b, rootId: 3 };
  const smart = sharedAlbum("new", "New", "", source, [pinned, member, excluded], pinned.sha);
  assert.equal(smart.libraryId, "original");
  assert.deepEqual(smart.roots, [2]);
  assert.deepEqual(smart.picks, [a.sha, c.sha]);
  assert.deepEqual(smart.pins, [a.sha]);
  assert.equal(smart.cover, a.sha);
  assert.equal(scope(smart, raw).get(a.sha), pinned);
  assert.deepEqual(sharedAlbum("blank", "Blank", "", source).pins, []);
});
test("only live approved version shows published", () => {
  assert.equal(releaseLabel("pending_review", true), "上传完成，待审核");
  assert.notEqual(releaseLabel("approved"), "已发布");
  assert.equal(releaseLabel("approved", true), "已发布");
  assert.notEqual(releaseLabel("unexpected", true), "已发布");
});
test("justified rows preserve all items on narrow and wide previews", () => {
  for (const width of [310, 1100]) {
    const rows = justifiedRows([1.5, 0.6, 2, 1.3, 0.4], width, 210, 12);
    assert.equal(rows.at(-1)?.end, 5);
    assert.ok(rows.every((r) => r.height > 0));
  }
});

test("compact labels keep the sequence number, Unicode and extension", () => {
  assert.equal(shortName("日光.jpg"), "日光.jpg");
  assert.equal(shortName("20260523-000145840001.jpg"), "…145840001.jpg");
  assert.equal(shortName("1234567890📷12345678.jpg"), "…📷12345678.jpg");
});

test("batch transitions preserve unrelated edits and leave undo snapshots untouched", () => {
  const base = editPhotos({ ...picked, cover: "B" }, [c], { caption: "夜景", focus: 30, stars: 4 });
  const rejected = editPhotos(base, [a, c], { flag: "排除" });
  const restored = editPhotos(rejected, [a, c], { flag: "待处理" });
  assert.deepEqual(restored.order, ["B"]);
  assert.equal(restored.cover, "B");
  assert.deepEqual(restored.edits.C, { ...base.edits.C, flag: "待处理" });
  assert.equal(rejected.edits.C.flag, "排除");
  assert.deepEqual(base.picks, ["B", "A", "C"]);
  assert.equal(base.edits.A.flag, "精选");
});

test("dragging either direction changes only the website sequence", () => {
  const original = [...picked.order];
  const forward = move(picked.order, 0, 2);
  assert.deepEqual(forward, ["A", "C", "B"]);
  assert.deepEqual(move(forward, 2, 0), original);
  assert.deepEqual(move(original, -1, 2), original);
  assert.deepEqual(move(original, 2, 3), original);
  assert.deepEqual(picked.order, original);
  assert.deepEqual(picked.picks, original);
});

test("identity survives replacement, cross-folder move, missing and draft reopen", () => {
  const draft = editPhotos({ ...picked, cover: a.sha }, [a], { caption: "caption", focus: 20 });
  const replacement = { ...a, sha: "different" };
  const moved = { ...a, path: "moved.jpg", rootId: 2 };
  const offline = { ...a, missing: true };
  const missing = scope(draft, [replacement]);
  assert.ok(missing.get(a.sha)?.missing);
  assert.equal(draft.edits[replacement.sha], undefined);
  const restored = JSON.parse(JSON.stringify(draft));
  const photos = scope(restored, [offline, replacement, moved, { ...moved, path: "copy.jpg" }]);
  assert.equal(photos.get(a.sha), moved);
  assert.equal(photos.size, 4);
  assert.equal(restored.edits[restored.cover].caption, "caption");
  assert.equal(restored.edits[restored.cover].focus, 20);
  assert.deepEqual(restored.order, picked.order);
  assert.deepEqual(restored.picks, picked.picks);
});
