"""Probe only connection descriptors made by an isolated --trial executable.
Never read the user's profile or query the library directly. No model calls.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tomllib

ROOT = Path(__file__).resolve().parent.parent
folder = Path(sys.argv[1]).resolve()
assert __debug__ and os.name == "nt"
assert folder.parent.parent == (ROOT / ".local" / "check").resolve()
assert re.fullmatch(r"trial-[a-f0-9]{32}", folder.parent.name)
assert re.fullmatch(r"Coclon-[a-f0-9]{32}", folder.name)
home = folder / "Library"
test = home / "test-client"
with (test / "config.toml").open("rb") as conf:
    first, second = tomllib.load(conf)["mcp_servers"].values()
stage = sys.argv[2]
phrase = "我慢慢意识到，允许停顿会给彼此更多思考空间。" if stage == "submit-personal" else "以后剪辑短片时，我偏好自然的现场声。"
if stage == "submit-name":
    phrase = "请记住我叫小周"
edited = "短片转场时保留现场声，人物对白除外。"
runtime = next((folder / "Runtime").glob("*/node.exe")).resolve()
assert runtime.is_relative_to(folder)
for spec in (first, second):
    assert Path(spec["command"]).resolve() == runtime
    assert spec["args"] == ["--disable-warning=ExperimentalWarning", str(runtime.parent / "bin" / "adapter.mjs"), "mcp", str(home)]
    assert list(spec["env"]) == ["COCLON_CONNECTION"]
    assert re.fullmatch("[0-9a-f]{64}", spec["env"]["COCLON_CONNECTION"])


def invoke(assignment, tool, args):
    frames = [
        {"jsonrpc": "2.0", "method": "initialize", "id": 1, "params": {"protocolVersion": "2025-06-18",
            "clientInfo": {"name":"standalone-check","version":"1.0"}, "capabilities": {}}},
        {"jsonrpc": "2.0", "method": "notifications/initialized"},
        {"jsonrpc": "2.0", "method": "tools/call", "id": 2, "params": {"name": "coclon_"+tool, "arguments":args}},
    ]
    result = subprocess.run([assignment["command"], *assignment["args"]], cwd=folder,
                            input=("\n".join(map(json.dumps, frames))+"\n").encode(),
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=8,
                            env={"SystemRoot": os.environ["SystemRoot"], **assignment["env"]},
                            creationflags=subprocess.CREATE_NO_WINDOW)
    assert result.returncode == 0 and not result.stderr
    replies = result.stdout.splitlines()
    assert len(replies) == 2 and json.loads(replies[0])["result"]["serverInfo"]["version"] == "1.11.0"
    data = json.loads(replies[-1])["result"]
    assert not data.get("isError")
    return json.loads(data["content"][0]["text"])


def hook_event(name):
    listeners = json.loads((test / "hooks.json").read_text(encoding="utf-8"))["hooks"]
    assert listeners[name][0]["hooks"][0]["async"] is True
    cmd = listeners[name][0]["hooks"][0]["command"]
    token = cmd.rsplit(" ", 1)[-1]
    assert re.fullmatch("[0-9a-f]{64}", token)
    executable = runtime.as_posix()
    assert re.match(r'^[a-zA-Z]:/', executable)
    expected = f'{executable[:3]}"{executable[3:]}" --disable-warning=ExperimentalWarning "{(runtime.parent/"bin"/"adapter.mjs").as_posix()}" hook "{home.as_posix()}" {token}'
    assert cmd == expected
    data = {"cwd":str(folder), "hook_event_name":name, "session_id":"finished-exe", "prompt":phrase if name=="UserPromptSubmit" else ""}
    run = subprocess.run('"'+os.environ["COMSPEC"]+'" /d /s /c "'+cmd+'"', cwd=folder, input=json.dumps(data).encode(),
                         env={"SystemRoot":os.environ["SystemRoot"]}, creationflags=subprocess.CREATE_NO_WINDOW,
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=8)
    assert not run.returncode and not run.stderr and json.loads(run.stdout) == {}


if stage in ("submit", "submit-personal", "submit-name"):
    assert invoke(first,"list_skills",{})["skills"] == []
    hook_event("UserPromptSubmit")
    assert invoke(second,"recall",{"query":"现场声 停顿 小周"})["items"] == []
    if stage != "submit-name":
        hook_event("Stop")
    print("PASS configured A hook and active B cannot read a pending preference")
elif stage == "edited":
    seen = invoke(second,"recall",{"query":"现场声"})["items"]
    assert len(seen)==1 and seen[0]["body"]==edited
    assert "evidence" not in seen[0] and phrase not in json.dumps(seen,ensure_ascii=False)
    print("PASS second installed client reads exactly the edited version")
elif stage in ("undone","private"):
    assert invoke(second,"recall",{"query":"现场声 停顿 小周"})["items"] == []
    assert invoke(first,"recall",{"query":"现场声 停顿 小周"})["items"] == []
    print("PASS both installed clients lost access after UI undo" if stage=="undone" else "PASS private content invisible to either client")
else:
    raise ValueError("Invalid phase")
