import assert from "node:assert/strict";
import test from "node:test";
import { matchesSearchFilters, planNaturalSearch } from "../ui/studio/naturalSearch.ts";
import type { Photo } from "../ui/studio/model.ts";

const photo: Photo = {
  rootId: 1, path: "sample.jpg", sha: "test", imported: 1, latitude: null, longitude: null,
  width: 300, height: 200, cameraMake: "Sony", cameraModel: "A7M4", capturedAt: "2025-02-09T12:00:00",
};

test("photography query scopes trusted calendar and catalog camera conditions before ranking", () => {
  const plan = planNaturalSearch("2025年2月拍摄的周末拍摄的用 Sony A7M4 拍的城市夜景", [photo]);
  assert.equal(plan.text, "城市夜景");
  assert.deepEqual(plan.filters.map((f) => f.kind), ["date", "weekend", "camera"]);
  assert.equal(matchesSearchFilters(photo, undefined, plan.filters), true);
  assert.equal(matchesSearchFilters({ ...photo, capturedAt: "2025-02-10" }, undefined, plan.filters), false);
  assert.equal(matchesSearchFilters({ ...photo, cameraModel: "A7M3" }, undefined, plan.filters), false);
  assert.equal(matchesSearchFilters({ ...photo, capturedAt: null }, undefined, plan.filters), false);
});

test("place conditions use an exact user tag and keep visual negation explicit", () => {
  const plan = planNaturalSearch('地点标签:"上海"，不包含人物的街景', [photo]);
  assert.equal(plan.text, "不包含人物的街景");
  assert.match(plan.caution, /无法精确筛除/);
  assert.equal(matchesSearchFilters({ ...photo, latitude: 31, longitude: 121 }, undefined, plan.filters), false);
  assert.equal(matchesSearchFilters(photo, "上海", plan.filters), true);
  assert.equal(matchesSearchFilters(photo, "上海附近", plan.filters), false);
});

test("ambiguous, invalid and unknown conditions retain the original text", () => {
  for (const text of ["2025年2月30日拍摄的桥", "2025年拍摄的或2024年拍摄的风景", "去年十月在上海用相机拍的暖色调人像", "用海鸥DF拍的桥"]) {
    const plan = planNaturalSearch(text, [photo]);
    assert.equal(plan.text, text);
    assert.deepEqual(plan.filters, []);
    assert.ok(plan.caution);
  }
  const valid = planNaturalSearch("2024年2月29日", [photo]);
  assert.equal(valid.text, "");
  assert.equal(matchesSearchFilters({ ...photo, capturedAt: "2024-02-29" }, undefined, valid.filters), true);
  assert.equal(matchesSearchFilters({ ...photo, capturedAt: "2024-02-30" }, undefined, valid.filters), false);
});

test("confirmed date and camera are searchable only in the current album, including after restore", () => {
  const confirmed = { date: "2025-04-26", model: "A7M3" };
  const query = "2025年4月26日拍摄的周末拍摄的用 Sony A7M3 拍的";
  const plan = planNaturalSearch(query, [photo], { [photo.sha]: confirmed });
  assert.equal(plan.text, "");
  assert.deepEqual(plan.filters.map((f) => f.kind), ["date", "weekend", "camera"]);
  assert.equal(matchesSearchFilters(photo, undefined, plan.filters, confirmed), true);
  assert.equal(matchesSearchFilters(photo, undefined, plan.filters), false);
  const original = planNaturalSearch("2025年2月9日拍摄的用 Sony A7M4 拍的", [photo]).filters;
  assert.equal(matchesSearchFilters(photo, undefined, original, confirmed), false);
  assert.equal(matchesSearchFilters(photo, undefined, original), true);
});
