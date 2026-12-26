"""Optional hook boundary check. Run with the Python interpreter of Hermes Agent."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import time
from unittest.mock import Mock, patch


def verify(home):
    # Exercise upstream dispatch filtering with a populated transcript. No actual
    # model, connection files, subprocesses, or account credentials are needed.
    from agent.delegation_context import DELEGATED_CHILD_ENV_MARKER, delegated_child_context
    from hermes_cli.plugin_session import in_delegated_child
    from hermes_cli.plugins_dispatch import PluginDispatchMixin

    package = Path(__file__).resolve().parents[1] / "integrations" / "hermes" / "__init__.py"
    spec = importlib.util.spec_from_file_location("coclon_test", package)
    plugin = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(plugin)
    plugin.__file__ = str(home / "__init__.py")
    project = home / "授权目录"
    project.mkdir()
    config = home / "connection.json"
    config.write_text(json.dumps({"folder": str(project), "argv": ["probe"]}), encoding="utf-8")
    hooks = {}
    ctx = Mock()
    ctx.register_hook.side_effect = hooks.__setitem__
    ctx.session_source.return_value = "cli"
    ctx.session_cwd.return_value = str(project)
    ctx.in_delegated_child = in_delegated_child
    ctx.fork_origin.return_value = ""
    ctx.turn_origin.return_value = None
    plugin.register(ctx)

    def invoke(event="pre_llm_call", **fields):
        payload = dict(session_id="local", user_message="current", final_response="response",
                       conversation_history=[{"role": "user", "content": "past"},
                                             {"role": "assistant", "content": "response"}])
        PluginDispatchMixin._invoke_hook_callback(hooks[event], {**payload, **fields})

    with patch.object(plugin.subprocess, "run") as run:
        start = time.time_ns() // 1_000_000
        invoke()
        invoke("post_llm_call")
        end = time.time_ns() // 1_000_000
        plugin._worker.submit(lambda: None).result(timeout=3)
        payloads = [json.loads(call.kwargs["input"]) for call in run.call_args_list]
        assert all(start <= event.pop("observedAt") <= end for event in payloads)
        base = {"session_id": "local", "cwd": str(project.resolve())}
        assert payloads == [
            dict(base, hook_event_name="UserPromptSubmit", prompt="current"),
            dict(base, hook_event_name="Stop"),
        ]
        run.reset_mock()
        invoke(parent_session_id="parent")
        invoke(user_message=None)
        invoke(user_message=[{"type": "text", "text": "attachment"}])
        invoke(user_message="x" * 1401)
        with delegated_child_context("child"):
            invoke()
            invoke("post_llm_call")
        with patch.dict(os.environ, {DELEGATED_CHILD_ENV_MARKER: str(home)}):
            assert not in_delegated_child() and in_delegated_child(include_subprocesses=True)
            invoke()
            invoke("post_llm_call")
        for field, value in [("session_source", "tool"),
                             ("fork_origin", "background_review"), ("turn_origin", "delegation_result"),
                             ("session_cwd", str(home))]:
            method = getattr(ctx, field)
            original = method.return_value
            method.return_value = value
            invoke()
            invoke("post_llm_call")
            method.return_value = original
        config.unlink()
        invoke()
        invoke("post_llm_call")
        plugin._worker.submit(lambda: None).result(timeout=3)
        run.assert_not_called()
    print("PASS upstream dispatch omitted history, responses, delegated turns, subprocesses and detached hooks")


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1] / ".local" / "hermes"
    root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root) as directory:
        clean = {k: v for k, v in os.environ.items() if k.upper() in {"SYSTEMROOT", "PATH", "WINDIR"}}
        clean.update({k: directory for k in ("USERPROFILE", "LOCALAPPDATA", "APPDATA", "HERMES_HOME", "HOME", "TMP", "TEMP")})
        with patch.dict(os.environ, clean, clear=True):
            verify(Path(directory))
