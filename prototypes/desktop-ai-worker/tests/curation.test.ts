import { strict as assert } from "node:assert";
import { test } from "node:test";
import { adoptTopic, albumSuggestions, captureSuggestions, chooseCopy, confirmMetadata, copyInventory, exactCopies, similarityResults } from "../ui/studio/curation.ts";
import { album, editPhotos, remove, scope, type Photo } from "../ui/studio/model.ts";

function photo(rootId: number, path: string, sha: string, more: Partial<Photo> = {}): Photo {
  return {
    rootId, path, sha, width: 100, height: 100, bytes: 4800, imported: 2025,
    latitude: null, longitude: null, capturedAt: "2025-04-25T12:15:00",
    cameraModel: "Test camera", cameraMake: "Test brand", perceptualV1: "0000000000000000", ...more,
  };
}

test("exact candidates retain per-source copies and resolve the chosen path after draft reopen", () => {
  const first = photo(1, "one.jpg", "same");
  const second = photo(2, "two.jpg", "same");
  const different = photo(1, "different.jpg", "same", { bytes: 100 });
  const outOfScope = photo(2, "sub/copy.jpg", "same");
  const raw = [first, second, different, outOfScope];
  const a = editPhotos({ ...album("a", "A"), roots: [1, 2], shallow: [2] }, [first], { flag: "精选", stars: 3 });
  const b = { ...album("b", "B"), roots: [1, 2] };
  const groups = exactCopies(a, raw);
  assert.deepEqual(groups, [[first, second]]);
  assert.equal(chooseCopy(a, groups[0], outOfScope), a);
  assert.equal(chooseCopy(a, [first, { ...second, missing: true }], { ...second, missing: true }), a);
  const next = chooseCopy(a, groups[0], second);
  assert.deepEqual(next.edits, a.edits);
  assert.deepEqual(next.picks, a.picks);
  assert.equal(scope(next, raw).get("same"), second);
  assert.equal(scope(JSON.parse(JSON.stringify(next)), raw).get("same"), second);
  assert.equal(scope(a, raw).get("same"), first);
  assert.equal(scope(b, raw).get("same"), first);
  assert.equal(scope(chooseCopy(next, groups[0]), raw).get("same"), first);
  assert.equal(scope(next, [first, { ...second, sha: "replacement" }]).get("same")?.missing, true);
  assert.equal(scope(remove(next, raw, 2, true), raw).get("same"), first);
});

test("copy inventory counts physical paths once across overlapping roots", () => {
  const first = photo(1, "child/one.jpg", "same");
  const overlap = photo(2, "one.jpg", "same");
  const copy = photo(2, "two.jpg", "same");
  const distinct = photo(2, "three.jpg", "different");
  const excluded = photo(3, "elsewhere.jpg", "same");
  const a = { ...album("a", "A"), roots: [1, 2] };
  const raw = [first, overlap, copy, distinct, excluded];
  const sources = [{ id: 1, path: "C:\\fixtures" }, { id: 2, path: "C:\\fixtures\\child" }];
  const summary = copyInventory(a, raw, sources);
  assert.equal(summary.paths, 3);
  assert.equal(scope(a, raw).size, 2);
  assert.deepEqual(summary.duplicates, [[first, copy]]);
  assert.deepEqual(copyInventory(chooseCopy(a, summary.duplicates[0], overlap), raw, sources), summary);
});

test("capture candidates need complete camera metadata, a shared folder, time and visual proximity", () => {
  const first = photo(1, "session/one.jpg", "a");
  const second = photo(1, "session/two.jpg", "b", { capturedAt: "2025-04-25T12:15:02", perceptualV1: "00000000000000ff" });
  const negatives = [
    photo(1, "session/other.jpg", "c", { perceptualV1: "ffffffffffffffff" }),
    photo(1, "elsewhere/two.jpg", "d"),
    photo(1, "session/camera.jpg", "e", { cameraModel: "Different camera" }),
    photo(1, "session/later.jpg", "f", { capturedAt: "2025-04-25T12:15:05" }),
    photo(1, "session/unknown.jpg", "g", { cameraMake: null }),
    photo(2, "session/two.jpg", "h"),
  ];
  // Individually similar to one group member, but 16 bits from the other.
  const chain = photo(1, "session/z-chain.jpg", "i", { capturedAt: "2025-04-25T12:15:02", perceptualV1: "000000000000ff00" });
  const result = captureSuggestions([...negatives, chain, second, first].filter((p) => p.sha !== "c"));
  assert.deepEqual(result.map((group) => group.photos.map((p) => p.sha)), [["a", "b"]]);
  assert.deepEqual(captureSuggestions([first, negatives[0]]), []);
});

