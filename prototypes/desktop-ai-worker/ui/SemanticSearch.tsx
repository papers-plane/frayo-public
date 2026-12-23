import places from "./assets/places.json";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { requestThumbnail } from "./galleryImages.ts";
import { folderName } from "./folders.ts";
import { aiMessage, indexActive, type LibraryAiStatus } from "./libraryAi.ts";

interface Photo {
  rootId: number;
  path: string;
  sha: string;
  score: number;
}
interface Results {
  photos: Photo[];
  encodedText: string | null;
  basis: string;
}
interface Health {
  status: string;
  backend: string | null;
  error: string | null;
  info: {
    device: string;
    semantic_loaded: boolean;
    gpu_name: string | null;
    memory: {
      free_bytes: number;
      total_bytes: number;
      allocated_bytes: number;
      peak_allocated_bytes: number;
    } | null;
  } | null;
}

function Card({ library, photo, similar }: { library: string; photo: Photo; similar: () => void }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    setUrl("");
    const j = requestThumbnail(library, photo, setUrl, () => setUrl(""), 256, photo.sha);
    return () => j.cancel();
  }, [library, photo.rootId, photo.path, photo.sha]);
  return (
    <article className="review-tile">
      <span className="review-image">{url ? <img src={url} alt="" /> : "暂无缩略图"}</span>
      <strong title={photo.path}>{folderName(photo.path)}</strong>
      <small>余弦相似度 {photo.score.toFixed(4)}</small>
      <button onClick={similar}>查找相似照片</button>
    </article>
  );
}

