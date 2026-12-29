"""Read-only task lookup from real Claude Code and DeepSeek Harness CLIs.

Usage: python -B scripts/check-context-clients.py [claude.exe node24.exe dsh/lib/bin.js]
Synthetic library, disposable profiles, scripted models. No existing Agent sessions.
"""
import json
import os
import runpy
import shutil
import subprocess
import sys
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parent.parent
support = runpy.run_path(str(ROOT / "scripts/check-claude.py"))
DSH = ROOT / ".local/dsh/runtime/node_modules"
DEFAULTS = [ROOT / ".local/claude/package/claude.exe", DSH / "node-win-x64/bin/node.exe",
            DSH / "@deepseek-ai/dsh/lib/bin.js"]
QUERY = "帮我检索文献"
RULE = "只看最近三年的顶刊，附中文摘要。"
CHANGED = "近五年的相关研究都可以，先列代表作。"
EVIDENCE = "private-canary-qa"
EXCEPTION = "理论综述"


class Messages(support["Messages"]):
    """Respond to an actual Claude request using the tool name it advertised."""

    def do_POST(self):
        size = int(self.headers.get("Content-Length", 0))
        if not 0 < size < 5_000_000 or self.headers.get("Authorization") != "Bearer local-only":
            return self.reply(400, b"{}")
        path = self.path.partition("?")[0]
        data = json.loads(self.rfile.read(size))
        if path == "/v1/messages/count_tokens":
            return self.reply(200, b'{"input_tokens":100}')
        if path != "/v1/messages" or not data.get("stream"):
            return self.reply(404, b"{}")
        names = [t["name"] for t in data.get("tools", [])]
        reads = [name for name in names if name.endswith("__coclon_recall")]
        turn = self.server.turn
        if (len(reads) != 1 or any(n.endswith("__coclon_propose") for n in names)
                or turn["query"] not in json.dumps(data["messages"], ensure_ascii=False)):
            return self.reply(400, b"{}")
        result = [b for m in data["messages"] if isinstance(m["content"], list)
                  for b in m["content"] if b.get("tool_use_id") == "toolu_context"]
        if not result:
            block = dict(type="tool_use", id="toolu_context", name=reads[0], input={})
            delta = dict(type="input_json_delta", partial_json=json.dumps({"query": turn["query"]}))
            stop = "tool_use"
        else:
            turn["calls"] = result
            block = dict(type="text", text="")
            delta = dict(type="text_delta", text="test-finished")
            stop = "end_turn"
        msg = dict(id="msg_qa", type="message", role="assistant", model=data["model"], content=[],
                   stop_reason=None, stop_sequence=None, usage=dict(input_tokens=10, output_tokens=1))
        chunks = [
            dict(type="message_start", message=msg),
            dict(type="content_block_start", index=0, content_block=block),
            dict(type="content_block_delta", index=0, delta=delta),
            dict(type="content_block_stop", index=0),
            dict(type="message_delta", delta=dict(stop_reason=stop, stop_sequence=None), usage=dict(output_tokens=8)),
            dict(type="message_stop"),
        ]
        wire = "".join(f"event: {part['type']}\ndata: {json.dumps(part)}\n\n" for part in chunks)
        self.reply(200, wire.encode(), "text/event-stream")


def execute(argv, cwd, env):
    result = subprocess.run(argv, input=b"", cwd=cwd, env=env, capture_output=True, timeout=50,
                            creationflags=subprocess.CREATE_NO_WINDOW)
    assert result.returncode == 0, f"{Path(argv[0]).name} exited with {result.returncode}"
    return result.stdout.decode("utf-8")


