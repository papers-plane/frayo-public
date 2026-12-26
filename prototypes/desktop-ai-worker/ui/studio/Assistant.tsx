import { useState, useEffect, useMemo, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { effectiveMetadata, similarityResults, type SimilarityGroup } from "./curation.ts";
import { Picture } from "./catalog.tsx";
import { catalogId, displayed, type Album, type Edit, type Photo } from "./model.ts";
import { aiMessage, indexActive, type LibraryAiStatus } from "../libraryAi.ts";
import { photographyPhrase, searchWithPhotographyPhrase } from "./photographySearch.ts";
import { matchesSearchFilters, planNaturalSearch, type SearchFilter } from "./naturalSearch.ts";

export type Health = {
  status: string;
  backend: string;
  error?: string;
  info?: {
    semantic_loaded: boolean;
    semantic_availability?: string;
    translation_available?: boolean;
    semantic_device?: string;
    semantic_precision?: string;
    device?: string;
    gpu_name?: string;
    cpu_name?: string;
    python?: string;
    torch?: string;
    cuda_runtime?: string;
  };
};
type Groups = { groups: SimilarityGroup[] };
type Props = {
  a: Album;
  all: Photo[];
  indexed: Photo[];
  scoped: Photo[];
  edit: (ps: Photo[], patch: Edit) => void;
  open: (ps: Photo[]) => void;
  save: (a: Album) => void;
  openAnalysis: () => void;
  setup: () => void;
};
export function modelIssue(health?: Health) {
  const availability = health?.info?.semantic_availability;
  if (["model_missing", "model_revision_mismatch"].includes(availability ?? "")) return aiMessage(availability!);
  if (!health?.info?.semantic_loaded && ["model_hash_mismatch", "semantic_dependencies_missing"].includes(health?.error ?? "")) {
    return aiMessage(health!.error!);
  }
  return "";
}
function useLibraryAi(library: string) {
  const [health, status] = useState<Health>();
  const [stats, progress] = useState<LibraryAiStatus>();
  const [pollError, fail] = useState("");
  const rpc = <T,>(op: string, more = {}) =>
    invoke<T>("semantic_library", { library, request: { op, ...more } });
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const [h, s] = await Promise.all([invoke<Health>("ai_worker_health"), rpc<LibraryAiStatus>("status")]);
        if (live) {
          fail("");
          status(h);
          progress(s);
        }
      } catch (e) {
        if (live) fail(aiMessage(String(e)));
      } finally {
        if (live) timer = setTimeout(poll, 1500);
      }
    }
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [library]);
  return { health, stats, rpc, pollError };
}