export function SemanticSearch({ library }: { library: string }) {
  const [status, setStatus] = useState<LibraryAiStatus>();
  const [health, setHealth] = useState<Health>();
  const [backend, setBackend] = useState("cpu");
  const [batch, setBatch] = useState(2);
  const [text, setText] = useState("");
  const [since, setSince] = useState("");
  const [until, setUntil] = useState("");
  const [city, setCity] = useState("");
  const [gps, setGps] = useState("");
  const [top, setTop] = useState(40);
  const [result, setResult] = useState<Results>();
  const [page, setPage] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const rpc = <T,>(payload: object) => invoke<T>("semantic_library", { library, request: payload });
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const [s, h] = await Promise.all([
          invoke<LibraryAiStatus>("semantic_library", { library, request: { op: "status" } }),
          invoke<Health>("ai_worker_health"),
        ]);
        if (live) {
          setStatus(s);
          setHealth(h);
        }
      } catch (e) {
        if (live) setError(String(e));
      } finally {
        if (live) timer = setTimeout(poll, 1500);
      }
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
      request.current++;
    };
  }, [library]);
  async function act(fn: () => Promise<unknown>) {
    setError("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function search(seed?: string) {
    const id = ++request.current;
    const place = places.find((p) => p.label === city);
    void act(async () => {
      const res = await rpc<Results>({
        op: "search",
        query: {
          text: seed ? null : text,
          seed: seed ?? null,
          top,
          place: place ? [place.x, place.y] : null,
          since: since || null,
          until: until || null,
          gps: gps === "" ? null : gps === "yes",
        },
      });
      if (request.current === id) {
        setResult(res);
        setPage(0);
      }
    });
  }
  const ready = health?.status === "ready" && health.backend !== "mock";
  const indexing = indexActive(status) || status?.workerBusy;
  const issue = error || health?.error || "";
  return (
    <section className="sources">
      <h2>本地语义检索</h2>
      <details open>
        <summary>SigLIP Base · 索引与设备</summary>
        <div className="review-tools">
          <label>
            设备{" "}
            <select value={backend} onChange={(e) => setBackend(e.target.value)}>
              <option value="cpu">CPU · FP32</option>
              <option value="cuda">CUDA · FP16</option>
            </select>
          </label>
          <button
            disabled={busy || indexing || ["ready", "starting", "restarting"].includes(health?.status ?? "")}
            onClick={() => void act(() => invoke("ai_worker_start", { backend }))}
          >
            启动 Worker
          </button>
          <button
            disabled={busy || indexing || !health || health.status === "stopped"}
            onClick={() => void act(() => invoke("ai_worker_stop"))}
          >
            关闭 Worker
          </button>
          <button disabled={!ready || busy || indexing} onClick={() => void act(() => rpc({ op: "load" }))}>
            加载模型
          </button>
          <button disabled={!ready || busy || indexing} onClick={() => void act(() => rpc({ op: "unload" }))}>
            卸载模型
          </button>
          <label>
            批量{" "}
            <select value={batch} onChange={(e) => setBatch(Number(e.target.value))}>
              {[1, 2, 4, 8].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          <button
            disabled={!ready || busy || indexing || status?.resumable}
            onClick={() => void act(() => rpc({ op: "start", batch, retry: false }))}
          >
            建立索引
          </button>
          {status?.resumable && <button disabled={!ready || busy || indexing} onClick={() => void act(() => rpc({ op: "resume" }))}>继续上次分析</button>}
          <button
            disabled={busy || status?.state !== "running"}
            onClick={() => void act(() => rpc({ op: "pause" }))}
          >
            暂停
          </button>
          <button
            disabled={busy || !(status?.state === "running" || status?.resumable)}
            onClick={() => void act(() => rpc({ op: "cancel" }))}
          >
            取消任务
          </button>
          <button
            disabled={!ready || busy || indexing || !status?.failed || status?.resumable}
            onClick={() => void act(() => rpc({ op: "start", batch, retry: true }))}
          >
            重试失败项
          </button>
        </div>
        <p>
          实际设备 {health?.info?.device ?? "未就绪"} {health?.info?.gpu_name} · SigLIP{" "}
          {health?.info?.semantic_loaded ? "已加载" : "未加载"}
          {health?.info?.memory &&
            ` · 当前 GPU 总占用 ${Math.round((health.info.memory.total_bytes - health.info.memory.free_bytes) / 1048576)} MiB · Worker 当前 ${Math.round(health.info.memory.allocated_bytes / 1048576)} MiB · Worker 峰值 ${Math.round(health.info.memory.peak_allocated_bytes / 1048576)} MiB`}
        </p>
        <p role="status">
          {aiMessage(status?.state ?? "检测中")} · 当前图库已索引 {status?.processed ?? 0} / {status?.total ?? 0} · 待处理 {status?.pending ?? 0} · 失败{" "}
          {status?.failed ?? 0}
        </p>
      </details>
      <form
        className="review-tools"
        onSubmit={(e) => {
          e.preventDefault();
          search();
        }}
      >
        <label>
          查找照片{" "}
          <input
            maxLength={512}
            placeholder="例如：山脉和湖泊"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <label>
          EXIF 拍摄自 <input type="date" value={since} onChange={(e) => setSince(e.target.value)} />
        </label>
        <label>
          至 <input type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
        </label>
        <label>
          地点附近{" "}
          <select value={city} onChange={(e) => setCity(e.target.value)}>
            <option value="">不限</option>
            {places.map((p) => (
              <option key={p.label}>{p.label}</option>
            ))}
          </select>
        </label>
        <select aria-label="GPS 条件" value={gps} onChange={(e) => setGps(e.target.value)}>
          <option value="">全部地点信息</option>
          <option value="yes">有 GPS</option>
          <option value="no">无 GPS</option>
        </select>
        <label>
          Top-K{" "}
          <select value={top} onChange={(e) => setTop(Number(e.target.value))}>
            {[10, 40, 100, 200].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <button disabled={!ready || busy || !text.trim()}>搜索</button>
      </form>
      {issue && <p role="alert">{aiMessage(issue)}</p>}
      {result && (
        <>
          <p>
            {result.encodedText
              ? `文本编码输入：${result.encodedText}`
              : "候选依据：与所选照片的图像向量相似"}{" "}
            · {result.photos.length} 个结果
          </p>
          <div className="review-grid">
            {result.photos.slice(page * 12, (page + 1) * 12).map((p) => (
              <Card
                key={p.sha}
                library={library}
                photo={p}
                similar={() => {
                  if (!busy) search(p.sha);
                }}
              />
            ))}
          </div>
          <div className="review-tools">
            <button disabled={!page} onClick={() => setPage(page - 1)}>
              上一页
            </button>
            <span>第 {page + 1} 页</span>
            <button disabled={(page + 1) * 12 >= result.photos.length} onClick={() => setPage(page + 1)}>
              下一页
            </button>
          </div>
        </>
      )}
    </section>
  );
}

export function SemanticPicks({ library }: { library: string }) {
  const [pages, setPages] = useState([""]);
  const [seeds, setSeeds] = useState<{ sha: string; path: string }[]>([]);
  const [seed, setSeed] = useState("");
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setSeed("");
    setPhotos([]);
    setSeeds([]);
    invoke<{ sha: string; path: string }[]>("semantic_library", {
      library,
      request: { op: "seeds", after: pages.at(-1) },
    })
      .then((rows) => {
        if (live) setSeeds(rows);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [library, pages]);
  useEffect(() => {
    let live = true;
    setPhotos([]);
    setError("");
    if (seed)
      invoke<Results>("semantic_library", { library, request: { op: "search", query: { seed, top: 12 } } })
        .then((r) => {
          if (live) setPhotos(r.photos);
        })
        .catch((e) => {
          if (live) setError(String(e));
        });
    return () => {
      live = false;
    };
  }, [library, seed]);
  return (
    <section>
      <h3>相似照片候选</h3>
      <p>依据为真实 SigLIP 图像向量的余弦相似度。选择一张已索引照片作为参考。</p>
      <div className="review-tools">
        <select aria-label="参考照片" value={seed} onChange={(e) => setSeed(e.target.value)}>
          <option value="">选择参考照片</option>
          {seed && !seeds.some((s) => s.sha === seed) && <option value={seed}>当前参考照片</option>}
          {seeds.slice(0, 32).map((s) => (
            <option key={s.sha} value={s.sha}>
              {s.path}
            </option>
          ))}
        </select>
        <button disabled={pages.length === 1} onClick={() => setPages((p) => p.slice(0, -1))}>
          上一页参考照片
        </button>
        <button disabled={seeds.length <= 32} onClick={() => setPages((p) => [...p, seeds[31].sha])}>
          下一页参考照片
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="review-grid">
        {photos.map((p) => (
          <Card key={p.sha} photo={p} library={library} similar={() => setSeed(p.sha)} />
        ))}
      </div>
    </section>
  );
}
