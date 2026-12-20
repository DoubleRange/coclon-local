# 把两个 Agent 接到同一个项目

一个连接只代表一个客户端与一个项目之间的授权。先在「连接与项目」里建好项目，再为两个客户端分别点「连接 Agent」。如果只想试交接，可以只给 A「提交待确认建议」，只给 B「读取本项目已获准的内容」。

**连接信息含有个人密钥。** 只把它合并到本人的私有配置文件，保留其他服务。不要贴到聊天、Issue、共享项目文件或设置同步中。手动配置窗口只显示一次。确认已经保存后点「已手动配置」。取消会撤销刚才的连接。

## Codex

1. 选择 Codex。只需要主动检索和提交时，直接下一步。
2. 需要自动发现时，启用「提交待确认建议」和「自动发现值得保留的内容」，选定工作的文件夹。授权也覆盖其子目录。
3. 检查将要写入的目录和文件，点「确认写入」。程序在个人 `config.toml` 中添加独立的 MCP 服务段，启用发现时还会合并 `hooks.json`。不支持安全合并时请展开手动配置。
4. 重新启动 Codex，使用 CLI 的 `/hooks` 检查并决定是否信任 `UserPromptSubmit` 和 `Stop`。可可龙不会代替你作出这个决定。

在临时配置中实测过 Codex CLI 的服务启动、工具列表和事件发现。通过测试命令单独验证了事件内容与桌面提醒。具体对话中是否主动调用工具还取决于模型、客户端版本和权限。

[Codex MCP 文档](https://developers.openai.com/codex/mcp/) · [事件审核](https://developers.openai.com/codex/hooks/)

## Claude Code

1. 选择 Claude Code。需要自动发现时也要勾选并指定工作文件夹。
2. 选「Claude Code · 连接」，把生成的服务合并到个人 `~/.claude.json` 的 `mcpServers` 中。顶层配置会在不同工作目录可用。若想只对一个工作目录启用，按客户端说明使用 local 范围的单个 MCP 服务配置。
3. 如已选择自动发现，再切换到「Claude Code · 输入事件」，将两个事件合并到个人 `~/.claude/settings.json` 的 `hooks`，保留现有同名事件的处理器。
4. 确认配置并重启。通过 `/mcp` 核对服务，在客户端里检查事件授权。只加 MCP 也能使用下方的主动交接。

这一项验证了可可龙的配置界面和模板生成，尚未用 Claude Code 的真实会话联调。这里的 `~` 是当前用户目录。

[Claude Code MCP 文档](https://code.claude.com/docs/en/mcp) · [Hooks 配置](https://code.claude.com/docs/en/hooks)

## 其他本地 MCP 客户端

选「其他 MCP 客户端」。可复制「通用 JSON」或「单个 MCP 服务」。前者包含 `mcpServers` 外层，后者只有 `command`、`args` 和 `env`。保持路径、参数顺序和环境变量不变。服务使用本机标准输入输出（stdio），不开放 HTTP 或 SSE 地址。

以下是按各客户端文档整理的接入方法，尚未在这些客户端逐一验证。请使用能直接启动本机 Windows 程序的版本。远程主机、容器或 WSL 环境下路径和权限可能不同。

| 客户端 | 个人配置方式 |
| --- | --- |
| [Cursor](https://cursor.com/guides/coding-agent-mcp) | 把服务合并到 `~/.cursor/mcp.json` 的 `mcpServers` |
| [Gemini CLI](https://geminicli.com/docs/tools/mcp-server/) | 合并到个人 `~/.gemini/settings.json` 的 `mcpServers` |
| [VS Code Copilot](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) | 从「MCP: Add Server」选择个人配置。原生 Copilot 的 `mcp-config.json` 使用 `mcpServers`。编辑器管理的 `mcp.json` 使用 `servers`。按对应格式放入单个服务，补上 `"type": "stdio"` |
| [Hermes Agent](https://hermesagent.com/docs/user-guide/features/mcp) | 在个人 `config.yaml` 的 `mcp_servers` 下建同名条目，将三个字段转为 YAML 字符串、列表和映射 |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/mcp-client/README.md) | 在私有 profile 中使用 `@deepseek-ai/dsh-mcp-client`，设置唯一的 `serverName` 和 `transport: stdio`，映射三个字段 |

这个入口仅提供工具。客户端主动调用 `coclon_propose` 后会出现待确认建议。它不会自动处理该客户端的每一句话。配置「自定义模型 API」只影响资料识别，与客户端连接相互独立。

## 验证一次交接

1. 在 A 说「请用 coclon_propose 提议一条偏好，以后剪辑短片时保留自然的现场声」。开启事件时也可直接说偏好。
2. 在 B 说「请使用 coclon_recall 搜索短片现场声」。新建议尚未批准，应查不到这条。
3. 打开待确认，改成「短片转场时保留现场声，人物对白除外」，选择「仅本项目」并确认。再次让 B 调用工具，核对新正文。
4. 在可可龙撤销后，让 B **重新调用工具**。后续读取会失效。已经存在于对话中的副本仍可能被模型引用。

读权限提供 `coclon_recall`、`coclon_list_skills` 与 `coclon_read_skill`。建议权限提供 `coclon_propose`。工具列表按权限变化。当前协议协商支持 2024-11-05、2025-03-26、2025-06-18 和 2025-11-25。

## 找不到建议时

先去「连接与项目 → 管理」查看最近接入和输入事件，确认项目及授权目录。目录限制针对自动发现，MCP 的检索范围由连接本身控制。私存、尚未确认或已撤销的内容对其他连接不可见。主窗口正在「待确认」时优先在窗口内提示，多条提醒会合并。免打扰、锁屏或全屏会推迟弹窗。

从早期版本升级时，旧连接仍可能指向旧的运行目录。要使用新版本的事件命令，请先撤销旧连接、清理手动添加的对应配置，再从新版本创建连接并重新审核事件。