export function LibraryAnalysis({ a, all, allowIndex, expanded, setup }: Pick<Props, "a" | "all" | "setup"> & { allowIndex: boolean; expanded: boolean }) {
  const { health, stats, rpc, pollError } = useLibraryAi(catalogId(a));
  const [busy, wait] = useState(false);
  const [actionError, fail] = useState("");
  const [backend, selectBackend] = useState("cpu");
  const [batch, selectBatch] = useState(4);
  const readable = all.filter((p) => !p.missing);
  const start = (retry: boolean) => rpc("start", {
    batch,
    retry,
    scope: readable.map((p) => [p.rootId, p.path, p.sha]),
  });
  const workerBusy = indexActive(stats) || stats?.workerBusy;
  const error = actionError || pollError;
  const runtimeReady = health?.status === "ready" && health.backend !== "mock";
  const issue = modelIssue(health);
  const ready = runtimeReady && !issue;
  const engine = health?.backend === "cpu" ? "CPU-only" : health?.backend === "mock" ? "Mock 模拟"
    : health?.backend === "cuda" ? "CUDA" : undefined;
  const state = health?.status;
  const stateLabel = ({
    ready: "运行时已启动", stopped: "运行时未启动", starting: "正在启动运行时",
    restarting: "正在恢复运行时", failed: "运行时启动失败",
  } as Record<string, string>)[state ?? ""] || "检测中";
  const info = health?.info;
  const summary = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!expanded) return;
    summary.current?.focus({ preventScroll: true });
    summary.current?.scrollIntoView({ block: "nearest" });
  }, [expanded]);
  async function run(fn: () => Promise<unknown>) {
    wait(true);
    fail("");
    try {
      await fn();
    } catch (e) {
      fail(aiMessage(String(e)));
    } finally {
      wait(false);
    }
  }
  return (
    <details open={expanded || undefined}>
      <summary ref={summary}>
        本机 AI 分析 · {engine && engine + " / "}
        {stateLabel}
      </summary>
      <p>
        <strong>{a.title}</strong> · 本影集的 {readable.length} 张可读照片，选片筛选只影响搜索。
      </p>
      {info && <div className="note">
        <p>{[info.device, info.gpu_name || info.cpu_name, info.python && "Python " + info.python,
          info.torch && "PyTorch " + info.torch, info.cuda_runtime && "CUDA " + info.cuda_runtime].filter(Boolean).join(" · ")}</p>
        <p role="status">{health?.backend === "mock" ? "模型：Mock 模拟，无真实推理"
          : issue ? "模型不可用 · " + issue
            : info.semantic_loaded ? ["SigLIP 已加载", info.semantic_device, info.semantic_precision].filter(Boolean).join(" · ")
              : info.semantic_availability === "files_present" ? "SigLIP 文件已找到，尚未校验和加载。"
                : "SigLIP 尚未加载。"}</p>
        <p>{info.translation_available ? "已找到可选翻译模型文件，查询时校验并按需使用。"
          : "未发现可选翻译模型，仍可使用原查询。"}</p>
      </div>}
      <p role="status">
        {stats
          ? `图库索引 ${stats.processed} / ${stats.total} · 待分析 ${stats.pending} · 失败 ${stats.failed} · ${aiMessage(stats.state)}`
          : "正在读取图库索引状态…"}
      </p>
      {stats?.task && <p role="status">
        当前任务 {stats.task.total} 张 · 已索引 {stats.task.processed} · 待分析 {stats.task.pending} · 失败 {stats.task.failed}
      </p>}
      <div className="row">
        {!["ready", "starting", "restarting"].includes(state ?? "") && (
          <>
            <button className="primary" onClick={setup}>设置本地 AI</button>
            <details>
              <summary>高级启动</summary>
              <select aria-label="分析设备" disabled={busy || workerBusy} value={backend} onChange={(e) => selectBackend(e.target.value)}>
              <option value="cuda">CUDA · FP16</option>
              <option value="cpu">CPU · FP32</option>
            </select>
              <button disabled={busy || workerBusy} onClick={() => run(() => invoke("ai_worker_start", { backend }))}>启动 AI</button>
            </details>
          </>
        )}
        {ready && <label>批量 <select disabled={busy || workerBusy} value={batch} onChange={(e) => selectBatch(Number(e.target.value))}>
          {[1, 2, 4, 8].map((size) => <option key={size}>{size}</option>)}
        </select></label>}
        {runtimeReady && !info?.semantic_loaded && <button disabled={busy || workerBusy}
          onClick={() => run(() => rpc("load"))}>检查并加载 SigLIP</button>}
        <button disabled={!ready || !allowIndex || !readable.length || busy || workerBusy || stats?.resumable}
          onClick={() => run(() => start(false))}>
          分析影集来源
        </button>
        {stats?.resumable && <button disabled={!ready || busy || workerBusy || !allowIndex} onClick={() => run(() => rpc("resume"))}>继续上次分析</button>}
        <button disabled={busy || stats?.state !== "running"} onClick={() => run(() => rpc("pause"))}>暂停</button>
        <button disabled={busy || !(stats?.state === "running" || stats?.resumable)} onClick={() => run(() => rpc("cancel"))}>取消任务</button>
        <button disabled={!ready || !allowIndex || !stats?.failed || !readable.length || busy || workerBusy || stats?.resumable}
          onClick={() => run(() => start(true))}>重试影集失败项</button>
        <button disabled={busy || workerBusy || !health || health.status === "stopped"} onClick={() => run(() => invoke("ai_worker_stop"))}>停止 Worker</button>
      </div>
      {!allowIndex && <p>请先选择来源并等待扫描完成。</p>}
      <p>暂停与取消都会保留已写入的索引。暂停后可继续原任务，取消后可重新分析待处理照片。</p>
      {error && <p role="alert">{error}</p>}
      {health?.error && aiMessage(health.error) !== issue && <small>{aiMessage(health.error)}</small>}
    </details>
  );
}

