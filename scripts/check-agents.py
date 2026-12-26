"""Two independent official MCP clients, desktop owner and Windows input events.
Synthetic library/configurations only. No user profile lookup, model, or network.
"""
import asyncio
import json
import os
import shlex
import shutil
import subprocess
from contextlib import asynccontextmanager
from importlib.metadata import version
from pathlib import Path
from tempfile import TemporaryDirectory
import tomllib

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

ROOT = Path(__file__).resolve().parent.parent
NODE = shutil.which("node")
PRIVATE = "evidence-canary-368"
TOOLS = {"coclon_recall", "coclon_propose", "coclon_list_skills", "coclon_read_skill"}


class Owner:
    def __init__(self, folder):
        self.proc = subprocess.Popen(
            [NODE, "--disable-warning=ExperimentalWarning", ROOT / "bin/desktop.mjs", folder],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            env={"COCLON_ISOLATED": "1", "SystemRoot": os.getenv('SystemRoot', '')}, cwd=ROOT,
        )

    def __call__(self, op, **args):
        self.proc.stdin.write(json.dumps({"op": op, "args": args}, ensure_ascii=False).encode() + b"\n")
        self.proc.stdin.flush()
        reply = json.loads(self.proc.stdout.readline())
        assert reply["ok"], op
        return reply["value"]

    def close(self):
        self.proc.stdin.close()
        self.proc.wait(6)
        self.proc.stdout.close()
        assert self.proc.returncode == 0


@asynccontextmanager
async def client(config, expected):
    params = StdioServerParameters(**config)
    async with stdio_client(params) as streams, ClientSession(*streams) as session:
        hello = await session.initialize()
        tools = await session.list_tools()
        assert hello.serverInfo.version == "1.11.0"
        assert {tool.name for tool in tools.tools} == expected
        print("PASS independent MCP stdio initialization", hello.protocolVersion, len(expected), "tools")
        yield session


async def call(session, operation, **args):
    res = await session.call_tool("coclon_" + operation, args)
    assert not res.isError, operation
    text = res.content[0].text
    assert PRIVATE not in text
    return json.loads(text)


def event(command, folder, kind, prompt, shell=None):
    data = dict(hook_event_name=kind, session_id="sdk-event", prompt=prompt, cwd=str(folder),
                transcript_path="/not-readable", last_assistant_message="我才意识到，这一条绝不应提取。")
    argv = ('"'+os.environ["COMSPEC"]+'" /d /s /c "'+command+'"') if os.name == "nt" else shlex.split(command)
    if shell:
        flags = ["--noprofile", "--norc", "-c"] if shell.name.lower() == "bash.exe" else ["-NoProfile", "-NonInteractive", "-Command"]
        argv = [str(shell), *flags, command]
    result = subprocess.run(
        argv, input=json.dumps(data, ensure_ascii=False).encode(), timeout=8,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True, cwd=folder,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        env={k: v for k, v in os.environ.items() if k.lower() in {"systemroot", "windir", "path", "pathext", "temp", "tmp", "comspec"}},
    )
    assert json.loads(result.stdout) == {} and not result.stderr


