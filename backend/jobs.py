"""Background job queue with progress reporting and cancellation."""

from __future__ import annotations

import json
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable

from backend.config import WORKSPACES_DIR
from backend.storage import now


class JobCancelled(Exception):
    pass


class JobManager:
    def __init__(self, max_workers: int = 2):
        self._pool = ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="aurasonic-job")
        self._jobs: dict[str, dict[str, Any]] = {}
        self._flags: dict[str, threading.Event] = {}
        self._cancels: dict[str, Callable[[], None]] = {}
        self._lock = threading.Lock()
        self._local = threading.local()

    def _persist(self, ws_id: str) -> None:
        try:
            p = WORKSPACES_DIR / ws_id / "jobs.json"
            if p.parent.is_dir():
                tmp = p.with_suffix(".json.tmp")
                tmp.write_text(json.dumps(
                    {k: v for k, v in self._jobs.items() if v.get("workspace_id") == ws_id},
                    ensure_ascii=False, indent=2), encoding="utf-8")
                tmp.replace(p)
        except Exception:
            pass

    def submit(self, ws_id: str, kind: str, label: str,
               func: Callable[[Callable[[int, str], None], Callable[[], None]], Any]) -> str:
        jid = uuid.uuid4().hex
        job = {
            "id": jid, "workspace_id": ws_id, "kind": kind, "label": label,
            "status": "queued", "progress": 0, "message": "Đang xếp hàng...",
            "result": None, "error": None, "created_at": now(), "updated_at": now(),
        }
        flag = threading.Event()
        with self._lock:
            self._jobs[jid] = job
            self._flags[jid] = flag
        self._pool.submit(self._run, jid, func)
        return jid

    def _run(self, jid: str, func: Callable) -> None:
        self._local.job_id = jid
        job = self._jobs[jid]
        flag = self._flags[jid]

        def progress(pct: int, msg: str = "") -> None:
            if flag.is_set():
                raise JobCancelled()
            job["progress"] = max(0, min(100, int(pct)))
            if msg:
                job["message"] = msg
            job["updated_at"] = now()
            self._persist(job["workspace_id"])

        def check_cancel() -> None:
            if flag.is_set():
                raise JobCancelled()

        try:
            job["status"] = "running"
            job["message"] = "Đang xử lý..."
            job["updated_at"] = now()
            self._persist(job["workspace_id"])
            result = func(progress, check_cancel)
            if flag.is_set():
                raise JobCancelled()
            job["result"] = result
            job["status"] = "done"
            job["progress"] = 100
            job["message"] = "Hoàn tất"
        except JobCancelled:
            job["status"] = "cancelled"
            job["message"] = "Đã hủy"
        except Exception as exc:  # noqa: BLE001
            job["status"] = "error"
            job["error"] = str(exc)[:600]
            job["message"] = f"Lỗi: {str(exc)[:200]}"
        finally:
            job["updated_at"] = now()
            self._cancels.pop(jid, None)
            self._persist(job["workspace_id"])

    def register_cancel(self, jid: str, fn: Callable[[], None]) -> None:
        with self._lock:
            self._cancels[jid] = fn

    def register_current_cancel(self, fn: Callable[[], None]) -> None:
        jid = getattr(self._local, "job_id", None)
        if jid:
            self.register_cancel(jid, fn)

    def get(self, jid: str, ws_id: str | None = None) -> dict[str, Any] | None:
        job = self._jobs.get(jid)
        if not job:
            return None
        if ws_id and job["workspace_id"] != ws_id:
            return None
        return dict(job)

    def list(self, ws_id: str, limit: int = 30) -> list[dict[str, Any]]:
        return [dict(j) for j in sorted(self._jobs.values(), key=lambda x: x["created_at"], reverse=True)
                if j["workspace_id"] == ws_id][:limit]

    def cancel(self, jid: str, ws_id: str | None = None) -> bool:
        job = self.get(jid, ws_id)
        if not job or job["status"] in ("done", "error", "cancelled"):
            return False
        self._flags[jid].set()
        fn = self._cancels.get(jid)
        if fn:
            try:
                fn()
            except Exception:
                pass
        job["status"] = "cancelled"
        job["message"] = "Đã hủy"
        job["updated_at"] = now()
        return True


jobs = JobManager()