export function Assistant({ a, all, indexed, scoped, edit, open, save, openAnalysis, setup }: Props) {
  const [full, setFull] = useState(false);
  const [query, ask] = useState("");
  const [busy, wait] = useState(false);
  const [actionError, fail] = useState("");
  const [answer, reply] = useState("");
  const [results, show] = useState<{ p: Photo; basis: string }[]>([]);
  const [searchMode, selectSearchMode] = useState("semantic");
  const [usePhotographyTerms, setUsePhotographyTerms] = useState(false);
  const [useTranslation, setUseTranslation] = useState(false);
  const [ignoredFilters, setIgnoredFilters] = useState<SearchFilter["kind"][]>([]);
  const [queryNotice, setQueryNotice] = useState("");
  const library = catalogId(a);
  const { health, stats, rpc, pollError } = useLibraryAi(library);
  const error = actionError || pollError;
  const ready = health?.status === "ready" && health.backend !== "mock";
  const issue = modelIssue(health);
  const scope = full ? all : scoped;
  const scopeBySha = useMemo(() => new Map(scope.map((p) => [p.sha, p])), [scope]);
  const plan = useMemo(() => planNaturalSearch(query, all, a.confirmedMetadata), [query, all, a.confirmedMetadata]);
  const activeFilters = plan.filters.filter((filter) => !ignoredFilters.includes(filter.kind));
  const searchBlock = !health || !stats
    ? pollError ? "暂时无法读取 AI 搜索状态。正在重试。" : "正在检查 AI 搜索状态…"
    : !ready ? "请先启用本地 AI。日期、相机和标签筛选仍可用。"
      : issue ? issue
        : !stats.processed ? "图库暂无内容索引，请先分析照片。" : "";
  async function run(fn: () => Promise<unknown>) {
    wait(true);
    fail("");
    try {
      await fn();
    } catch (e) {
      fail(aiMessage(String(e)));
    } finally {
      wait(false);
    }
  }
  async function find(q: string, semantic = false, seed?: string, natural = false) {
    const request = natural ? plan : { text: q.trim(), filters: [], caution: "" };
    const filters = natural ? activeFilters : [];
    if (semantic && (seed ? !stats?.processed : request.text ? searchBlock : !filters.length)) return;
    show([]);
    setQueryNotice("");
    reply(a.title + " · " + scope.length + " 张 / " + q);
    if (!semantic && q === "相似照片") {
      const res = await invoke<Groups>("duplicate_groups", { library, mode: "similar", offset: 0 });
      show(similarityResults(res.groups, indexed, scopeBySha));
      return;
    }
    if (!semantic && q === "推荐封面") {
      const visible = new Set(displayed(a));
      show(
        scope
          .filter((p) => visible.has(p.sha))
          .sort(
            (x, y) =>
              (a.edits[y.sha]?.stars || 0) - (a.edits[x.sha]?.stars || 0) || (y.width || 0) - (x.width || 0),
          )
          .slice(0, 4)
          .map((p) => ({
            p,
            basis: "按人工星级与宽度推荐 · " + (a.edits[p.sha]?.stars || 0) + " 星 / " + p.width + " px",
          })),
      );
      return;
    }
    if (semantic) {
      const candidates = filters.length
        ? scope.filter((p) => matchesSearchFilters(p, a.edits[p.sha]?.tag, filters, a.confirmedMetadata?.[p.sha]))
        : scope;
      if (!request.text && !seed) {
        show([...new Map(candidates.map((p) => [p.sha, p])).values()].map((p) => ({ p, basis: "按拍摄信息筛选" })));
        return;
      }
      const candidateBySha = filters.length ? new Map(candidates.map((p) => [p.sha, p])) : scopeBySha;
      if (!candidates.length) return;
      const search = (text: string, translate = false) => rpc<{
        photos: { sha: string; score: number }[];
        queryMode?: "original" | "translated" | "protected" | "fallback";
        encodedText?: string;
      }>("search", {
        query: {
          ...(seed ? { seed } : { text, translate }),
          top: 200,
          scope: candidates.map((p) => p.sha),
        },
      });
      const text = q === "场景：夜景" ? "night scene" : request.text;
      const hint = !seed && usePhotographyTerms && !request.caution ? photographyPhrase(text) : undefined;
      const notices = request.caution ? [request.caution] : [];
      const legacy = () => searchWithPhotographyPhrase(text, hint, search);
      let response;
      if (!seed && useTranslation && !request.caution && /[\u3400-\u9fff]/u.test(text)) {
        try {
          const result = await search(text, true);
          if (result.queryMode === "translated" || result.queryMode === "protected") {
            notices.push(`本地翻译 · ${result.encodedText}`);
            if (result.queryMode === "protected") notices.push("已保护摄影词汇或名称，并参考原文。");
            else notices.push("排序也参考了原文。");
            response = { result, mode: "original" };
          } else {
            notices.push("本地翻译暂不可用，已回到常规搜索。");
            response = hint ? await legacy() : { result, mode: "original" };
          }
        } catch {
          notices.push("本地翻译暂不可用，已回到常规搜索。");
          response = await legacy();
        }
      } else {
        response = await legacy();
      }
      if (response.mode === "photography") notices.push("已使用摄影词汇辅助。");
      if (response.mode === "fallback") notices.push("摄影词汇搜索暂不可用，已用原查询重试。");
      setQueryNotice(notices.join(" "));
      show(
        response.result.photos.flatMap((x) => {
          const p = candidateBySha.get(x.sha.toLowerCase());
          return p ? [{ p, basis: seed ? "按照片内容匹配" : filters.length ? "按内容排序，符合筛选" : "按查询内容匹配" }] : [];
        }),
      );
      return;
    }
    const term = q
      .replace(/^(找|查找|标签[:：]?)/, "")
      .trim()
      .toLowerCase();
    const hits = scope.filter((p) => {
      const metadata = effectiveMetadata(p, a.confirmedMetadata?.[p.sha]);
      return /地点|GPS/i.test(q)
        ? p.latitude != null
        : /时间/.test(q)
          ? !!metadata.day
          : [
              p.path,
              metadata.time ?? metadata.day,
              metadata.cameraMake,
              metadata.cameraModel,
              a.edits[p.sha]?.tag,
              a.edits[p.sha]?.flag || "待处理",
              String(a.edits[p.sha]?.stars || 0) + "星",
            ]
              .join(" ")
              .toLowerCase()
              .includes(term);
    });
    show(
      hits.map((p) => ({
        p,
        basis: [
          effectiveMetadata(p, a.confirmedMetadata?.[p.sha]).day || "时间未知",
          p.latitude == null ? "无 GPS" : "GPS " + p.latitude + ", " + p.longitude,
          a.edits[p.sha]?.tag,
        ]
          .filter(Boolean)
          .join(" · "),
      })),
    );
  }
  const allowed = results.flatMap((r) => {
    const p = scopeBySha.get(r.p.sha);
    return p ? [r] : [];
  });
  function resetSearchResults() {
    show([]);
    reply("");
    setQueryNotice("");
  }
  return (
    <>
      <div className="note">
        <strong>
          {a.title} · {scope.length} 张
        </strong>
        <label className="check">
          <input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} />
          在整个影集中搜索
        </label>
      </div>
      <p>默认搜索当前选片筛选范围。按内容搜索只返回此范围内已建立索引的照片。</p>
      {searchMode === "semantic" && stats && <p role="status">
        图库索引 {stats.processed} / {stats.total} · {aiMessage(stats.state)}
      </p>}
      {searchMode === "semantic" && searchBlock && (plan.text || !activeFilters.length) && <>
        <p role="status">{searchBlock}</p>
        {(!ready || issue) && <button type="button" className="primary" onClick={setup}>设置本地 AI</button>}
        <button type="button" onClick={openAnalysis}>查看本机 AI 和索引</button>
      </>}
      <div className="choices queries">
        {["时间", "地点", "精选", "相似照片", "推荐封面", "场景：夜景"].map((q) => (
          <button key={q} disabled={busy || (q === "场景：夜景" && !!searchBlock)} onClick={() => run(() => find(q, q === "场景：夜景"))}>
            {q}
          </button>
        ))}
      </div>
      <form
        className="assistant-search"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && query.trim() && (searchMode !== "semantic" || (plan.text ? !searchBlock : activeFilters.length))) {
            void run(() => find(query, searchMode === "semantic", undefined, searchMode === "semantic"));
          }
        }}
      >
        <select aria-label="检索方式" value={searchMode} disabled={busy} onChange={(e) => {
          selectSearchMode(e.target.value);
          resetSearchResults();
        }}>
          <option value="semantic">按内容检索</option>
          <option value="metadata">按标签或日期</option>
        </select>
        <input
          aria-label="查询照片"
          maxLength={512}
          disabled={busy}
          placeholder={searchMode === "semantic" ? "例如：海边的日落" : "标签或日期"}
          value={query}
          onChange={(e) => {
            ask(e.target.value);
            setIgnoredFilters([]);
            resetSearchResults();
          }}
        />
        <button className="primary" disabled={!query.trim() || busy || (searchMode === "semantic" && (plan.text ? !!searchBlock : !activeFilters.length))}>
          查询
        </button>
      </form>
      {searchMode === "semantic" && !!plan.filters.length && (
        <div className="choices queries search-conditions" aria-label="实际筛选条件">
          {plan.filters.map((filter) => (
            <button key={filter.kind} type="button" disabled={busy}
              aria-pressed={!ignoredFilters.includes(filter.kind)}
              onClick={() => {
                setIgnoredFilters((previous) => previous.includes(filter.kind)
                  ? previous.filter((kind) => kind !== filter.kind) : [...previous, filter.kind]);
                resetSearchResults();
              }}>
              {filter.label}
            </button>
          ))}
        </div>
      )}
      {searchMode === "semantic" && (
        <details>
          <summary>高级搜索选项</summary>
          <label className="check">
            <input
              type="checkbox"
              checked={usePhotographyTerms}
              disabled={busy}
              onChange={(e) => setUsePhotographyTerms(e.target.checked)}
            />
            摄影词汇辅助
          </label>
          <p>支持「逆光人像」「桌面模型摄影」等完整短语，其他查询按原方式搜索。</p>
          <label className="check">
            <input type="checkbox" checked={useTranslation} disabled={busy}
              onChange={(e) => setUseTranslation(e.target.checked)} />
            本地中文翻译（试用）
          </label>
          <p>可用本机模型时尝试翻译中文。地点标签和相机可写成「地点标签:"上海"」「相机:"Sony A7M4"」。</p>
          {usePhotographyTerms && photographyPhrase(query) && (
            <p>本次使用词汇 · {photographyPhrase(query)}</p>
          )}
        </details>
      )}
      {queryNotice && <p role="status">{queryNotice}</p>}
      {error && <p role="alert">{error}</p>}
      {answer && (
        <p>
          {answer} ·{" "}
          {busy ? "查询中" : allowed.length ? allowed.length + " 条结果" : "无匹配结果或缺少相应数据"}
        </p>
      )}
      {allowed.length >= 2 && (
        <button onClick={() => open(allowed.slice(0, Math.min(4, allowed.length)).map((r) => r.p))}>
          对比前 {Math.min(4, allowed.length)} 张
        </button>
      )}
      {allowed.slice(0, 40).map(({ p, basis }, i) => (
        <div className="result" key={i}>
          <button onClick={() => open([p])}>
            <Picture p={p} library={library} />
          </button>
          <small>{basis}</small>
          <div className="row">
            <button disabled={busy || !stats?.processed} onClick={() => run(() => find("相似照片", true, p.sha))}>以图搜图</button>
            <button onClick={() => edit([p], { flag: "精选" })}>加入精选</button>
            <button onClick={() => edit([p], { flag: "排除" })}>排除</button>
            {displayed(a).includes(p.sha) && (
              <button onClick={() => save({ ...a, cover: p.sha })}>用作封面</button>
            )}
          </div>
        </div>
      ))}
    </>
  );
}