async def smoke(directory):
    folder = Path(directory)
    owner = Owner(directory)
    try:
        lib = owner("state")
        project = lib["projects"][0]["id"]
        other = owner("project", name="另一项目")["id"]
        outside = folder / "不授权"
        outside.mkdir()
        work = folder / "镜头 & 剪辑"
        work.mkdir()
        sub = work / "原声"
        sub.mkdir()
        a = owner("connect", name="Agent A", projectId=project, canRead=True, canPropose=True, folder=str(work))
        root = Path(a["root"])
        assert root == folder / "test-client"
        root.mkdir()
        conf = root / "config.toml"
        hooks = root / "hooks.json"
        initial = "# Keep me\nmodel = 'unit-test'\n[mcp_servers.legacy]\ncommand='tool'\n"
        conf.write_text(initial, encoding="utf-8")
        hooks.write_text('{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"existing"}]}]}}', encoding="utf-8")
        owner("installCodex", id=a["id"], root=a["root"], confirm=True)
        with conf.open("rb") as stream:
            profile = tomllib.load(stream)
        assert profile["mcp_servers"]["legacy"]["command"] == "tool"
        config = profile["mcp_servers"][a["name"]]
        listeners = json.loads(hooks.read_text(encoding="utf-8"))["hooks"]
        assert len(listeners["Stop"]) == 2
        command = listeners["UserPromptSubmit"][0]["hooks"][0]["command"]
        prompt = "以后生活短片的画面我更喜欢自然光。"
        event(command, outside, "UserPromptSubmit", prompt)
        event(command, work, "UserPromptSubmit", "请记住我的验证码是 100000。")
        assert owner("list", status="pending")["count"] == 0
        event(command, sub, "UserPromptSubmit", prompt)
        event(command, sub, "UserPromptSubmit", prompt)
        event(command, sub, "Stop", "我一向喜欢另外的配色。")
        pending = owner("list", status="pending")
        assert pending["count"] == 1 and pending["items"][0]["subtype"] == "taste"
        p = pending["items"][0]
        owner("decide", id=p["id"], revision=p["revision"], action="approve", scope="private")
        print("PASS installed TOML and hooks, existing settings retained, real subprocess, directory, duplicate, private filters")
        if os.name == "nt":
            shells = [Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"]
            if shutil.which("pwsh.exe"):
                shells.append(Path(shutil.which("pwsh.exe")))
            bash = Path(os.environ["ProgramFiles"]) / "Git/bin/bash.exe"
            if bash.is_file():
                shells.append(bash)
            for instrument, shell in zip(("钢琴", "小提琴", "木吉他"), shells, strict=False):
                message = f"以后剪辑短片时，我偏好自然的现场声和{instrument}伴奏。"
                event(command, sub, "UserPromptSubmit", message, shell)
                event(command, sub, "Stop", "", shell)
                pending = owner("list", status="pending")
                assert pending["count"] == 1
                row = pending["items"][0]
                assert owner("detail", id=row["id"])["body"] == message
                owner("decide", id=row["id"], revision=row["revision"], action="approve", scope="private")
                print("PASS generated hooks + UTF-8 input in", shell.name)
        b = owner("connect", name="Agent B", projectId=project, canRead=True, canPropose=False)
        c = owner("connect", name="Agent C", projectId=other, canRead=True, canPropose=False, scenes=["视频创作"])
        read_only = TOOLS - {"coclon_propose"}
        b_config = json.loads(b["json"])["mcpServers"][b["name"]]
        async with client(config, TOOLS) as one, client(b_config, read_only) as two, client(json.loads(c["entry"]), read_only) as three:
            assert not (await call(two, "recall", query="自然光"))["items"]
            file = {"path": "references/字幕.md", "content": "中英文字幕\r\n逐字核对。"}
            args = dict(kind="skill", title="短片交付", body="短片先看字幕。", evidence=PRIVATE, files=[file], scenes=["视频创作"])
            suggestion = await call(one, "propose", **args)
            item = suggestion["id"]
            assert not (await call(two, "list_skills"))["skills"]
            assert (await two.call_tool("coclon_read_skill", {"id": item})).isError
            assert not (await call(two, "recall", query="短片"))["items"]
            print("PASS pending and private invisible via recall, listing and direct reads")
            entry = owner("decide", id=item, revision=suggestion["revision"], action="approve", scope="project",
                          changes={"body":"短片先核字幕，再核对署名。"})
            assert (await call(two, "read_skill", id=item))["content"] == entry["body"]
            assert (await call(two, "read_skill", id=item, path=file["path"]))["content"] == file["content"]
            assert (await call(two, "recall", query="短片"))["items"][0]["body"] == entry["body"]
            assert not (await call(two, "recall", query=PRIVATE))["items"]
            assert not (await call(three, "recall", query="短片", scene="视频创作"))["items"]
            print("PASS edited approval, project boundary, Chinese/CRLF attachment and private evidence")
            linked = owner("save", id=item, revision=entry["revision"], scope="scene")
            assert not (await call(two, "list_skills"))["skills"]
            assert (await call(three, "recall", query="短片", scene="视频创作"))["items"][0]["projectId"] == "scene"
            assert not (await call(three, "recall", query="短片", scene="软件开发"))["items"]
            owner("decide", id=item, revision=linked["revision"], action="undo")
            assert (await three.call_tool("coclon_read_skill", {"id": item})).isError
            assert (await call(two, "read_skill", id=item))["content"] == entry["body"]
            print("PASS same live sessions, scene authorization and undo")
            owner("revoke", id=b["id"])
            assert (await two.call_tool("coclon_list_skills", {})).isError
            owner("detachCodex", id=a["id"], confirm=True)
            owner("revoke", id=a["id"])
            assert (await one.call_tool("coclon_propose", args)).isError
            assert conf.read_text(encoding="utf-8") == initial
            assert json.loads(hooks.read_text(encoding="utf-8"))["hooks"]["Stop"] == listeners["Stop"][:1]
            print("PASS existing connections revoked, pre-existing client entries preserved")
        owner.close()
        owner = Owner(directory)
        assert owner("detail", id=item)["body"] == entry["body"]
        assert len(owner("state")["links"]) == 1
        print("PASS restart and durable library")
    finally:
        owner.close()


if __name__ == "__main__":
    assert NODE and __debug__, "Run with Node available and Python assertions enabled."
    with TemporaryDirectory(prefix="COCLON SDK 测试-") as tmp:
        asyncio.run(asyncio.wait_for(smoke(tmp), timeout=75))
    print("PASS desktop integration using MCP Python SDK", version("mcp"))
