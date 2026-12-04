from __future__ import annotations

import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


PI_SUBAGENT_PREFIX = "pi:"
_SCAN_INTERVAL_S = 1.0
_RECENT_HISTORY_WINDOW_S = 24 * 60 * 60


def is_pi_subagent_id(subagent_id: str) -> bool:
    return str(subagent_id or "").startswith(PI_SUBAGENT_PREFIX)


def pi_task_id_from_subagent(subagent_id: str) -> str:
    raw = str(subagent_id or "").strip()
    if raw.startswith(PI_SUBAGENT_PREFIX):
        return raw[len(PI_SUBAGENT_PREFIX):].strip()
    return raw


def pi_subagent_id(task_id: str) -> str:
    clean = str(task_id or "").strip()
    return clean if clean.startswith(PI_SUBAGENT_PREFIX) else f"{PI_SUBAGENT_PREFIX}{clean}"


def _process_alive(pid: int | None) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    if os.name == "nt":
        try:
            out = subprocess.run(
                ["tasklist", "/FI", f"PID eq {pid}", "/NH"],
                capture_output=True,
                text=True,
                timeout=2,
            ).stdout
            return str(pid) in out
        except Exception:
            return False
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    try:
        out = subprocess.run(
            ["ps", "-o", "stat=", "-p", str(pid)],
            capture_output=True,
            text=True,
            timeout=2,
        ).stdout.strip()
    except Exception:
        return True
    return bool(out) and not out.startswith("Z")


def _kill_process_group(pid: int, force: bool = False) -> bool:
    if not _process_alive(pid):
        return False
    if os.name == "nt":
        try:
            subprocess.run(
                ["taskkill", "/PID", str(pid), "/T", "/F"],
                capture_output=True,
                text=True,
                timeout=5,
            )
            return True
        except Exception:
            return False
    sig = signal.SIGKILL if force else signal.SIGTERM
    try:
        os.killpg(pid, sig)
    except OSError:
        try:
            os.kill(pid, sig)
        except OSError:
            return False
    if not force:
        deadline = time.time() + 1.5
        while _process_alive(pid) and time.time() < deadline:
            time.sleep(0.08)
        if _process_alive(pid):
            try:
                os.killpg(pid, signal.SIGKILL)
            except OSError:
                try:
                    os.kill(pid, signal.SIGKILL)
                except OSError:
                    pass
    try:
        os.waitpid(pid, os.WNOHANG)
    except OSError:
        pass
    return True


def _write_meta_atomic(task_dir: Path, meta: dict[str, Any]) -> None:
    tmp = task_dir / "meta.json.tmp"
    tmp.write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, task_dir / "meta.json")


