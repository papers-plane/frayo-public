import { ThumbnailCache } from "./studio/cache.ts";
import { invoke } from "@tauri-apps/api/core";
import type { PhotoKey } from "./photoPages.ts";

interface Job {
  priority: boolean;
  run: () => Promise<void>;
}

const cache = new ThumbnailCache();
const jobs = new Set<Job>();
const maxInFlight = 6;
let inFlight = 0;

function drain() {
  while (inFlight < maxInFlight) {
    let job = jobs.values().next().value;
    for (const candidate of jobs) {
      if (candidate.priority) {
        job = candidate;
        break;
      }
    }
    if (!job) return;
    jobs.delete(job);
    inFlight++;
    void job.run().finally(() => {
      inFlight--;
      drain();
    });
  }
}

export function requestThumbnail(
  library: string, photo: PhotoKey, ready: (url: string) => void, failed: (reason: string) => void,
  size = 256, expectedSha256?: string,
) {
  let active = true;
  let url: string | undefined;
  const job = {
    priority: false,
    async run() {
      try {
        const key = expectedSha256 && JSON.stringify([library, photo.rootId, photo.path, expectedSha256, size]);
        let blob = key ? cache.get(key) : undefined;
        if (!blob) {
          const bytes = await invoke<ArrayBuffer>("thumbnail_preview", {
            library, root: photo.rootId, relative: photo.path, size, expectedSha256,
          });
          if (!active) return;
          const type = new Uint8Array(bytes)[0] === 0x89 ? "image/png" : "image/jpeg";
          blob = new Blob([bytes], { type });
          if (key) cache.put(key, blob);
        }
        url = URL.createObjectURL(blob);
        ready(url);
      } catch (error) {
        if (active) failed(String(error));
      }
    },
  };
  jobs.add(job);
  queueMicrotask(drain);
  return {
    prioritize(value: boolean) {
      job.priority = value;
    },
    cancel() {
      active = false;
      jobs.delete(job);
      if (url) URL.revokeObjectURL(url);
    },
  };
}
