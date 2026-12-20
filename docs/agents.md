# 连接 Agent，让它们共用你确认过的资料

点「连接 Agent」或进入「连接与项目」，可可龙会查找 Codex、Claude Code、Cursor、Hermes Agent 和 DeepSeek Harness。它检查命令路径、常见安装位置和配置文件标记。发现配置时，客户端可能已卸载。未检测到的客户端仍可手动选择。检测不会启动客户端、读取对话或写入配置。

一个 Agent 接入一次就能参与多个项目。试交接时可以只给 A「提交待确认建议」，只给 B「读取我明确共享给 Agent 的内容」。

## 发现已有技能

技能发现独立于对话事件。启动后、后台运行期间和打开「技能」时，可可龙会检查以下本机技能目录。发现时只检查文件元数据，不读取技能正文。默认一次合并提醒，不在弹窗显示技能名或路径。点「稍后」后仍可在「技能」中查看。可以用搜索框按目录名或来源查找。

![待导入的本机技能和已保存的技能分开显示](images/skills-local.png)

| 来源 | 本机检查位置 |
| --- | --- |
| Codex、Claude Code、Cursor、DeepSeek Harness | 各自个人配置目录下的 `skills/<名称>/SKILL.md` |
| 通用目录 | `~/.agents/skills/<名称>/SKILL.md` |
| Hermes Agent | 当前本机配置档及 `~/.hermes/skills` 下的技能，也支持一层分类目录 |
| 已允许自动发现的工作目录 | 根目录下的 `.agents`、`.codex`、`.claude`、`.cursor`、`.hermes`、`.dsh` 中的 `skills` |

不会递归搜索整个磁盘。隐藏目录、符号链接、联接点、硬链接、空文件和大于 2 MiB 的主文件会跳过。插件缓存、非标准位置或未登记的项目可以用「记一笔 → 选择文件」手动导入。目录标识表示来源位置，无法证明谁创作了这份技能。

点击「查看」后才能预览主文件。可以选择同一技能目录内的 Markdown 或纯文本附件，合计不超过 2 MiB。点击「确认导入」后在本机保存独立私有副本。源文件变化后需再次确认，新内容不会覆盖旧版或继承共享权限。只改附件时请手动导入。可可龙提供已授权技能的文本检索和按需读取，不会安装依赖、执行代码或自动为其他客户端启用插件。

## 接入和提醒

1. 在检测到的客户端旁点「连接」。允许提交后可以勾选「自动发现值得保留的内容」，选择工作的文件夹。可可龙只接收授权范围内符合条件的输入，不回扫聊天记录。
2. 点「下一步」。确认页默认收起文件细节，需要时展开「查看配置变更」。点「确认接入」才会写入个人配置。取消会撤销新连接。为避免同时改写文件，建议先保存工作、关闭客户端。
3. 重启客户端，核对出现的服务和事件权限。可可龙不替你批准客户端的信任提示。保持可可龙在托盘运行，符合条件的新输入会在本轮结束后提醒你。
4. 想停用时，在「连接与项目 → 管理」撤销。默认同时移除本连接写入的配置。若文件已经被修改，程序可能保留冲突项并提示手动检查。凭据仍会失效。

**授权目录只限制自动发现。** 个人配置中的 MCP 服务可以在其他工作区启动。读取和主动提议由本人的授权控制。想严格隔开不同工作时，按客户端配置档分别授权。配置、插件连接文件和事件命令含凭据，切勿粘贴到对话、Issue、共享仓库或公开截图里。

![Cursor 连接设置，勾选自动发现后才显示工作目录](images/connect-cursor.png)

## 项目和读取权限

可可龙在每次提议时单独推断项目。工作目录和正文优先，开启后台模型可补充项目名和场景。线索不足时先放在初始项目「日常」，可在审核时改选。新项目只有在确认时才会创建。本人资料和感悟保持私有。

「已授权 Agent」只共享给确认时列出且有读取权的自动归类连接。以后新增或重新连接的客户端不会自动得到这条资料。需要重新指定读者时，先改为「仅自己」并保存，再重新选「已授权 Agent」并核对名单。「指定场景」另外按场景授权匹配。

旧连接显示「限定项目」，保留原读取权限。要改用自动归类，请先撤销原连接，再接入该客户端。旧有「仅本项目」的资料需单独选择共享范围。

## 每个客户端改了哪些文件

以下路径位于当前 Windows 用户的本机环境。可可龙使用**启动时继承的环境变量**。若客户端在另一用户、远程主机、容器或 WSL 中运行，不能直接套用 Windows 的配置和程序路径。