def _read_meta(task_dir: Path) -> dict[str, Any] | None:
    meta_path = task_dir / "meta.json"
    if not meta_path.is_file():
        return None
    try:
        data = json.loads(meta_path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def _infer_meta_ended_at(task_dir: Path, meta: dict[str, Any]) -> float:
    ended = float(meta.get("ended") or 0)
    if ended > 0:
        return ended
    events = task_dir / "events.jsonl"
    if events.is_file():
        try:
            return float(events.stat().st_mtime)
        except OSError:
            pass
    started = float(meta.get("started") or 0)
    return started if started > 0 else time.time()


def _finalize_dead_running_meta(task_dir: Path, meta: dict[str, Any]) -> dict[str, Any]:
    """pid 已死而 meta 仍写 running 时落盘为 exited。

    hermes-pi-tool 的 daemon watcher 随宿主重启消失后，磁盘会残留幽灵 running；
    Studio bridge 扫描时必须收口，不能仅靠会话打开后的事件流。
    """
    if str(meta.get("status") or "").lower() != "running":
        return meta
    pid = int(meta.get("pid") or 0)
    if _process_alive(pid):
        return meta
    next_meta = dict(meta)
    next_meta["status"] = "exited"
    next_meta["ended"] = _infer_meta_ended_at(task_dir, next_meta)
    next_meta["cleanup_reason"] = next_meta.get("cleanup_reason") or "stale_running_dead_pid"
    try:
        _write_meta_atomic(task_dir, next_meta)
        print(
            f"[hermes_bridge] 已收口失效 pi 任务元数据，任务 {next_meta.get('id') or task_dir.name}，"
            f"pid={pid}，原因: 进程已退出仍标记 running",
            file=sys.stderr,
            flush=True,
        )
    except Exception as exc:
        print(
            f"[hermes_bridge] 收口失效 pi 任务元数据失败，任务 {task_dir.name}，pid={pid}，原因: {exc}",
            file=sys.stderr,
            flush=True,
        )
        return meta
    return next_meta


def _extract_goal_from_task_dir(task_dir: Path, meta: dict[str, Any]) -> str:
    explicit = re.sub(r"\s+", " ", str(meta.get("goal") or "")).strip()
    if explicit:
        return explicit[:140]
    task_md = task_dir / "task.md"
    if task_md.is_file():
        try:
            for raw_line in task_md.read_text(encoding="utf-8", errors="replace").splitlines():
                line = raw_line.strip()
                if not line or line.startswith("```") or line.startswith("---"):
                    continue
                line = re.sub(r"^#+\s*", "", line)
                line = re.sub(r"^[-*•]\s*", "", line)
                line = re.sub(r"\s+", " ", line).strip()
                if line:
                    return line[:140]
        except Exception:
            pass
    repo = str(meta.get("repo") or "").strip()
    if repo:
        return f"pi · {Path(repo).name}"
    return f"pi · {meta.get('id') or task_dir.name}"


def _summarize_tool_args(tool_name: str, args: Any) -> str:
    if not isinstance(args, dict):
        return ""
    for key in ("command", "path", "file_path", "pattern", "query", "url"):
        val = args.get(key)
        if isinstance(val, str) and val.strip():
            compact = re.sub(r"\s+", " ", val).strip()
            return compact[:120]
    try:
        compact = json.dumps(args, ensure_ascii=False)
        return compact[:100]
    except Exception:
        return ""


def _extract_tool_result_preview(result: Any) -> str:
    if isinstance(result, dict):
        content = result.get("content")
        if isinstance(content, list):
            parts: list[str] = []
            for item in content:
                if isinstance(item, dict) and item.get("type") == "text":
                    txt = str(item.get("text") or "").strip()
                    if txt:
                        parts.append(txt)
            if parts:
                return re.sub(r"\s+", " ", " ".join(parts)).strip()[:160]
    if isinstance(result, str) and result.strip():
        return re.sub(r"\s+", " ", result).strip()[:160]
    return ""


def _meta_matches_session(meta: dict[str, Any], session_id: str) -> bool:
    if not session_id:
        return False
    for key in ("session_id", "session_key"):
        val = str(meta.get(key) or "").strip()
        if not val:
            continue
        if val == session_id:
            return True
        if ":" in val and val.rsplit(":", 1)[-1] == session_id:
            return True
    return False


@dataclass
class _TrackedPiTask:
    task_id: str
    session_id: str
    task_dir: Path
    pid: int = 0
    model: str = ""
    repo: str = ""
    role: str = "dev"
    goal: str = ""
    timeout_s: int = 560
    started_at: float = 0.0
    status: str = "running"
    offset: int = 0
    started_emitted: bool = False
    completed_emitted: bool = False
    should_notify_on_exit: bool = False
    notified: bool = False
    turns: int = 0
    tool_count: int = 0
    tool_errors: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    cost_usd: float = 0.0
    last_tool: str = ""
    active_tool: str = ""
    active_tool_args: dict[str, Any] = field(default_factory=dict)
    final_text: str = ""
    aborted: bool = False
    task_index: int = 0
    task_count: int = 1


class PiTasksBridge:
    """将当前 profile 下 <HERMES_HOME>/cache/pi-tasks 的实时事件流桥接为 Studio subagent.* 事件。"""

    def __init__(self, hermes_home_getter) -> None:
        self._hermes_home_getter = hermes_home_getter
        self._lock = threading.RLock()
        self._tasks: dict[str, _TrackedPiTask] = {}
        self._task_session_overrides: dict[str, str] = {}
        self._suppressed_notifications: set[str] = set()
        self._pending_notifications: dict[str, dict[str, Any]] = {}
        self._claimed_notifications: dict[tuple[str, str], dict[str, Any]] = {}
        self._last_scan_at = 0.0
        # 启动即扫描收尸：不依赖会话打开，也不依赖已死的 hermes-pi-tool watcher
        try:
            self.reap_stale()
        except Exception as exc:
            print(
                f"[hermes_bridge] 启动时收口失效 pi 任务失败，原因: {exc}",
                file=sys.stderr,
                flush=True,
            )

    def _tasks_root(self) -> Path:
        return Path(self._hermes_home_getter()) / "cache" / "pi-tasks"

    def reap_stale(self) -> list[str]:
        """扫描磁盘上 running+死 pid 的 meta，落盘为 exited，返回已收口任务 id。"""
        with self._lock:
            root = self._tasks_root()
            if not root.is_dir():
                return []
            try:
                entries = sorted(root.iterdir(), key=lambda p: p.name)
            except OSError:
                return []
            reaped: list[str] = []
            for task_dir in entries:
                if not task_dir.is_dir():
                    continue
                meta = _read_meta(task_dir)
                if not meta:
                    continue
                before = str(meta.get("status") or "").lower()
                after = _finalize_dead_running_meta(task_dir, meta)
                if before == "running" and str(after.get("status") or "").lower() != "running":
                    reaped.append(str(after.get("id") or task_dir.name))
            return reaped

    def _recompute_session_positions(self, session_id: str) -> None:
        session_tasks = [
            t for t in self._tasks.values()
            if t.session_id == session_id
        ]
        if not session_tasks:
            return
        active = [t for t in session_tasks if t.status == "running"]
        group = active if active else session_tasks
        ordered = sorted(group, key=lambda t: (t.started_at, t.task_id))
        count = max(1, len(ordered))
        for idx, task in enumerate(ordered):
            task.task_index = idx
            task.task_count = count

    def _bind_session_id_to_meta(self, task_dir: Path, session_id: str) -> None:
        if not session_id:
            return
        meta = _read_meta(task_dir)
        if not meta:
            return
        if str(meta.get("session_id") or "").strip() == session_id:
            return
        meta["session_id"] = session_id
        if not str(meta.get("session_key") or "").strip():
            meta["session_key"] = session_id
        try:
            _write_meta_atomic(task_dir, meta)
        except Exception as exc:
            print(
                f"[hermes_bridge] 回写 pi 任务会话标识失败，任务 {task_dir.name}，会话 {session_id}，原因: {exc}",
                file=sys.stderr,
                flush=True,
            )

    def register_task(
        self,
        session_id: str,
        task_id: str,
        *,
        meta_hint: dict[str, Any] | None = None,
        notify_on_exit: bool = True,
    ) -> list[dict[str, Any]]:
        """在 pi_dispatch_start/steer 返回时立即登记任务并返回首帧 subagent.* 事件。"""
        clean_session = str(session_id or "").strip()
        clean_id = pi_task_id_from_subagent(task_id)
        if not clean_session or not clean_id:
            return []
        task_dir = self._tasks_root() / clean_id
        with self._lock:
            self._task_session_overrides[clean_id] = clean_session
            if task_dir.is_dir():
                self._bind_session_id_to_meta(task_dir, clean_session)
            meta = _read_meta(task_dir) or dict(meta_hint or {})
            existing = self._tasks.get(clean_id)
            if existing is None:
                tracked = _TrackedPiTask(
                    task_id=clean_id,
                    session_id=clean_session,
                    task_dir=task_dir,
                    pid=int(meta.get("pid") or 0),
                    model=str(meta.get("model") or ""),
                    repo=str(meta.get("repo") or ""),
                    goal=_extract_goal_from_task_dir(task_dir, meta),
                    started_at=float(meta.get("started") or time.time()),
                    status="running",
                    should_notify_on_exit=notify_on_exit,
                )
                self._tasks[clean_id] = tracked
            else:
                existing.session_id = clean_session
                existing.pid = int(meta.get("pid") or existing.pid or 0)
                existing.model = str(meta.get("model") or existing.model)
                existing.repo = str(meta.get("repo") or existing.repo)
                existing.goal = _extract_goal_from_task_dir(task_dir, meta) or existing.goal
                existing.status = "running"
                existing.completed_emitted = False
                existing.notified = False
                existing.should_notify_on_exit = notify_on_exit
                tracked = existing
            self._suppressed_notifications.discard(pi_subagent_id(clean_id))
            self._recompute_session_positions(clean_session)
            return self._advance_task(tracked)

    def _discover_tasks(self, session_ids: set[str], force: bool = False) -> None:
        now = time.time()
        if not force and (now - self._last_scan_at) < _SCAN_INTERVAL_S:
            return
        self._last_scan_at = now
        root = self._tasks_root()
        if not root.is_dir():
            return
        try:
            entries = sorted(root.iterdir(), key=lambda p: p.name)
        except OSError:
            return
        for task_dir in entries:
            if not task_dir.is_dir():
                continue
            task_id = task_dir.name
            meta = _read_meta(task_dir)
            if not meta:
                continue
            # 先收口幽灵 running，再以真实 pid 存活判定是否仍在跑
            meta = _finalize_dead_running_meta(task_dir, meta)
            pid = int(meta.get("pid") or 0)
            started = float(meta.get("started") or 0.0)
            raw_status = str(meta.get("status") or "").lower()
            is_running = _process_alive(pid)
            if not is_running and (now - started) > _RECENT_HISTORY_WINDOW_S:
                continue

            matched_session = self._task_session_overrides.get(task_id, "")
            if not matched_session:
                for sid in session_ids:
                    if _meta_matches_session(meta, sid):
                        matched_session = sid
                        break
            if not matched_session:
                # 若磁盘 meta 带有明确的 session_id，且当前正在运行，也允许纳入跟踪
                candidate = str(meta.get("session_id") or "").strip()
                if candidate and is_running:
                    matched_session = candidate
            if not matched_session:
                continue

            existing = self._tasks.get(task_id)
            if existing is None:
                self._tasks[task_id] = _TrackedPiTask(
                    task_id=task_id,
                    session_id=matched_session,
                    task_dir=task_dir,
                    pid=pid,
                    model=str(meta.get("model") or ""),
                    repo=str(meta.get("repo") or ""),
                    goal=_extract_goal_from_task_dir(task_dir, meta),
                    started_at=started or now,
                    status="running" if is_running else raw_status or "exited",
                    # 仅对本进程观察到仍在运行中的任务开启自动退出唤醒，避免历史旧任务重复触发
                    should_notify_on_exit=is_running,
                )
                self._recompute_session_positions(matched_session)
            else:
                if existing.pid != pid and pid > 0:
                    existing.pid = pid
                    if is_running:
                        existing.status = "running"
                        existing.completed_emitted = False
                        existing.notified = False
                if not existing.goal:
                    existing.goal = _extract_goal_from_task_dir(task_dir, meta)

    def _base_payload(self, task: _TrackedPiTask) -> dict[str, Any]:
        return {
            "subagent_id": pi_subagent_id(task.task_id),
            "pi_task_id": task.task_id,
            "runtime": "pi",
            "mode": "background",
            "task_index": task.task_index,
            "task_count": task.task_count,
            "goal": task.goal,
            "model": task.model,
            "repo": task.repo,
            "tool_count": task.tool_count,
            "api_calls": task.turns,
            "input_tokens": task.input_tokens,
            "output_tokens": task.output_tokens,
            "cost_usd": round(task.cost_usd, 6),
            "started_at": task.started_at,
        }

    def _tail_events_jsonl(self, task: _TrackedPiTask) -> list[dict[str, Any]]:
        ev_path = task.task_dir / "events.jsonl"
        if not ev_path.is_file():
            return []
        try:
            size = ev_path.stat().st_size
            if size < task.offset:
                task.offset = 0
            if size == task.offset:
                return []
            with ev_path.open("rb") as f:
                f.seek(task.offset)
                raw = f.read()
        except OSError:
            return []

        last_nl = raw.rfind(b"\n")
        if last_nl == -1:
            return []
        complete_chunk = raw[: last_nl + 1]
        task.offset += len(complete_chunk)

        emitted: list[dict[str, Any]] = []
        text_buf: list[str] = []
        thinking_buf: list[str] = []

        def flush_buffers() -> None:
            if thinking_buf:
                merged = "".join(thinking_buf)
                thinking_buf.clear()
                if merged:
                    emitted.append({
                        **self._base_payload(task),
                        "event": "subagent.thinking",
                        "text": merged,
                        "status": "running",
                        "timestamp": time.time(),
                    })
            if text_buf:
                merged = "".join(text_buf)
                text_buf.clear()
                if merged:
                    emitted.append({
                        **self._base_payload(task),
                        "event": "subagent.text",
                        "text": merged,
                        "status": "running",
                        "timestamp": time.time(),
                    })

        for line in complete_chunk.decode("utf-8", errors="replace").splitlines():
            if not line.startswith("{"):
                continue
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                continue
            ev_type = obj.get("type")
            if ev_type == "message_update":
                ame = obj.get("assistantMessageEvent")
                if not isinstance(ame, dict):
                    continue
                sub_type = ame.get("type")
                delta = ame.get("delta")
                if sub_type in ("thinking_delta", "reasoning_delta") and isinstance(delta, str) and delta:
                    if text_buf:
                        flush_buffers()
                    thinking_buf.append(delta)
                elif sub_type == "text_delta" and isinstance(delta, str) and delta:
                    if thinking_buf:
                        flush_buffers()
                    text_buf.append(delta)
            elif ev_type == "tool_execution_start":
                flush_buffers()
                tname = str(obj.get("toolName") or "").strip()
                targs = obj.get("args") if isinstance(obj.get("args"), dict) else {}
                task.active_tool = tname
                task.active_tool_args = targs
                arg_preview = _summarize_tool_args(tname, targs)
                progress_text = f"{tname}: {arg_preview}" if arg_preview else tname
                if progress_text:
                    emitted.append({
                        **self._base_payload(task),
                        "event": "subagent.progress",
                        "tool_name": tname,
                        "args": targs,
                        "text": progress_text,
                        "status": "running",
                        "timestamp": time.time(),
                    })
            elif ev_type == "tool_execution_end":
                flush_buffers()
                tname = str(obj.get("toolName") or task.active_tool or "").strip()
                targs = obj.get("args") if isinstance(obj.get("args"), dict) else task.active_tool_args
                is_error = bool(obj.get("isError"))
                task.tool_count += 1
                if is_error:
                    task.tool_errors += 1
                task.last_tool = tname
                task.active_tool = ""
                arg_preview = _summarize_tool_args(tname, targs)
                res_preview = _extract_tool_result_preview(obj.get("result"))
                preview = arg_preview or res_preview
                if is_error and preview:
                    preview = f"[error] {preview}"
                emitted.append({
                    **self._base_payload(task),
                    "event": "subagent.tool",
                    "tool_name": tname,
                    "tool": tname,
                    "name": tname,
                    "args": targs,
                    "arguments": targs,
                    "text": preview,
                    "is_error": is_error,
                    "status": "running",
                    "timestamp": time.time(),
                })
            elif ev_type == "message_end":
                msg = obj.get("message")
                if isinstance(msg, dict) and msg.get("role") == "assistant":
                    task.turns += 1
                    usage = msg.get("usage") or {}
                    task.input_tokens += int(usage.get("input", 0) or 0) + int(usage.get("cacheRead", 0) or 0)
                    task.output_tokens += int(usage.get("output", 0) or 0)
                    cost = usage.get("cost") or {}
                    task.cost_usd += float(cost.get("total") or 0.0)
                    if msg.get("stopReason") == "stop":
                        content = msg.get("content") or []
                        if isinstance(content, list):
                            final_parts = [
                                str(c.get("text") or "")
                                for c in content
                                if isinstance(c, dict) and c.get("type") == "text"
                            ]
                            final_text = "".join(final_parts).strip()
                            if final_text:
                                task.final_text = final_text
            elif ev_type == "agent_settled":
                task.aborted = bool(obj.get("aborted"))

        flush_buffers()
        return emitted

    def _advance_task(self, task: _TrackedPiTask) -> list[dict[str, Any]]:
        events: list[dict[str, Any]] = []
        meta = _read_meta(task.task_dir) or {}
        if meta:
            if meta.get("pid"):
                task.pid = int(meta["pid"])
            if meta.get("model"):
                task.model = str(meta["model"])
            if meta.get("repo"):
                task.repo = str(meta["repo"])
            if meta.get("role"):
                task.role = str(meta["role"])
            if meta.get("goal"):
                task.goal = str(meta["goal"])
            if meta.get("timeout_s"):
                try:
                    task.timeout_s = max(1, int(meta["timeout_s"]))
                except Exception:
                    pass
        # 先收口幽灵 running，再判存活，避免同轮先发 start 再 complete 造成 UI 残留
        if str(meta.get("status") or "").lower() == "running":
            meta = _finalize_dead_running_meta(task.task_dir, meta)
        raw_status = str(meta.get("status") or task.status or "").lower()
        is_alive = _process_alive(task.pid)

        if not task.started_emitted and is_alive:
            task.started_emitted = True
            events.append({
                **self._base_payload(task),
                "event": "subagent.start",
                "status": "running",
                "text": task.goal,
                "timestamp": task.started_at or time.time(),
            })

        events.extend(self._tail_events_jsonl(task))

        if not is_alive and not task.completed_emitted:
            # 进程退出瞬间再补读一次 events.jsonl 与 meta.json，避免遗漏尾部 final_text 或 _watch 状态写入
            events.extend(self._tail_events_jsonl(task))
            latest_meta = _read_meta(task.task_dir)
            if latest_meta:
                meta = latest_meta
                raw_status = str(meta.get("status") or raw_status).lower()
            if raw_status == "running":
                meta = _finalize_dead_running_meta(task.task_dir, meta)
                raw_status = str(meta.get("status") or raw_status).lower()
            task.started_emitted = True
            task.completed_emitted = True
            ended_at = float(meta.get("ended") or time.time())
            duration_s = max(0.0, ended_at - (task.started_at or ended_at))
            timed_out = bool(meta.get("timed_out")) or (
                raw_status != "stopped"
                and not task.aborted
                and not task.final_text
                and task.timeout_s > 0
                and duration_s >= max(1, task.timeout_s - 2)
            )
            if raw_status == "stopped" or task.aborted:
                terminal_status = "interrupted"
            elif timed_out:
                terminal_status = "failed"
            elif task.final_text or raw_status in ("done", "exited", "completed"):
                terminal_status = "completed"
            elif raw_status == "running" and task.tool_count > 0 and task.tool_errors == 0:
                # 消除 _watch 线程 2 秒轮询写入 exited 前的竞态误判
                terminal_status = "completed"
            else:
                terminal_status = "failed"
            task.status = terminal_status
            summary = task.final_text
            if not summary:
                if terminal_status == "interrupted":
                    summary = "已停止"
                elif timed_out:
                    summary = (
                        f"运行超时（达 {task.timeout_s}s 上限，未输出最终汇报；已执行 {task.tool_count} 次工具调用，"
                        f"改动可能已落盘，请调用 pi_dispatch_collect 核查）"
                    )
                elif task.last_tool:
                    summary = f"已退出（最后工具：{task.last_tool}，请调用 pi_dispatch_collect 核查）"
                else:
                    summary = "任务已结束"
            events.append({
                **self._base_payload(task),
                "event": "subagent.complete",
                "status": terminal_status,
                "timed_out": timed_out,
                "summary": summary[:4000],
                "text": summary[:4000],
                "duration_seconds": round(duration_s, 2),
                "completed_at": ended_at,
                "timestamp": ended_at,
            })
            if (
                task.should_notify_on_exit
                and not task.notified
                and raw_status != "stopped"
                and pi_subagent_id(task.task_id) not in self._suppressed_notifications
            ):
                task.notified = True
                delegation_id = pi_subagent_id(task.task_id)
                outcome_label = "timed_out" if timed_out else terminal_status
                self._pending_notifications[delegation_id] = {
                    "delegation_id": delegation_id,
                    "session_id": task.session_id,
                    "status": terminal_status,
                    "message": (
                        f"📥 pi task {task.task_id} finished ({outcome_label}). "
                        f"Run pi_dispatch_collect(id={task.task_id!r}) to inspect results, "
                        f"verify the outcome, and update the task plan (ekko_studio_update_plan) if one is active."
                    ),
                    "event": {
                        "type": "pi_dispatch",
                        "runtime": "pi",
                        "role": task.role,
                        "mode": "background",
                        "delegation_id": delegation_id,
                        "subagent_id": delegation_id,
                        "pi_task_id": task.task_id,
                        "goal": task.goal,
                        "model": task.model,
                        "repo": task.repo,
                        "status": terminal_status,
                        "timed_out": timed_out,
                        "summary": summary[:2000],
                        "duration_seconds": round(duration_s, 2),
                        "tool_count": task.tool_count,
                        "api_calls": task.turns,
                        "input_tokens": task.input_tokens,
                        "output_tokens": task.output_tokens,
                        "cost_usd": round(task.cost_usd, 6),
                        "completed_at": ended_at,
                    },
                }
        elif is_alive:
            task.status = "running"
        return events

    def poll(self, session_ids: set[str], force_scan: bool = False) -> tuple[dict[str, list[dict[str, Any]]], list[dict[str, Any]]]:
        """轮询所有受管 pi 任务，返回 (session_id -> subagent.* 事件列表, 待投递完成通知列表)。"""
        with self._lock:
            self._discover_tasks(session_ids, force=force_scan)
            events_by_session: dict[str, list[dict[str, Any]]] = {}
            for task in list(self._tasks.values()):
                if task.completed_emitted and task.session_id not in session_ids:
                    continue
                emitted = self._advance_task(task)
                if emitted:
                    events_by_session.setdefault(task.session_id, []).extend(emitted)

            notifications: list[dict[str, Any]] = []
            for delegation_id, item in list(self._pending_notifications.items()):
                sid = str(item.get("session_id") or "")
                if session_ids and sid and sid not in session_ids:
                    continue
                claim_id = f"pi-claim-{uuid.uuid4().hex[:12]}"
                self._pending_notifications.pop(delegation_id, None)
                self._claimed_notifications[(delegation_id, claim_id)] = item
                notifications.append({**item, "claim_id": claim_id})
            return events_by_session, notifications

    def complete_notification(self, delegation_id: str, claim_id: str) -> bool:
        with self._lock:
            return self._claimed_notifications.pop((delegation_id, claim_id), None) is not None

    def release_notification(self, delegation_id: str, claim_id: str) -> bool:
        with self._lock:
            item = self._claimed_notifications.pop((delegation_id, claim_id), None)
            if item is None:
                return False
            self._pending_notifications[delegation_id] = item
            return True

    def has_active_for_session(self, session_id: str) -> bool:
        with self._lock:
            self._discover_tasks({session_id})
            for task in self._tasks.values():
                if task.session_id == session_id and task.status == "running":
                    if _process_alive(task.pid):
                        return True
            return False

    def stop_task(self, subagent_id: str, *, force: bool = False) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        """停止单个 pi 工人进程组并立即返回 subagent.complete(interrupted) 事件。"""
        task_id = pi_task_id_from_subagent(subagent_id)
        full_subagent_id = pi_subagent_id(task_id)
        task_dir = self._tasks_root() / task_id
        with self._lock:
            self._suppressed_notifications.add(full_subagent_id)
            self._pending_notifications.pop(full_subagent_id, None)
            meta = _read_meta(task_dir)
            if meta is None:
                raise FileNotFoundError(f"未找到 pi 任务 {task_id}")
            pid = int(meta.get("pid") or 0)
            was_running = _kill_process_group(pid, force=force)
            ended_at = time.time()
            meta["status"] = "stopped"
            meta["ended"] = ended_at
            try:
                _write_meta_atomic(task_dir, meta)
            except Exception as exc:
                print(
                    f"[hermes_bridge] 更新已停止 pi 任务元数据失败，任务 {task_id}，原因: {exc}",
                    file=sys.stderr,
                    flush=True,
                )
            task = self._tasks.get(task_id)
            if task is None:
                session_id = str(
                    self._task_session_overrides.get(task_id)
                    or meta.get("session_id")
                    or meta.get("session_key")
                    or ""
                ).strip()
                task = _TrackedPiTask(
                    task_id=task_id,
                    session_id=session_id,
                    task_dir=task_dir,
                    pid=pid,
                    model=str(meta.get("model") or ""),
                    repo=str(meta.get("repo") or ""),
                    goal=_extract_goal_from_task_dir(task_dir, meta),
                    started_at=float(meta.get("started") or ended_at),
                    status="stopped",
                    started_emitted=True,
                    should_notify_on_exit=False,
                )
                self._tasks[task_id] = task
            task.should_notify_on_exit = False
            task.notified = True
            events = self._advance_task(task)
            return {
                "subagent_id": full_subagent_id,
                "task_id": task_id,
                "session_id": task.session_id,
                "stopped": True,
                "was_running": was_running,
                "pid": pid,
            }, events

    def stop_session_tasks(self, session_id: str) -> tuple[list[str], list[dict[str, Any]]]:
        """停止指定会话下所有运行中的 pi 工人。"""
        stopped_ids: list[str] = []
        all_events: list[dict[str, Any]] = []
        with self._lock:
            self._discover_tasks({session_id}, force=True)
            targets = [
                task.task_id
                for task in self._tasks.values()
                if task.session_id == session_id and (task.status == "running" or _process_alive(task.pid))
            ]
        for task_id in targets:
            try:
                info, events = self.stop_task(task_id)
                stopped_ids.append(info["subagent_id"])
                all_events.extend(events)
            except Exception as exc:
                print(
                    f"[hermes_bridge] 停止会话 {session_id} 的 pi 任务 {task_id} 失败，原因: {exc}",
                    file=sys.stderr,
                    flush=True,
                )
        return stopped_ids, all_events
