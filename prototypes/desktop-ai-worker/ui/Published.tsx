import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

interface Publication {
  id: number;
  sha: string;
  site: string;
  gallery: string;
  version: string;
  audience: string;
  status: "published" | "withdrawn";
}

export function Published({ library }: { library: string }) {
  const [pages, setPages] = useState([0]);
  const [records, setRecords] = useState<Publication[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    setLoading(true);
    invoke<Publication[]>("publication_history", { library, after: pages.at(-1) })
      .then((rows) => {
        if (live) {
          setRecords(rows);
          setError("");
        }
      })
      .catch((reason) => {
        if (live) {
          setError(String(reason));
          setRecords([]);
        }
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [library, pages]);
  return (
    <section>
      <h2>已发布</h2>
      {error && <p role="alert">{error}</p>}
      {loading ? <p>正在读取版本记录…</p> : !records.length && !error && <p>暂无服务器同步的发布版本。</p>}
      {records.slice(0, 64).map((record) => (
        <article key={record.id}>
          <h3>
            {record.site} / {record.gallery}
          </h3>
          <p>
            {record.version} · {record.audience} · {record.status === "withdrawn" ? "已撤回" : "已发布"}
          </p>
          <small>SHA-256 {record.sha}</small>
        </article>
      ))}
      <div className="review-tools">
        <button disabled={loading || pages.length === 1} onClick={() => setPages((p) => p.slice(0, -1))}>
          上一页
        </button>
        <span>第 {pages.length} 页</span>
        <button
          disabled={loading || records.length < 65}
          onClick={() => setPages([...pages, records[63].id])}
        >
          下一页
        </button>
      </div>
    </section>
  );
}