| 客户端 | 个人配置 | 开启自动发现后 |
| --- | --- | --- |
| [Codex](https://developers.openai.com/codex/mcp/) | `CODEX_HOME` 或 `~/.codex` 的 `config.toml` | 合并 `hooks.json`。在 [`/hooks`](https://developers.openai.com/codex/hooks/) 审核 `UserPromptSubmit` 与 `Stop` |
| [Claude Code](https://code.claude.com/docs/en/mcp) | `~/.claude.json`，指定 `CLAUDE_CONFIG_DIR` 时在该目录使用 `.claude.json` | 合并个人 `~/.claude/settings.json` 或指定目录的 `settings.json` 中的[两项事件](https://code.claude.com/docs/en/hooks)。用 `/mcp` 检查服务 |
| [Cursor](https://cursor.com/docs/agent/hooks) | `~/.cursor/mcp.json` | 在 `~/.cursor/hooks.json` 使用 `beforeSubmitPrompt` 和 `stop`。工作区必须只有一个根目录，并落在授权目录内 |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | `HERMES_HOME` 或 `%LOCALAPPDATA%/hermes` 下当前配置档的 `config.yaml`，识别 `active_profile` 及直接指向配置档的路径 | 启用独立的 `plugins/coclon_…` 插件，读取当前本地会话的新文本。忽略有委派标记的子任务。未标明来源的自动输入可能仍进入待审。旧版缺少会话接口时跳过 |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | `DSH_HOME` 或 `~/.dsh` 的 `cordis.patch.yml` 和独立连接文件，**对所有配置档生效** | 加载本地 Cordis 事件插件。只收取本机用户来源的单段纯文本，跳过附件与远程目录 |

不需要自动发现时，只授予工具权限即可。Codex、Claude Code、Cursor 也可展开「手动配置」合并对应项，确认已经保存后点「已手动配置」。手动添加的部分需要自行移除。[实测版本及验证方法](client-tests.md)

## 其他本地 MCP 客户端

选「其他 MCP 客户端」。可复制「通用 JSON」或「单个 MCP 服务」。前者包含 `mcpServers` 外层，后者只有 `command`、`args` 和 `env`。保持路径、参数顺序和环境变量不变。服务使用本机标准输入输出（stdio），不开放 HTTP 或 SSE 地址。

以下是按各客户端文档整理的接入方法，尚未在这些客户端逐一验证。请使用能直接启动本机 Windows 程序的版本。远程主机、容器或 WSL 环境下路径和权限可能不同。

| 客户端 | 个人配置方式 |
| --- | --- |
| [Gemini CLI](https://geminicli.com/docs/tools/mcp-server/) | 合并到个人 `~/.gemini/settings.json` 的 `mcpServers` |
| [VS Code Copilot](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) | 从「MCP: Add Server」选择个人配置。原生 Copilot 的 `mcp-config.json` 使用 `mcpServers`。编辑器管理的 `mcp.json` 使用 `servers`。按对应格式放入单个服务，补上 `"type": "stdio"` |

这个入口仅提供工具。客户端主动调用 `coclon_propose` 后会出现待确认建议。它不会自动处理该客户端的每一句话。配置「自定义模型 API」只影响资料识别，与客户端连接相互独立。

## 验证一次交接

1. 在 A 说「请用 coclon_propose 提议一条偏好，以后剪辑短片时保留自然的现场声」。开启事件时也可直接说偏好。
2. 在 B 说「请使用 coclon_recall 搜索短片现场声」。新建议尚未批准，应查不到这条。
3. 打开待确认，改成「短片转场时保留现场声，人物对白除外」，核对项目和「已授权 Agent」的名单后确认。再次让 B 调用工具，核对新正文。
4. 在可可龙撤销后，让 B **重新调用工具**。后续读取会失效。已经存在于对话中的副本仍可能被模型引用。

读权限提供 `coclon_recall`、`coclon_list_skills` 与 `coclon_read_skill`。建议权限提供 `coclon_propose`。工具列表按权限变化。当前协议协商支持 2024-11-05、2025-03-26、2025-06-18 和 2025-11-25。

## 找不到建议时

先去「连接与项目 → 管理」查看最近接入和输入事件，确认读取权限及授权目录。目录限制针对自动发现，MCP 的检索范围由连接本身控制。私存、尚未确认或已撤销的内容对其他连接不可见。主窗口正在「待确认」时优先在窗口内提示，多条提醒会合并。免打扰、锁屏或全屏会推迟弹窗。

从早期版本升级时，旧连接仍可能指向旧的运行目录。要使用新版本的事件命令，请先撤销旧连接、清理手动添加的对应配置，再从新版本创建连接并重新审核事件。