def check(home, server, claude, node24, dsh):
    library, work, other = home / "Library", home / "work", home / "qa"
    work.mkdir()
    other.mkdir()
    cc_home, dsh_home = library / "test-claude", library / "test-dsh"
    env = support["isolated_environment"](home, cc_home, server.server_port)
    profile = cc_home / ".claude.json"
    profile.write_text('{"theme":"dark"}', encoding="utf-8")
    (dsh_home / "profiles").mkdir(parents=True)
    local = {k: v for k, v in env.items() if not k.startswith(("CLAUDE_", "ANTHROPIC_"))}
    local.update(DSH_HOME=str(dsh_home), DSH_TELEMETRY_DISABLED="1", USERNAME="COCLON-QA",
                 PATH=str(node24.parent) + os.pathsep + env["PATH"])
    patch = home / "model.yml"
    patch.write_text(json.dumps([
        {"id": "agent-default-model", "config": {"provider": "coclon-qa", "model": "local"}},
        {"insert": [{"id": "coclon-qa", "name": str(ROOT / "scripts/check-context-provider.mjs")}]},
    ], ensure_ascii=False), encoding="utf-8")

    with support["desktop"](env, library) as owner:
        clients = ["claude", "dsh"]
        found = owner("detectClients")["clients"]
        assert sorted(c["id"] for c in found if c["status"] == "profile") == clients
        for status in ["installed", "existing"]:
            results = owner("enableContext", ids=clients, confirm=True)["results"]
            assert [r["status"] for r in results] == [status, status]
        (cc_server,) = json.loads(profile.read_text(encoding="utf-8-sig"))["mcpServers"].keys()
        state = owner("state")
        assert len(state["links"]) == 2
        assert all(s["installed"] and s["canRead"] and not s["canPropose"]
                   and not s["discovery"] and s["automatic"] for s in state["links"])
        print(execute([claude, "--version"], work, env).strip(),
              "DeepSeek Harness", execute([node24, dsh, "--version"], other, local).strip(), flush=True)

        def via_claude(query):
            server.turn = {"query": query}
            tool = f"mcp__{cc_server}__coclon_recall"
            output = json.loads(execute([claude, "--setting-sources", "user", "--model", "claude-sonnet-4-6",
                                        "--permission-mode", "dontAsk", "--tools", "", "--allowedTools", tool,
                                        "--no-session-persistence", "--output-format", "json", "-p", query], work, env))
            assert not output["is_error"] and output["result"] == "test-finished"
            calls = server.turn["calls"]
            assert len(calls) == 1 and not calls[0].get("is_error")
            return json.loads(calls[0]["content"][0]["text"])

        def via_dsh(query):
            response = execute([node24, dsh, "headless", "--patch", patch, query], other,
                               {**local, "COCLON_TEST_QUERY": query})
            assert "QA_CONTEXT " in response, "DSH did not relay its tool result"
            return json.JSONDecoder().raw_decode(response.split("QA_CONTEXT ", 1)[1].lstrip())[0]

        def verify(label, client, query, expected):
            result = client(query)
            assert EVIDENCE not in json.dumps(result, ensure_ascii=False)
            assert sorted(r["body"] for r in result["items"]) == sorted(expected), label
            assert all(r["except"] == EXCEPTION for r in result["items"]), label
            print("PASS", client.__name__, label, flush=True)

        project = state["projects"][0]["id"]
        fields = {"projectId": project, "title": "选材范围", "subtype": "preference", "kind": "judgment",
                  "scenes": ["文献检索"], "except": EXCEPTION, "evidence": EVIDENCE}
        owner("save", **fields, body=EVIDENCE, scope="private")
        verify("private", via_dsh, QUERY, [])
        doc = owner("save", **fields, body=RULE, scope="agents")
        verify("authorized", via_claude, QUERY, [RULE])
        verify("same task, different words", via_dsh, "帮我搜一下这方面的论文", [RULE])
        verify("exception", via_claude, "为理论综述找论文", [])
        verify("different task", via_dsh, "帮我做论文排版", [])
        edit = owner("save", id=doc["id"], revision=doc["revision"], scope="agents", body=CHANGED)
        verify("updated", via_dsh, QUERY, [CHANGED])
        undo = owner("decide", id=doc["id"], revision=edit["revision"], action="undo")
        verify("undo", via_claude, QUERY, [RULE])
        owner("decide", id=doc["id"], revision=undo["revision"], action="archive")
        verify("withdrawn", via_dsh, QUERY, [])
        records = [("judgment", "preference", "选材范围", RULE),
                   ("memory", "reference", "参考材料", "参考我维护的开放期刊目录。"),
                   ("skill", "method", "查找流程", "先按学科筛选，再逐篇核实摘要。")]
        for kind, subtype, title, body in records:
            owner("save", **{**fields, "kind": kind, "subtype": subtype, "title": title}, body=body, scope="agents")
        for cli in (via_claude, via_dsh):
            verify("preference, reference and skill", cli, QUERY, [row[3] for row in records])
        assert not owner("list", status="pending")["count"]
        for link in state["links"]:
            owner("detachClient", id=link["id"], confirm=True)
            owner("revoke", id=link["id"])
        assert not owner("state")["links"]
        print("PASS no proposals, no remaining connections", flush=True)


if __name__ == "__main__":
    if os.name != "nt" or not __debug__ or not shutil.which("node") or len(sys.argv) not in (1, 4):
        raise SystemExit(__doc__)
    binaries = [Path(p).resolve(strict=True) for p in (sys.argv[1:] or DEFAULTS)]
    with TemporaryDirectory(prefix="CCX-") as temp, ThreadingHTTPServer(("127.0.0.1", 0), Messages) as api:
        threading.Thread(target=api.serve_forever, daemon=True).start()
        try:
            check(Path(temp), api, *binaries)
        finally:
            api.shutdown()
