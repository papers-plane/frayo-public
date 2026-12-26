import assert from "node:assert/strict";
import test from "node:test";
import {retryPlan} from "../../admin-web/media-retry.js";

const failed = id => ({id, state:"failed", recovery:"manual", canRetry:true, updatedAt:"2026-01-01T00:00:00Z"});
const quiet = () => {};

test("double click and late replay share one submission",async () => {
  const sent=[];
  const plan=retryPlan("/release/A",[failed("one"),failed("two")],async path=>sent.push(path));
  const both=await Promise.all([plan.run(quiet),plan.run(quiet)]);
  assert.deepEqual(await plan.run(quiet),both[0]);
  assert.deepEqual(sent,["/release/A/media-jobs/one","/release/A/media-jobs/two"]);
});
test("skip completed, denied, cancelled and permanently failed jobs",async () => {
  const jobs=[{...failed("ok"),state:"succeeded"},{...failed("cancel"),state:"cancelled",recovery:"resubmit"},
    {...failed("no"),canRetry:false},{...failed("invalid"),recovery:"replace"},
    {...failed("later"),state:"timed_out"}];
  const sent=[];
  const plan=retryPlan("/release/A",jobs,async (path,data)=>sent.push([path,data]));
  assert.equal(plan.count,1);
  await plan.run(quiet);
  assert.deepEqual(sent,[["/release/A/media-jobs/later",{action:"retry",updatedAt:jobs[4].updatedAt}]]);
});
test("another release remains untouched even if selection changes",async () => {
  const sent=[];
  const post=async path=>sent.push(path);
  const displayed=[failed("one")];
  const plan=retryPlan("/release/A",displayed,post);
  displayed.splice(0,1,failed("two"));
  retryPlan("/release/B",displayed,post);
  await plan.run(quiet);
  assert.deepEqual(sent,["/release/A/media-jobs/one"]);
});
test("stale task is skipped, connectivity failure halts with exact unknown count",async () => {
  const jobs=["old","ready","network","later"].map(failed);
  const plan=retryPlan("/release/A",jobs,async path=>{
    if(path.endsWith("old"))throw {status:409};
    if(path.endsWith("network"))throw Error("offline");
  });
  assert.deepEqual(await plan.run(quiet),{accepted:1,skipped:1,unknown:2});
});
