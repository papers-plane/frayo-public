import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { aiMessage } from "../libraryAi";
import { preparing, verifyDevice, type SetupAction, type SetupStatus } from "./aiSetup";
import type { Health } from "./Assistant";

// Owned by Studio so a user can continue culling while components download.
export function useAiSetup(visible: boolean) {
  const [mode, setMode] = useState<"auto" | "cpu" | "cuda">("auto");
  const [cacheRevision, setCacheRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setCacheRevision(n => n + 1);
    window.addEventListener("frayo-ai-cache-changed", refresh);
    return () => window.removeEventListener("frayo-ai-cache-changed", refresh);
  }, []);
  const [setup, setSetup] = useState<SetupStatus>();
  const [failure, setFailure] = useState("");
  const [pending, setPending] = useState(false);
  const [test, setTest] = useState("");
  const [verified, setVerified] = useState("");
  const [autoEnable, setAutoEnable] = useState(false);
  const sequence = useRef(0);
  const enabling = useRef(false);
  const active = preparing(setup?.phase);

  async function enable(backend: "cpu" | "cuda", start = true, automatic = mode === "auto") {
    if (enabling.current) return;
    enabling.current = true;
    setFailure("");
    setVerified("");
    setTest("正在配置本地 AI…");
    try {
      if (start) await invoke("ai_worker_start", { backend, automatic });
      const device = await verifyDevice(backend, () => invoke<Health>("ai_worker_health"), () => {
        setTest("正在测试图片分析与文字搜索…");
        return invoke<string>("ai_worker_verify");
      }, undefined, automatic);
      setVerified(device);
    } catch (reason) {
      setFailure(aiMessage(String(reason)));
    } finally {
      setTest("");
      enabling.current = false;
    }
  }

  async function act(action: SetupAction) {
    const id = ++sequence.current;
    setPending(true);
    setFailure("");
    setVerified("");
    try {
      const state = await invoke<SetupStatus>("ai_setup_action", { action, backend: mode });
      if (sequence.current !== id) return;
      setSetup(state);
      setAutoEnable(action === "install");
    } catch (reason) {
      setFailure(aiMessage(String(reason)));
    } finally {
      setPending(false);
    }
  }

  useEffect(() => {
    if (!autoEnable || pending || active || !setup) return;
    setAutoEnable(false);
    if (setup.phase === "installed" && setup.installed) void enable(setup.installingCuda ? "cuda" : "cpu");
  }, [autoEnable, pending, active, setup]);

  useEffect(() => {
    if (pending || !(visible || active || autoEnable)) return;
    const id = ++sequence.current;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const data = await invoke<SetupStatus>("ai_setup_status");
        if (sequence.current === id) setSetup(data);
      } catch {
        if (sequence.current === id) setFailure("暂时无法检查 AI 组件，请重新打开设置。");
      } finally {
        if (sequence.current === id && (active || autoEnable)) timer = setTimeout(read, 1000);
      }
    }
    void read();
    return () => {
      if (sequence.current === id) sequence.current++;
      clearTimeout(timer);
    };
  }, [pending, visible, active, autoEnable, cacheRevision]);

  return { mode, setMode, setup, active, pending, test, verified, failure, act, enable,
    clear: () => { setFailure(""); setVerified(""); } };
}
