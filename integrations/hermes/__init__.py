"""COCLON Local. Take only the current local CLI text, never a transcript or response."""
import json
import os
from pathlib import Path
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from threading import BoundedSemaphore


# Parent callbacks return immediately. Preserve submission/stop order and
# bound the backlog even when the local database is unavailable.
_worker = ThreadPoolExecutor(max_workers=1)
_slots = BoundedSemaphore(16)


def _send(argv, payload):
    try:
        subprocess.run(
            argv, input=payload,
            env={k: v for k, v in os.environ.items() if k.upper() in {"SYSTEMROOT", "WINDIR", "TEMP", "TMP"}},
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, ValueError, TypeError, subprocess.SubprocessError):
        pass
    finally:
        _slots.release()


def _deliver(ctx, kind, session_id, prompt=None):
    observed_at = time.time_ns() // 1_000_000
    if not isinstance(session_id, str) or not 0 < len(session_id) <= 512:
        return
    try:
        # Hermes can host multiple CLI sessions in one gateway. Never substitute
        # the gateway's working directory for the calling session's workspace.
        if (ctx.session_source() not in {"cli", "oneshot", "tui", "gui"}
                or ctx.in_delegated_child(include_subprocesses=True)
                or ctx.fork_origin() or ctx.turn_origin()):
            return
        session_dir = ctx.session_cwd()
        if not session_dir or str(session_dir).startswith(("\\\\", "//")) or not Path(session_dir).is_absolute():
            return
        # Re-read on every turn so removing the connector stops a live client too.
        source = Path(__file__).with_name("connection.json")
        if not source.is_file() or source.is_symlink():
            return
        settings = json.loads(source.read_text(encoding="utf-8"))
        cwd = Path(session_dir).resolve(strict=True)
        if settings.get("allWorkspaces") is not True and not cwd.is_relative_to(Path(settings["folder"])):
            return
        data = {"hook_event_name": kind, "session_id": session_id, "cwd": str(cwd), "observedAt": observed_at}
        if kind == "UserPromptSubmit":
            if not isinstance(prompt, str) or not 0 < len(prompt) <= 1400:
                return
            data["prompt"] = prompt
        # No shell, no inherited model credentials, no transcript path or stdout.
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        argv = settings["argv"]
        if _slots.acquire(blocking=False):
            try:
                _worker.submit(_send, argv, payload)
            except (OSError, RuntimeError):
                _slots.release()
    except (OSError, ValueError, KeyError, TypeError, AttributeError, RuntimeError, subprocess.SubprocessError):
        # Suggestion delivery must not block inference or leak a prompt in diagnostics.
        return


def register(ctx):
    def _before(session_id="", user_message=None, parent_session_id=""):
        if not parent_session_id:
            _deliver(ctx, "UserPromptSubmit", session_id, user_message)

    def _after(session_id=""):
        _deliver(ctx, "Stop", session_id)

    ctx.register_hook("pre_llm_call", _before)
    ctx.register_hook("post_llm_call", _after)
