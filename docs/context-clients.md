# 只读上下文的客户端实测

在 Windows x64 上运行真实命令行客户端，给它们各自创建临时配置，用虚构资料测试。模型由本机的固定应答程序模拟。应答程序先检查客户端实际提供的工具，随后按当前任务调用 `coclon_recall`，测试从客户端返回的工具结果。没有在测试过程中向用户资料库写入内容、连接在线模型或更改现有 Agent 的权限。

## 只开读取时

| 客户端 | 实测过程 |
| --- | --- |
| Codex CLI 0.180.0-alpha.5.1 | 隔离的 Responses 服务从工具命名空间发现只读检索。确认后能取到正文，例外不返回，改口只取新版，归档后为空。未安装提醒钩子。 |
| Claude Code 2.1.353 | 通过模拟 Messages 服务请求任务上下文。能取到本人确认的规则、跳过例外、撤销后取回旧版。 |
| DeepSeek Harness 0.3.0-rc.4 | headless 命令通过本机模型适配器查找同一临时库。私有记录、无关任务和归档记录都未返回，换说法和改口后能取到对应正文。 |
| Cursor CLI 2026.12.15-99da7c2 | 一键接入后读到改口后的正文和例外条件，排除同名的私有记录。归档后再次查询为空。 |
| Hermes Agent 1.0.6 | 模拟模型从客户端提供的工具中发现只读检索。返回内容带有 Hermes 的外部数据标记，包含新版规则和例外条件。归档后再次查询为空。 |

Claude Code 和 DeepSeek Harness 先一起被检测到，再由桌面服务一次确认接入。重复开启不会新建第二份连接。两者各自用一次「帮我检索文献」查询，同时获得同一场景中的偏好、参考资料和技能。不同工作目录无需另选项目。另一句「帮我做论文排版」没有返回筛选规则。

五种客户端共完成 18 轮测试。Codex 4 轮，Claude Code 和 DeepSeek Harness 合计 10 轮，Cursor 和 Hermes 各 2 轮。五种客户端都未收到提交工具或私人依据，测试结束时没有待确认建议。

## 既有连接兼容性

另行复跑了 Cursor CLI 和 Hermes Agent 的命令行用例。两者均通过既有的提醒和资料工具组合连接读取到本人编辑并确认的版本，读取时看不到待确认正文。复现这两项兼容性测试时，去掉下面对应命令中的 `--context` 参数。

## 复现

准备 Node.js 22.13.0、Python 3.11+、Git for Windows、各客户端及 DeepSeek Harness 所需的 Node.js 24 运行时。将下面的安装路径换成本机位置，在仓库根目录运行。

```powershell
node --disable-warning=ExperimentalWarning scripts/check-context-codex.mjs (Get-Command codex.exe).Source
python -B scripts/check-context-clients.py "C:\Tools\claude.exe" "C:\Tools\node24\node.exe" "C:\Tools\node_modules\@deepseek-ai\dsh\lib\bin.js"
node scripts/check-cursor.mjs "C:\Tools\cursor\dist-package" --context
node scripts/check-hermes.mjs "C:\Tools\hermes\Scripts\hermes.exe" --context
```

这些检查能验证连接与检索。真实模型是否会主动查询、能否根据限定条件正确执行，以及桌面图形客户端是否需要用户确认，仍须分别验证。测试没有改变各家客户端的信任设置。
