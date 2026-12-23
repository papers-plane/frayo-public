"""Independent, single-renderer FRAYO media service."""
import argparse
import asyncio
import json
import logging
import os
import shutil
import subprocess
import sys
from pathlib import Path
from time import monotonic, time
from uuid import UUID

import procrastinate

from api.db import connect
from media_worker import ledger

log = logging.getLogger(__name__)


def cache_root():
    root = Path(os.environ["FRAYO_MEDIA_CACHE"]).resolve()
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    return root


def build_app():
    # Validate the configured scope using the same DSN guard as the API.
    with connect() as db:
        if not db.execute("SELECT to_regclass('procrastinate_jobs') IS NOT NULL AS ready").fetchone()["ready"]:
            raise RuntimeError("Apply the media worker queue schema before starting")
    app = procrastinate.App(connector=procrastinate.PsycopgConnector(
        conninfo=os.environ["FRAYO_PROTO_DSN"], min_size=1, max_size=4, timeout=5,
    ))

    @app.task(name=ledger.TASK, queue=ledger.QUEUE, pass_context=True)
    async def process(context, job_id):
        await process_job(UUID(job_id), context.job.id)

    return app


async def stop_renderer(child):
    if child is not None and child.poll() is None:
        child.kill()
        await asyncio.to_thread(child.wait)


async def process_job(job_id, queue_id):
    job = await asyncio.to_thread(ledger.claim, job_id, queue_id)
    if job is None:
        return
    cache = cache_root()
    staging = cache / ".attempts" / job["lease_owner"]
    child = None
    try:
        deadline = monotonic() + job["timeout_seconds"]
        source, error = await asyncio.to_thread(ledger.inputs, job, cache)
        if error:
            await asyncio.to_thread(ledger.finish, job, cache, staging, outcome="failed", code=error)
            return
        staging.mkdir(mode=0o700, parents=True)
        (staging / "source.json").write_text(json.dumps(source), encoding="utf-8")
        child_environment = dict(os.environ)
        child_environment.pop("FRAYO_PROTO_DSN", None)
        child_environment.update(TMPDIR=str(staging), TEMP=str(staging), TMP=str(staging))
        child = subprocess.Popen(
            [sys.executable, "-m", "media_worker.processor", str(staging)],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            env=child_environment,
        )
        next_heartbeat = monotonic()
        while True:
            now = monotonic()
            if now >= deadline:
                await stop_renderer(child)
                await asyncio.to_thread(ledger.finish, job, cache, staging, outcome="timed_out",
                                        code="processing_timeout", retryable=True)
                return
            if now >= next_heartbeat:
                if not await asyncio.to_thread(ledger.heartbeat, job):
                    await stop_renderer(child)
                    await asyncio.to_thread(ledger.finish, job, cache, staging,
                                            outcome="cancelled", code="cancelled")
                    return
                next_heartbeat = now + 2
            status = child.poll()
            if status is not None:
                if status:
                    await asyncio.to_thread(ledger.finish, job, cache, staging, outcome="failed",
                                            code="processor_exit", retryable=True)
                    return
                break
            await asyncio.sleep(0.1)
        result = json.loads((staging / "result.json").read_text(encoding="utf-8"))
        if "invalid" in result:
            await asyncio.to_thread(ledger.finish, job, cache, staging, outcome="failed", code=result["invalid"])
        elif "transient" in result:
            await asyncio.to_thread(ledger.finish, job, cache, staging, outcome="failed",
                                    code=result["transient"], retryable=True)
        else:
            await asyncio.to_thread(ledger.finish, job, cache, staging, result=result)
    except (OSError, ValueError):
        await asyncio.to_thread(ledger.finish, job, cache, staging, outcome="failed",
                                code="processor_io", retryable=True)
    finally:
        await stop_renderer(child)
        if staging.exists():
            shutil.rmtree(staging)


def sweep_abandoned_staging():
    attempts = cache_root() / ".attempts"
    if not attempts.exists():
        return
    # The configured maximum attempt time is one hour.
    cutoff = time() - 7200
    for path in attempts.iterdir():
        if not path.is_symlink() and path.is_dir() and path.stat().st_mtime < cutoff:
            shutil.rmtree(path, ignore_errors=True)


async def reconcile_and_dispatch():
    while True:
        try:
            await asyncio.to_thread(ledger.reconcile)
            await asyncio.to_thread(ledger.dispatch)
        except Exception as exc:
            # DSN, object paths and credentials stay out of logs.
            log.warning("Queue reconciliation stopped this cycle (%s)", type(exc).__name__)
        await asyncio.sleep(2)


async def run():
    app = build_app()
    sweep_abandoned_staging()
    async with app.open_async():
        dispatcher = asyncio.create_task(reconcile_and_dispatch())
        try:
            await app.run_worker_async(queues=[ledger.QUEUE], concurrency=1,
                                       update_heartbeat_interval=5,
                                       stalled_worker_timeout=ledger.WORKER_STALL_SECONDS)
        finally:
            dispatcher.cancel()
            await asyncio.gather(dispatcher, return_exceptions=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="command", required=True)
    subcommands.add_parser("run")
    subcommands.add_parser("install-queue-schema")
    reprocess = subcommands.add_parser("reprocess")
    reprocess.add_argument("job_id", type=UUID)
    cleanup = subcommands.add_parser("collect")
    cleanup.add_argument("--minimum-age-hours", type=int, default=168)
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO)
    if args.command == "run":
        with asyncio.Runner(loop_factory=asyncio.SelectorEventLoop if sys.platform == "win32" else None) as runner:
            runner.run(run())
    elif args.command == "install-queue-schema":
        ledger.install_queue_schema()
    elif args.command == "reprocess":
        if not ledger.reprocess(args.job_id):
            parser.error("No eligible terminal media job")
    elif args.command == "collect":
        if args.minimum_age_hours < 1:
            parser.error("Minimum age must be at least one hour")
        print(ledger.collect(cache_root(), args.minimum_age_hours * 3600))


if __name__ == "__main__":
    main()
