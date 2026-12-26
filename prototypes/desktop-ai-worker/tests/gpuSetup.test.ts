import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyDevice } from "../ui/studio/aiSetup.ts";

test("only an acknowledged automatic fallback may report CPU success for a GPU request", async () => {
  const ready = { status: "ready", backend: "cpu" };
  const switched = { ...ready, fallback_reason: "out_of_memory" };
  const verify = async () => "cpu";
  const reject = (e: unknown) => e === "backend_init_failed";
  assert.equal(await verifyDevice("cuda", async () => switched, verify, undefined, true), "cpu");
  await assert.rejects(verifyDevice("cuda", async () => switched, verify), reject);
  await assert.rejects(verifyDevice("cuda", async () => ready, verify, undefined, true), reject);
  await assert.rejects(verifyDevice("cuda", async () => ({ ...ready, fallback_reason: "model_hash_mismatch" }), verify, undefined, true), reject);
});
