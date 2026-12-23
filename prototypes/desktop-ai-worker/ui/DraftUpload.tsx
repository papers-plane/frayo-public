import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { draftTarget } from "./Connection.tsx";
import { mediaProgress, uploadSize, type ReleaseReceipt } from "./publicationMedia.ts";

interface Job {
  id: string;
  state: "queued" | "preparing" | "uploading" | "pending_review" | "failed" | "paused" | "cancelled";
  photos: number;
  processed: number;
  reused: number;
  totalBytes: number;
  uploadedBytes: number;
  failed: number;
  message: string;
  releaseId: string | null;
  selection: { origin: string; account: string; site: string; gallery: string; binding: string };
}

const names: Record<Job["state"], string> = {
  queued: "排队中", preparing: "正在生成副本", uploading: "正在上传及校验",
  pending_review: "待审核", failed: "上传任务有错误", paused: "已暂停", cancelled: "已取消",
};

function receiptLabel(receipt: ReleaseReceipt) {
  if (receipt.withdrawn) return "版本已撤回";
  if (receipt.currentlyPublished) return "已发布";
  if (receipt.state === "approved") return "已审核，待后台发布";
  if (receipt.state === "rejected") return "审核未通过";
  return names.pending_review;
}

export function DraftUpload({ library, keys, all }: { library: string; keys: string[]; all: boolean }) {
  const target = draftTarget(library);
  const [job, setJob] = useState<Job>();
  const [failure, setFailure] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [receipt, setReceipt] = useState<ReleaseReceipt>();
  const running = job && ["queued", "preparing", "uploading"].includes(job.state);
  const selection = job?.selection;
  const canRefresh = job?.state === "pending_review" && job.releaseId && target && selection &&
    target.origin === selection.origin && target.accountId === selection.account && target.siteId === selection.site &&
    target.galleryId === selection.gallery && target.bindingId === selection.binding;
  const current = canRefresh && receipt?.id === job?.releaseId ? receipt : undefined;

  async function refresh() {
    if (!canRefresh || !job?.releaseId || !selection) return;
    setSubmitting(true);
    setFailure("");
    try {
      const status = await invoke<ReleaseReceipt>("server_connection", { server: selection.origin,
        action: { kind: "release", site: selection.site, gallery: selection.gallery, release: job.releaseId } });
      if (status.id !== job.releaseId) throw Error("版本不匹配");
      setReceipt(status);
    } catch (error) {
      setFailure(String(error));
    } finally {
      setSubmitting(false);
    }
  }

  useEffect(() => {
    let mounted = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const current = await invoke<Job | null>("publish_status", { library });
        if (mounted) setJob(current ?? undefined);
      } catch (error) {
        if (mounted) setFailure(String(error));
      } finally {
        if (mounted) timer = setTimeout(poll, 750);
      }
    }
    void poll();
    return () => { mounted = false; clearTimeout(timer); };
  }, [library]);

  async function start(resume: boolean) {
    if (!target && !resume) return;
    setSubmitting(true);
    setFailure("");
    try {
      await invoke("publish_start", {
        library,
        selection: resume ? null : {
          origin: target?.origin, account: target?.accountId, site: target?.siteId,
          gallery: target?.galleryId, binding: target?.bindingId,
          audience: target?.audience === "friends" ? "Friends" : "Public", keys, all,
        },
      });
      const current = await invoke<Job | null>("publish_status", { library });
      setJob(current ?? undefined);
      setAgreed(false);
    } catch (error) {
      setFailure(String(error));
    } finally {
      setSubmitting(false);
    }
  }

  return <section className="review-tools" aria-label="提交发布副本">
    {target && <label>
      <input type="checkbox" checked={agreed} onChange={e => setAgreed(e.target.checked)} />
      确认 {target.audience === "friends" ? "Friends" : "Public"} 目标，只传 480／1280／2560 JPEG 副本，移除所有拍摄元数据
    </label>}
    {!target && <p>请先连接服务器并为此图库绑定发布目标。</p>}
    <button disabled={!target || !agreed || (!all && !keys.length) || running || submitting}
      onClick={() => void start(false)}>生成副本并提交审核</button>
    {running && <button onClick={() => void invoke("publish_pause", { library }).catch(e => setFailure(String(e)))}>暂停上传</button>}
    {(job?.state === "paused" || job?.state === "failed") &&
      <button disabled={submitting} onClick={() => void start(true)}>继续／重试</button>}
    {(job?.state === "paused" || job?.state === "failed") &&
      <button disabled={submitting} onClick={() => void invoke("publish_cancel", { library, job: job.id }).catch(e => setFailure(String(e)))}>取消上传</button>}
    {job && <div role="status">
      <p>{current ? receiptLabel(current) : names[job.state]} · 已处理 {job.processed}/{job.photos} 张 · 复用 {job.reused} 张 · 失败 {job.failed}</p>
      <progress value={job.uploadedBytes} max={Math.max(1, job.totalBytes)} />
      <p>{uploadSize(job.uploadedBytes)} / {uploadSize(job.totalBytes)} 已校验</p>
      {job.releaseId && <p>版本 {job.releaseId}</p>}
      {current?.mediaProcessing?.required && <p>{mediaProgress(current.mediaProcessing)}</p>}
      {job.message && <p>{job.message}</p>}
    </div>}
    {canRefresh && <button disabled={submitting} onClick={() => void refresh()}>刷新媒体状态</button>}
    {failure && <p role="alert">{failure}</p>}
  </section>;
}
