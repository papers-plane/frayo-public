import type { Health } from "./Assistant.tsx";

export type SetupAction = "install" | "pause" | "cancel" | "remove" | "rollback";
export type SetupStatus = {
  phase: "idle" | "checking" | "downloading" | "verifying" | "installing" | "switching" |
    "installed" | "paused" | "cancelled" | "error";
  version: string;
  message: string;
  downloadedBytes: number;
  totalBytes: number;
  installedBytes: number;
  modelBytes: number;
  freeBytes: number;
  requiredBytes: number;
  installed: boolean;
  canRollback: boolean;
  hardware: {
    windows: string;
    arch: string;
    cpu: string;
    avx2: boolean;
    ramBytes: number;
    availableBytes: number;
    gpus: string[];
  };
  recommended: "cpu" | "cuda";
  gpuInstalled: boolean;
  gpuTotalBytes: number;
  gpuInstalledBytes: number;
  gpuRequiredBytes: number;
  gpuDownloadBytes: number;
  cpuDownloadBytes: number;
  installingCuda: boolean;
};

export const preparing = (phase?: SetupStatus["phase"]) =>
  ["checking", "downloading", "verifying", "installing", "switching"].includes(phase ?? "");

export function size(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return "待检测";
  if (bytes < 1e6) return Math.ceil(bytes / 1e3) + " KB";
  return bytes >= 1e9 ? (bytes / 1e9).toFixed(2) + " GB" : Math.ceil(bytes / 1e6) + " MB";
}

export function actualDevice(health?: Health) {
  if (health?.status !== "ready" || !health.info?.semantic_loaded) return "";
  const device = health.info.semantic_device;
  if (health.backend === "cpu" && device === "cpu") return "CPU-only";
  if (health.backend === "cuda" && device?.startsWith("cuda:")) return "NVIDIA GPU · " + device;
  return "";
}

// Starting a process only schedules the worker. Wait for its handshake and require
// a real inference response before reporting either CPU or GPU success.
export async function verifyDevice(
  backend: "cpu" | "cuda",
  health: () => Promise<Health>,
  verify: () => Promise<string>,
  wait = () => new Promise<void>(resolve => setTimeout(resolve, 500)),
  automatic = false,
) {
  for (let i = 0; i < 240; i++) {
    const state = await health();
    if (state.status === "ready") {
      const fallback = (h: Health & { fallback_reason?: string }) =>
        automatic && backend === "cuda" && h.backend === "cpu" &&
        ["cuda_unavailable", "cuda_device_failed", "out_of_memory"].includes(h.fallback_reason ?? "");
      if (state.backend !== backend && !fallback(state)) throw "backend_init_failed";
      const device = await verify();
      if (device === "cpu" && automatic && backend === "cuda" && fallback(await health())) return device;
      if (backend === "cpu" ? device !== "cpu" : !device.startsWith("cuda:")) throw "backend_init_failed";
      return device;
    }
    if (!["starting", "restarting"].includes(state.status)) throw state.error || "worker_not_ready";
    await wait();
  }
  throw "worker_timeout";
}
