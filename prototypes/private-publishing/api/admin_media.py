"""Safe administrative recovery on the existing media job ledger."""
from typing import Literal
from uuid import UUID

from fastapi import HTTPException
from pydantic import AwareDatetime, BaseModel

from api.media_jobs import checked_source, requeue_media_job
from api.policy import audit

ACTIVE = {"queued", "retrying", "running"}
RECOVERABLE = {
    "worker_lost": "媒体 Worker 失联。请在 Worker 恢复后重试。",
    "processing_timeout": "图片处理超时。请在服务负载降低后重试。",
    "processor_exit": "媒体处理进程提前退出。请在服务恢复后重试。",
    "processor_io": "暂时无法读取素材或写入处理结果。请在存储恢复后重试。",
    "storage_unavailable": "暂时无法连接素材存储。请在存储恢复后重试。",
    "cache_changed": "处理缓存发生变化。可重新生成照片副本。",
}
REPLACE_SOURCE = {
    "input_format", "invalid_jpeg_stream", "byte_limit", "invalid_jpeg", "pixel_limit",
    "dimensions_mismatch", "disallowed_metadata", "unsupported_color",
    "cmyk_requires_icc", "invalid_icc", "input_limit", "object_headers",
    "length_mismatch", "digest_mismatch", "icc_conversion_failed", "source_changed", "object_missing",
}


class MediaAction(BaseModel):
    action: Literal["retry", "cancel"]
    updatedAt: AwareDatetime


def recovery(job):
    if job["state"] in ACTIVE:
        if job["cancelled_at"]:
            return "none", "正在停止处理。"
        if job["state"] == "retrying":
            return "automatic", RECOVERABLE.get(job["last_error"], "服务将自动重试。")
        return "none", ""
    if job["state"] == "cancelled":
        return "resubmit", "处理已取消。确认素材和权限仍有效后，可重新提交处理。"
    if job["state"] in {"failed", "timed_out"}:
        code = job["last_error"]
        if code in RECOVERABLE:
            return "manual", RECOVERABLE[code]
        if code in REPLACE_SOURCE:
            return "replace", "素材不符合发布要求或校验失败。请重新导出照片并创建新版本。"
        if code == "source_unavailable":
            return "none", "素材已不可用。请确认来源权限和上传状态，再从原工作稿创建新版本。"
        if code == "storage_access":
            return "none", "媒体服务无法读取存储中的素材。请联系站点运维检查存储授权。"
        return "none", "当前服务无法处理此素材。请联系站点运维确认媒体服务配置。"
    return "none", ""


def scope(release):
    return release["site_id"], release["gallery_id"], release["id"], release["media_profile_hash"]


def may_operate(db, release):
    if release["state"] not in {"pending_review", "approved"}:
        return False
    return not db.execute("""
        SELECT 1 FROM publication WHERE (site_id, gallery_id, to_release_id) = (%s, %s, %s)
        UNION ALL
        SELECT 1 FROM release_withdrawal WHERE (site_id, gallery_id, release_id) = (%s, %s, %s)
        LIMIT 1
    """, (*scope(release)[:3], *scope(release)[:3])).fetchone()


def admin_media_jobs(db, release, denied, *, owner):
    can_operate = owner and may_operate(db, release)
    rows = db.execute("""
        SELECT j.id, j.source_sha256, j.state, j.attempts, j.max_attempts, j.updated_at,
            j.last_error, j.cancelled_at,
            (SELECT coalesce(max(attempt_number), 0) FROM media_job_attempt
                WHERE job_id = j.id) AS total_attempts
        FROM media_job j
        WHERE (site_id, gallery_id, release_id, profile_hash) = (%s, %s, %s, %s)
          AND state <> 'succeeded' AND NOT (j.source_sha256 = ANY(%s))
        ORDER BY created_at, id
    """, (*scope(release), list(denied))).fetchall()
    result = []
    for job in rows:
        retry_mode, message = recovery(job)
        result.append({
            "id": job["id"], "sourceSha256": job["source_sha256"], "state": job["state"],
            "attempts": job["attempts"], "maxAttempts": job["max_attempts"],
            "totalAttempts": job["total_attempts"],
            "updatedAt": job["updated_at"], "message": message, "recovery": retry_mode,
            "cancelling": job["state"] in ACTIVE and job["cancelled_at"] is not None,
            "canCancel": can_operate and job["state"] in ACTIVE and job["cancelled_at"] is None,
            "canRetry": can_operate and retry_mode in {"manual", "resubmit"},
        })
    return result


def change_media_job(db, release, actor, job_id: UUID, data: MediaAction):
    if not may_operate(db, release):
        raise HTTPException(409, "此版本已发布、已撤回或不在可处理状态。")
    job = db.execute("""
        SELECT * FROM media_job WHERE (site_id, gallery_id, release_id, profile_hash, id) =
            (%s, %s, %s, %s, %s) FOR UPDATE
    """, (*scope(release), job_id)).fetchone()
    if job is None or checked_source(db, job) is None:
        raise HTTPException(404, "可操作的媒体任务不存在，或素材权限已变化。")
    if job["updated_at"] != data.updatedAt:
        raise HTTPException(409, "任务状态已变化。请刷新媒体状态后继续。")
    if data.action == "retry":
        if recovery(job)[0] not in {"manual", "resubmit"}:
            raise HTTPException(409, "此任务当前无法重新处理。请查看任务说明。")
        if not requeue_media_job(db, job):
            raise HTTPException(409, "上一轮处理正在停止。请稍后刷新。")
    else:
        if job["state"] not in ACTIVE or job["cancelled_at"]:
            raise HTTPException(409, "此任务已停止或处理完毕。")
        db.execute("""
            UPDATE media_job SET cancelled_at = clock_timestamp(), updated_at = clock_timestamp(),
                state = CASE WHEN state = 'running' THEN state ELSE 'cancelled' END
            WHERE id = %s
        """, (job_id,))
    audit(db, release["site_id"], actor["id"], "media." + data.action, job_id)
    return {"accepted": True}
