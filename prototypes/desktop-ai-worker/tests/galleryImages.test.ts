import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { requestThumbnail } from "../ui/galleryImages.ts";

test("gallery prioritizes visible reads, limits in-flight IPC and ignores cancelled work", async () => {
  const resolvers = new Map<string, (data: ArrayBuffer) => void>();
  const started: string[] = [];
  const displayed: string[] = [];
  const requests: ReturnType<typeof requestThumbnail>[] = [];
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke(_command: string, { relative }: { relative: string }) {
          started.push(relative);
          return new Promise<ArrayBuffer>((resolve) => resolvers.set(relative, resolve));
        },
      },
    },
  });
  function finish(path: string) {
    const resolve = resolvers.get(path);
    assert.ok(resolve, path);
    resolvers.delete(path);
    resolve(Uint8Array.of(0x89).buffer);
  }
  try {
    for (let index = 0; index < 9; index++) {
      const path = String(index);
      requests.push(requestThumbnail("library", { rootId: 1, path }, () => displayed.push(path), assert.fail));
    }
    requests[8].prioritize(true);
    await setImmediate();
    assert.deepEqual(started, ["8", "0", "1", "2", "3", "4"]);
    requests[0].cancel();
    requests[5].cancel();
    assert.equal(started.length, 6);
    finish("0");
    await setImmediate();
    assert.equal(started.at(-1), "6");
    assert.equal(resolvers.size, 6);
    assert.deepEqual(displayed, []);
    finish("8");
    await setImmediate();
    assert.equal(started.at(-1), "7");
    assert.equal(resolvers.size, 6);
    for (const key of resolvers.keys()) finish(key);
    await setImmediate();
    assert.deepEqual(displayed, ["8", "1", "2", "3", "4", "6", "7"]);
  } finally {
    requests.forEach((request) => request.cancel());
    Reflect.deleteProperty(globalThis, "window");
  }
});