test("confirmed camera participates in burst grouping while a corrected day does not invent a timestamp", () => {
  const first = photo(1, "a.jpg", "a");
  const second = photo(1, "b.jpg", "b", { capturedAt: "2025-04-25T12:15:02", cameraMake: null });
  assert.deepEqual(captureSuggestions([first, second]), []);
  const grouped = { b: { make: "Test brand" } };
  assert.equal(captureSuggestions([first, second], grouped).length, 1);
  assert.equal(captureSuggestions([first, second], { b: { ...grouped.b, date: "2025-04-25" } }).length, 1);
  assert.deepEqual(captureSuggestions([first, second], { b: { ...grouped.b, date: "2025-04-26" } }), []);
  assert.deepEqual(captureSuggestions([first, { ...second, capturedAt: null }], { b: { ...grouped.b, date: "2025-04-25" } }), []);
});

test("topics can be previewed and selectively adopted without changing previous decisions", () => {
  const first = photo(1, "a.jpg", "a");
  const second = photo(1, "b.jpg", "b");
  const rejected = photo(1, "c.jpg", "c");
  const untimed = photo(1, "d.jpg", "d", { capturedAt: null, cameraModel: null });
  const a = editPhotos({ ...album("a", "A"), roots: [1] }, [rejected], { flag: "排除" });
  const suggestions = albumSuggestions(a, [first, second, rejected, untimed]);
  assert.deepEqual(suggestions.map((s) => s.id), ["camera:Test brand Test camera", "day:2025-04-25", "month:2025-04"]);
  const draft = adoptTopic(a, suggestions[1], new Set(["b"]));
  assert.deepEqual(draft.picks, ["a"]);
  assert.equal(draft.edits.c.flag, "排除");
  assert.deepEqual(a.picks, []);
});

test("representative substitution preserves visual candidates and excludes unavailable or repeated identities", () => {
  const old = photo(1, "original.jpg", "a");
  const chosen = photo(2, "copy.jpg", "a");
  const similar = photo(1, "different.jpg", "b");
  const scope = new Map([["a", chosen], ["b", similar]]);
  const pointer = ({ rootId, path }: Photo) => ({ rootId, path });
  const groups = [{ anchor: pointer(old), members: [{ photo: pointer(chosen), distance: 0 }, { photo: pointer(similar), distance: 4 }] }];
  const indexed = [old, chosen, similar];
  assert.deepEqual(similarityResults(groups, indexed, scope).map(({ p }) => p), [chosen, similar]);
  scope.set("a", { ...chosen, missing: true });
  assert.deepEqual(similarityResults(groups, indexed, scope), []);
});

test("weekends, sessions, GPS and labels use separate evidence and preserve correction provenance", () => {
  const a = album("curation", "A");
  const first = photo(1, "event/one.jpg", "a", { capturedAt: "2025-04-26T12:00:00", latitude: 31.201, longitude: 121.401 });
  const second = photo(1, "event/two.jpg", "b", { capturedAt: "2025-04-26T12:30:00", latitude: 31.207, longitude: 121.399 });
  const third = photo(1, "event/three.jpg", "c", { capturedAt: "2025-04-26T13:00:00", latitude: 31.208, longitude: 121.404 });
  const fourth = photo(1, "unknown.jpg", "d", { capturedAt: null, cameraMake: null, cameraModel: null, latitude: null });
  const next = confirmMetadata(editPhotos(a, [first, fourth], { tag: "Trip" }), "d", { date: "2025-04-27", model: "My camera" });
  assert.equal(confirmMetadata(next, "d", { date: "2025-02-29" }), next);
  const topics = albumSuggestions(JSON.parse(JSON.stringify(next)), [first, second, third, fourth]);
  assert.deepEqual(topics.find(({ id }) => id === "weekend:2025-04-26")?.photos.map(({ sha }) => sha), ["a", "b", "c", "d"]);
  assert.deepEqual(topics.find(({ id }) => id === "session:a")?.photos.map(({ sha }) => sha), ["a", "b", "c"]);
  assert.deepEqual(topics.find(({ id }) => id.startsWith("region:"))?.photos.map(({ sha }) => sha), ["a", "c"]);
  assert.deepEqual(topics.find(({ id }) => id === "tag:Trip")?.photos.map(({ sha }) => sha), ["a", "d"]);
  const restored = confirmMetadata(next, "d", {});
  const suppressed = albumSuggestions({ ...restored, ignoredTopics: { "tag:Trip": true } }, [first, second, third, fourth]);
  assert.equal(suppressed.some(({ id }) => id === "tag:Trip"), false);
  assert.equal(suppressed.some(({ id }) => id.startsWith("weekend:2025-04-27")), false);
  assert.deepEqual(suppressed.find(({ id }) => id.startsWith("weekend:"))?.photos.map(({ sha }) => sha), ["a", "b", "c"]);
  assert.equal(fourth.capturedAt, null);
});
