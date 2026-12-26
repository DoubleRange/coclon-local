"""Exercise a real Claude Code CLI and the desktop bridge with a loopback Messages API.

Run on Windows with Python 3.11+, Node, Git for Windows, and a Claude Code executable:
    python -B scripts/check-claude.py path/to/claude.exe
Append the Node 24 executable and DSH lib/bin.js to check cross-client sharing too.
No Claude login, API key, pre-existing configuration or model calls are needed.
"""
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parent.parent
EXE = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / ".local/claude/package/claude.exe"
PROMPT = "以后剪辑短片时，我偏好自然的现场声。"
EDITED = "短片转场时保留现场声，人物对白除外。"


def isolated_environment(home, config, port):
    system = Path(os.environ["SystemRoot"])
    git = Path(os.environ["ProgramFiles"]) / "Git"
    if not (git / "bin/bash.exe").is_file():
        git = Path(shutil.which("git.exe") or "").parent.parent
    assert (git / "bin/bash.exe").is_file(), "Git for Windows required"
    paths = [system / "System32", system, system / "System32/WindowsPowerShell/v1.0", git / "cmd", git / "bin"]
    proxy = "http://127.0.0.1:9"
    env = {
        "HOME": str(home), "USERPROFILE": str(home), "HOMEDRIVE": home.drive, "HOMEPATH": str(home)[2:],
        "APPDATA": str(home / "AppData/Roaming"), "LOCALAPPDATA": str(home / "AppData/Local"),
        "PROGRAMDATA": str(home / "ProgramData"), "TEMP": str(home / "Temp"), "TMP": str(home / "Temp"),
        "SystemRoot": str(system), "WINDIR": str(system), "SystemDrive": system.drive,
        "ProgramFiles": os.environ["ProgramFiles"], "COMSPEC": str(system / "System32/cmd.exe"),
        "PATH": os.pathsep.join(map(str, paths)), "PATHEXT": ".EXE;.COM;.BAT;.CMD",
        "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "NUL", "GIT_TERMINAL_PROMPT": "0",
        "CLAUDE_CONFIG_DIR": str(config), "CLAUDE_CODE_GIT_BASH_PATH": str(git / "bin/bash.exe"),
        "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{port}", "ANTHROPIC_AUTH_TOKEN": "local-only",
        "NO_PROXY": "localhost,127.0.0.1", "HTTP_PROXY": proxy, "HTTPS_PROXY": proxy, "ALL_PROXY": proxy,
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1", "CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1",
        "DISABLE_TELEMETRY": "1", "DISABLE_ERROR_REPORTING": "1", "DISABLE_AUTOUPDATER": "1",
        "DISABLE_NON_ESSENTIAL_MODEL_CALLS": "1", "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS": "1",
        "ENABLE_TOOL_SEARCH": "false", "NO_COLOR": "1", "CI": "true", "API_TIMEOUT_MS": "10000",
    }
    for key in ("APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "TEMP", "CLAUDE_CONFIG_DIR"):
        Path(env[key]).mkdir(parents=True, exist_ok=True)
    return env


@contextmanager
def desktop(env, library):
    with subprocess.Popen(
        [shutil.which("node"), "--disable-warning=ExperimentalWarning", ROOT / "bin/desktop.mjs", library],
        cwd=ROOT, env={**env, "COCLON_ISOLATED": "1"}, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        creationflags=subprocess.CREATE_NO_WINDOW,
    ) as proc:
        def call(op, **args):
            proc.stdin.write(json.dumps({"op": op, "args": args}).encode() + b"\n")
            proc.stdin.flush()
            result = json.loads(proc.stdout.readline())
            assert result["ok"], f"Bridge operation failed: {op}"
            return result["value"]
        try:
            yield call
        finally:
            proc.stdin.close()
            assert proc.wait(8) == 0


class Messages(BaseHTTPRequestHandler):
    """Request recall once. The CLI must run the tool and return its result over HTTP."""
    def log_message(self, *args):
        pass

    def reply(self, status, data, kind="application/json"):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        if not 0 < length < 5_000_000 or self.headers.get("Authorization") != "Bearer local-only":
            return self.reply(400, b"{}")
        request = json.loads(self.rfile.read(length))
        path = self.path.partition("?")[0]
        if path == "/v1/messages/count_tokens":
            return self.reply(200, b'{"input_tokens":100}')
        if path != "/v1/messages" or not request.get("stream"):
            return self.reply(404, b"{}")

        # The stub emits only the tool call and a constant final message.
        # It has no handle to the library or its approval operations.
        entry = self.server.turn
        tools = {tool["name"] for tool in request.get("tools", [])}
        entry["tools"] = tools
        calls = [block for message in request["messages"] if isinstance(message["content"], list)
                 for block in message["content"] if block.get("tool_use_id") == "toolu_local"]
        if entry["tool"] in tools and not calls:
            block = dict(type="tool_use", id="toolu_local", name=entry["tool"], input={})
            delta = dict(type="input_json_delta", partial_json=json.dumps({"query": "现场声"}))
            stop = "tool_use"
        else:
            entry["calls"] = calls
            block = dict(type="text", text="")
            delta = dict(type="text_delta", text="test-finished")
            stop = "end_turn"
        message = dict(id="msg_local", type="message", role="assistant", model=request["model"], content=[],
                       stop_reason=None, stop_sequence=None, usage=dict(input_tokens=10, output_tokens=1))
        chunks = [
            dict(type="message_start", message=message),
            dict(type="content_block_start", index=0, content_block=block),
            dict(type="content_block_delta", index=0, delta=delta),
            dict(type="content_block_stop", index=0),
            dict(type="message_delta", delta=dict(stop_reason=stop, stop_sequence=None), usage=dict(output_tokens=8)),
            dict(type="message_stop"),
        ]
        wire = "".join("event: " + part["type"] + "\ndata: " + json.dumps(part) + "\n\n" for part in chunks)
        self.reply(200, wire.encode(), "text/event-stream")


def dsh_reader(owner, library, work, env):
    runtime, cli = [Path(arg).resolve(strict=True) for arg in sys.argv[2:]]
    link = owner("connect", client="dsh", name="DSH read only", automatic=True, canRead=True, canPropose=False)
    root = library / "test-dsh"
    assert Path(link["root"]) == root and not link["discovery"]
    owner("installClient", id=link["id"], root=str(root), confirm=True)
    provider = ROOT / "scripts/check-dsh-provider.mjs"
    patch = library / "local-provider.yml"
    patch.write_text(json.dumps([
        {"id": "agent-default-model", "config": {"provider": "coclon-qa", "model": "local"}},
        {"insert": [{"id": "coclon-qa", "name": str(provider)}]},
    ], ensure_ascii=False), encoding="utf-8")
    local = {k: v for k, v in env.items() if not k.startswith(("CLAUDE_", "ANTHROPIC_"))}
    local.update(DSH_HOME=str(root), DSH_TELEMETRY_DISABLED="1", USERNAME="COCLON-QA",
                 PATH=str(runtime.parent) + os.pathsep + env["PATH"],
                 COCLON_TEST_TOOL="mcp__" + link["name"] + "__coclon_recall")
    # DSH spells out the escaped cwd in every session filename on Windows.
    reader_work = work.parent / "qa"
    reader_work.mkdir()

    def verify(visible):
        result = subprocess.run([runtime, cli, "headless", "--patch", patch, "查询短片现场声。"],
                                input=b"", env=local, cwd=reader_work, capture_output=True, timeout=45,
                                creationflags=subprocess.CREATE_NO_WINDOW)
        assert result.returncode == 0, "DeepSeek Harness did not complete"
        response = result.stdout.decode("utf-8")
        assert "MCP RESULT" in response and "items" in response and PROMPT not in response
        assert (EDITED in response) == visible
        if not visible:
            assert '"items":[]' in response.replace(" ", "")
    return link["id"], verify


def run(home, server):
    work, outside, library = home / "剪辑 & 原声", home / "outside", home / "Library"
    work.mkdir()
    outside.mkdir()
    config = library / "test-claude"
    env = isolated_environment(home, config, server.server_port)

    def cli(folder, *args):
        res = subprocess.run([EXE, *args], input=b"", env=env, cwd=folder, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, timeout=30, creationflags=subprocess.CREATE_NO_WINDOW)
        assert res.returncode == 0, f"Isolated Claude Code failed with exit code {res.returncode}"
        return res.stdout.decode("utf-8")

    version = cli(work, "--version").strip()
    assert "Claude Code" in version
    print(version, "with isolated settings and deterministic local Messages API")
    settings, profile = config / "settings.json", config / ".claude.json"
    settings.write_text('{"language":"English"}', encoding="utf-8")
    profile.write_text('{"theme":"dark"}', encoding="utf-8")
    with desktop(env, library) as owner:
        link = owner("connect", client="claude", name="Claude Code", automatic=True, folder=str(work),
                     canPropose=True, canRead=True)
        assert Path(link["root"]).resolve() == config.resolve()
        setup = dict(id=link["id"], root=link["root"], confirm=True)
        owner("installClient", **setup)
        installed = json.loads(profile.read_text(encoding="utf-8-sig"))
        assert installed["theme"] == "dark" and link["name"] in installed["mcpServers"]
        events = json.loads(settings.read_text(encoding="utf-8-sig"))["hooks"]
        assert all(events.get(name) for name in ("UserPromptSubmit", "Stop"))
        prefix = f'mcp__{link["name"]}__coclon_'
        expected = {prefix + name for name in ("propose", "recall", "list_skills", "read_skill")}

        def turn(folder, prompt, detached=False):
            tool = prefix + "recall"
            server.turn = {"tool": tool}
            output = json.loads(cli(folder, "--setting-sources", "user", "--model", "claude-sonnet-4-6",
                                    "--permission-mode", "dontAsk", "--tools", "", "--allowedTools", tool,
                                    "--no-session-persistence", "--output-format", "json", "-p", prompt))
            assert not output["is_error"] and output["result"] == "test-finished"
            tools, calls = server.turn["tools"], server.turn["calls"]
            if detached:
                assert not expected.intersection(tools) and not calls
                return
            assert expected <= tools and len(calls) == 1 and not calls[0].get("is_error")
            return json.loads(calls[0]["content"][0]["text"])["items"]

        assert not turn(outside, PROMPT)
        assert not owner("list", status="pending")["count"]
        before = time.monotonic()
        assert not turn(work, PROMPT)
        pending = owner("list", status="pending")
        assert pending["count"] == 1
        row = pending["items"][0]
        # No organization provider is configured in this local fixture. A
        # keyword alone must never create a scene on the owner's behalf.
        assert row["subtype"] == "taste" and row["scenes"] == []
        assert owner("state")["scenes"] == []
        assert owner("detail", id=row["id"])["body"] == PROMPT
        assert owner("state")["links"][0]["lastHook"] > 0
        # Stop brings a candidate forward from the 45 s fallback to about 1.2 s.
        deadline = time.monotonic() + 6
        while not (alert := owner("tick", allowAlert=True).get("alert")):
            assert time.monotonic() < deadline, "No prompt-end reminder"
            time.sleep(0.1)
        assert time.monotonic() - before < 40 and alert["id"] == row["id"] and not alert["preview"]
        print("PASS four tools, excluded directory, UserPromptSubmit, Stop, hidden reminder and pending isolation")

        if len(sys.argv) == 4:
            reader_id, verify_read = dsh_reader(owner, library, work, env)
            verify_read(False)
        approved = owner("decide", id=row["id"], revision=row["revision"], action="approve", scope="agents",
                         changes={"body": EDITED})
        items = turn(work, "查找短片剪辑要求。")
        assert len(items) == 1 and items[0]["title"] == items[0]["body"] == EDITED
        assert PROMPT not in json.dumps(items, ensure_ascii=False) and "evidence" not in items[0]
        if len(sys.argv) == 4:
            verify_read(True)
        owner("decide", id=row["id"], revision=approved["revision"], action="undo")
        assert not turn(work, "再查一次短片剪辑要求。")
        if len(sys.argv) == 4:
            verify_read(False)
            owner("detachClient", id=reader_id, confirm=True)
            owner("revoke", id=reader_id)
            print("PASS Claude Code to read-only DeepSeek Harness: pending, edited approval and undo")
        print("PASS real Claude Code tool_use and tool_result, approved edits only, undo prevents future reads")

        # The CLI migrates its own settings between sessions. Compare its last
        # saved profile, not the bootstrap file, when checking the uninstall.
        before_detach = json.loads(profile.read_text(encoding="utf-8-sig"))
        del before_detach["mcpServers"][link["name"]]
        if not before_detach["mcpServers"]:
            del before_detach["mcpServers"]
        owner("detachClient", **setup)
        owner("revoke", id=link["id"])
        after = json.loads(profile.read_text(encoding="utf-8-sig"))
        assert after == before_detach
        prefs = json.loads(settings.read_text(encoding="utf-8-sig"))
        assert prefs["language"] == "English" and not any(prefs.get("hooks", {}).values())
        turn(work, "以后拍短片时，我更喜欢自然光。", detached=True)
        assert owner("list", status="pending")["count"] == 1 and not owner("state")["links"]
        print("PASS detachment removes both events and the MCP service, preceding settings retained")


if __name__ == "__main__":
    if not __debug__ or os.name != "nt" or not EXE.is_file() or not shutil.which("node"):
        raise SystemExit("Use Python with assertions, Node, and a path to claude.exe on Windows")
    with TemporaryDirectory(prefix="CC-QA-") as tmp, ThreadingHTTPServer(("127.0.0.1", 0), Messages) as api:
        threading.Thread(target=api.serve_forever, daemon=True).start()
        try:
            run(Path(tmp), api)
        finally:
            api.shutdown()
