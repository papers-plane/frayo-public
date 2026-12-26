import { test } from "node:test";
import assert from "node:assert/strict";
import { actualDevice, preparing, size, verifyDevice } from "../ui/studio/aiSetup.ts";

test("the selected device, a mock, and a loaded model on the wrong device cannot claim GPU execution", () => {
  const info = { semantic_loaded: true, semantic_device: "cpu" };
  assert.equal(actualDevice({ status: "ready", backend: "cuda", info }), "");
  assert.equal(actualDevice({ status: "ready", backend: "mock", info }), "");
  assert.equal(actualDevice({ status: "ready", backend: "cpu", info }), "CPU-only");
  assert.equal(actualDevice({ status: "starting", backend: "cuda" }), "");
  assert.equal(actualDevice({ status: "ready", backend: "cuda", info: { ...info, semantic_device: "cuda:0" } }), "NVIDIA GPU · cuda:0");
});

test("the enabler waits for the worker and requires real inference on the chosen backend", async () => {
  let reads = 0;
  const result = await verifyDevice("cpu", async () => ({ status: reads++ ? "ready" : "starting", backend: "cpu" }),
    async () => "cpu", async () => {});
  assert.equal(result, "cpu");
  assert.equal(reads, 2);
  await assert.rejects(verifyDevice("cuda", async () => ({ status: "ready", backend: "cuda" }),
    async () => "cpu"), e => e === "backend_init_failed");
  await assert.rejects(verifyDevice("cpu", async () => ({ status: "failed", error: "model_missing", backend: "cpu" }),
    async () => "cpu"), e => e === "model_missing");
});

test("installation remains active through commit, paused states stay actionable", () => {
  assert.equal(preparing("switching"), true);
  assert.equal(preparing("paused"), false);
  assert.equal(preparing("error"), false);
  assert.equal(size(1746109755), "1.75 GB");
  assert.equal(size(NaN), "待检测");
});
