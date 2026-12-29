# 本机交接中的开源组件

## Windows 1.13.0 中的组合

可选的本机任务匹配使用 [多语言 MiniLM 的固定版本](https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2/tree/e8f8c211226b894fcb81acc59f3b34ba3efd5f42)（Apache-2.0）。[安装脚本](../scripts/install-context-model.ps1)下载并核对量化 ONNX 权重和分词器。可配合本机已有的 GTE 模型使用。检索只向本机模型提供本次查询和授权范围内的候选场景名，模型不决定共享权限或是否保存。

百炼决策是独立的可选云服务。用户自行安装 [百炼 CLI](https://www.npmjs.com/package/bailian-cli)，发布包不包含 CLI、云模型或服务密钥。启用百炼决策后，不使用本地重排模型决定新输入是否值得保留。

其他模式下，可选的本机提醒排序使用 [阿里 GTE 多语言重排模型](https://huggingface.co/Alibaba-NLP/gte-multilingual-reranker-base)（Apache-2.0），由[安装脚本](../scripts/install-ranker.ps1)获取 [ONNX Community 转换版](https://huggingface.co/onnx-community/gte-multilingual-reranker-base/tree/ee64367e35a2db0da46bb6497e13a18f8bd585cb) 的 INT8 权重和分词器。通过 [ONNX Runtime](https://github.com/microsoft/onnxruntime) 和 [Tokenizers](https://github.com/huggingface/tokenizers) 在本机 CPU 执行。安装时另行下载模型与推理依赖，发布包不内置这些文件。

可可龙把本地笔记、技能包、版本对比与 Agent 工具放在同一审核流程里。下面区分随应用分发的代码、仅开发时使用的测试器，以及借鉴的设计。本项目自有代码使用 [MIT 许可](../LICENSE)，第三方组件保留各自许可。

|来源|实际用于什么|随成品分发的部分|
|---|---|---|
|[Node.js 22.13.0](https://github.com/nodejs/node/tree/v22.13.0) 与 [SQLite](https://sqlite.org/index.html)|内置运行时提供 SQLite、进程管道、事务、本机检索和备份。构建时核对 node.exe 的固定摘要。|Windows x64 运行时以及 [上游综合声明](../vendor/node/LICENSE)，与 [v22.13.0 的许可文件](https://github.com/nodejs/node/blob/v22.13.0/LICENSE) 对照|
|[smol-toml](https://github.com/squirrelchat/smol-toml) 1.9.1|在临时文本中分别解析合并前后的 Codex TOML，验证新增连接可被读取。按原样保留其他设置和注释。|[CommonJS 发行文件](../vendor/smol-toml/index.cjs) 与 [BSD 三条款许可](../vendor/smol-toml/LICENSE)|
|[Microsoft jsonc-parser](https://github.com/microsoft/node-jsonc-parser) 3.3.1|校验 Claude Code 与 Cursor 的 JSON 文件并定位需修改的节点。|[CommonJS 模块](../vendor/jsonc-parser/index.cjs) 与 [MIT 许可](../vendor/jsonc-parser/LICENSE)|
|[yaml](https://github.com/eemeli/yaml) 2.9.1|定位 Hermes 配置和 DeepSeek Harness 用户补丁中的条目，保留其他配置。|[CommonJS 模块](../vendor/yaml/index.cjs) 与 [ISC 许可](../vendor/yaml/LICENSE)|
|[jsdiff](https://github.com/kpdecker/jsdiff) 5.2.0|使用 diffArrays 在审核页展示中文词组、标点和换行差异。过长内容退回完整原文。|[运行模块](../vendor/diff/index.mjs) 与 [BSD 三条款许可](../vendor/diff/LICENSE)|
|[Lucide](https://github.com/lucide-icons/lucide) 1.8.0|从发行包取所需线性图标数据，用 WPF 图形控件渲染。书本应用图标由本项目独立绘制。|[图形数据](../vendor/lucide/desktop.json) 与 [ISC、Feather MIT 声明](../vendor/lucide/LICENSE)|
|[MCP 官方 Python SDK](https://github.com/modelcontextprotocol/python-sdk)|独立协议客户端实际验证三会话、读取边界、附件与撤权。桌面运行无需 Python。|仅提供[测试脚本](../scripts/check-agents.py)，不附 SDK|
|[Basic Memory](https://docs.basicmemory.com/concepts/knowledge-format/)、[Agent Skills](https://agentskills.io/specification)、[Mem0](https://github.com/mem0ai/mem0)|借鉴项目归属、Markdown 格式、按需读取技能文件、可追溯的变更。桌面端独立实现候选队列、审核、成对撤销和跨场景授权。|格式兼容与设计参考，不分发上述服务|
|[LangMem](https://github.com/langchain-ai/langmem)、[Mem0 记忆管理](https://github.com/mem0ai/mem0/blob/main/mem0/memory/main.py)|参考后台整理、限定记忆范围和对照已有记录的做法。可可龙在本机按授权和目录隔离，模型只交回建议和依据编号，内容需本人确认。|独立实现，未引入对应服务、SDK 或代码|

随包的 JavaScript 依赖保留上游许可。jsonc-parser 和 yaml 来自 npm 发行包，使用 esbuild 0.25.12 的 `--bundle --platform=node --format=cjs` 从 `lib/esm/main.js` 和 `dist/index.js` 构建。桌面应用使用 Windows 的 WPF 和 .NET Framework。启动时会校验运行目录文件与内置摘要是否一致。此检查不能代替发布者数字签名。

### 接入和运行边界

- [Codex MCP](https://developers.openai.com/codex/mcp/)、[事件信任](https://developers.openai.com/codex/hooks/)及 [App Server 协议](https://developers.openai.com/codex/app-server/)用于配置与隔离发现验证。本人点击确认才写入。程序不替用户信任事件。
- 对接 [Claude Code](https://code.claude.com/docs/en/hooks)、[Cursor](https://cursor.com/docs/agent/hooks)、[Hermes Agent](https://github.com/NousResearch/hermes-agent) 和 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的输入和会话事件。只分发本项目的适配代码。[实测版本与范围](client-tests.md)
- API 适配 [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) 和 [Responses](https://developers.openai.com/api/reference/resources/responses/methods/create)。兼容服务参考 [Ollama](https://docs.ollama.com/openai) 与 [DeepSeek](https://api-docs.deepseek.com/api/create-chat-completion)。Chat Completions 使用两套真实兼容配置验证。Responses 和异常响应处理使用本机模拟服务测试。
- 配置使用 [Windows 当前用户数据保护](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.protecteddata?view=netframework-4.8.1)。手动复制连接时设置 [Windows 剪贴板排除标记](https://learn.microsoft.com/en-us/windows/win32/dataxchg/clipboard-formats)，第三方剪贴板软件仍可能访问。
