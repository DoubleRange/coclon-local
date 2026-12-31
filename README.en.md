# COCLON Local

Keep your preferences, reference material and skills on Windows. An agent can suggest a change. You decide what to save, what to edit and which agents can read the result.

**[Download for Windows x64](https://github.com/DoubleRange/coclon-local/releases/download/v1.13.0/coclon-local-1.13.0-windows-x64.zip)** · [Release and checksum](https://github.com/DoubleRange/coclon-local/releases/tag/v1.13.0) · [简体中文](README.md)

Version 1.13.0 adds read-only lookup for [Codex, Claude Code, Cursor, Hermes Agent and DeepSeek Harness](docs/context-clients.md). Select **连接与项目 → 开启上下文** and confirm the clients. Restart them and review any prompts. Choose **已授权 Agent** when saving an entry. You can add a new reader to an existing shared entry in the editor. The agent decides whether to look up the task. This setup leaves reminder settings alone.

The [evaluation](docs/evaluation.md) reports missed information, repeated reminders and retrieval mistakes separately. Account quotas are still limited to isolated development builds.

In 1.11.1, **设置 → 后台提醒 → 提醒正文 → 完整显示** lets desktop reminders show full text, including personal entries. Long content scrolls inside the reminder. Agent permissions stay unchanged. The default still hides personal text.

After upgrading, open **连接与项目 → 更新提醒** to update existing reminder-only commands. Review the listed clients and reapprove the updated commands in each client. Tool permissions remain unchanged.

The desktop interface is in Simplified Chinese. The offline rules focus on short Chinese prompts.

<p align="center">
  <img src="docs/images/24-private.png" width="345" alt="A private reminder with the original text hidden">
  <img src="docs/images/review-auto.png" width="448" alt="Review an editing preference and choose who can use it">
</p>

## Getting started

1. Extract the ZIP and launch `可可龙.exe`. The app requires Windows x64 and .NET Framework 4.8 or later. Node.js is bundled. The executable is unsigned.
2. Select **连接 Agent** and choose **开启提醒** for one client or **开启全部提醒** for all detected clients. Confirm the list, restart each client and review its permissions. Leave COCLON running in the tray.
3. To let another agent look up approved entries, choose **开启上下文** and confirm **开启只读**. Only enable proposals under **资料工具（可选）** if you want the agent to submit suggestions.
4. When a reminder appears, select **查看建议**, edit the entry and review the suggested project. To share it, select **已授权 Agent**, check the list of readers and click **确认入库**. The default is **仅自己** (private).
5. Start a related task with the second agent. If it skips the lookup, ask it to use `coclon_recall`. Retrieved material may reach the agent’s model. Revoking access blocks future reads. It cannot retrieve copies already sent to an agent.

## Last message

Select **上一条** in the sidebar or tray. If local Codex session files are available, enable **开启本机读取** inside COCLON. No hook, terminal permission or MCP tools are required for this mode. It processes new local events while the app runs, with no history backfill. The volatile preview holds one turn for 30 minutes. Only user messages can generate automatic reminders. Choose your text or a final reply and edit locally, or send the selected text and the candidate scene names shown for confirmation to one of two configured endpoints. Review before saving. Existing pending suggestions are independent of the preview. Other event clients require separate opt-in for this feature.

## Client support

- **Codex, Claude Code, Cursor, Hermes Agent and DeepSeek Harness** have built-in setup, optional input events and removal. For legacy event commands, run `codex`, enter `/hooks`, review the COCLON commands for `UserPromptSubmit` and `Stop`, and trust each if appropriate. Restart Codex and open a new conversation. An eligible explicit request to remember something can trigger a private review prompt before the reply arrives. Multi-root Cursor windows support single-turn reminders with an all-project grant. Hermes uses the selected local profile. The DeepSeek Harness user overlay applies to all profiles.
- Tests used real Windows CLIs with isolated profiles. The four new clients used synthetic local model responses. Tests covered approval, recall, undo and removal, including a Claude Code to DeepSeek Harness handoff. Codex tests cover tool and event discovery with separate event replay. [Test scope and versions](docs/client-tests.md)
- **Other local stdio MCP clients** can use the generated command, arguments and environment. They must call a tool to submit a suggestion. See the [client-specific guide](docs/agents.md).

Each client must be able to start the local Windows process. The folder filter applies to automatic suggestions. Personal MCP tools can be available in other workspaces with the permissions you grant. Each approval for **已授权 Agent** records the current readers. Later connections do not inherit that grant. Legacy project grants and opt-in scene grants keep their existing rules.

Project matching uses the local working directory and the submitted text. Optional background classification can extract a project name and suggest scenes from the text. The request omits the local project list and folder metadata. Review the suggested project before saving.

## Review local agent skills

Open **技能** to see existing skills from supported local directories. Select **查看** to read the original `SKILL.md` and optionally choose text references. Only **确认导入** adds a private copy. Changes require a new review. Share a saved copy separately if another agent should read it. No skill code is executed. Local discovery uses file metadata, runs independently of conversation hooks and model APIs, and can be disabled under **设置 → 发现本机技能**.

## Optional model decisions and flexible scenes

In 1.11.0, **自动整理到已有文档** is a separate, opt-in permission for your primary compatible API. After a keep decision, the organizer can draft Markdown. When a related document is found, an additional request includes the current text of one document, potentially private, and the incoming excerpt. No source archive, attachments or private notes are attached. The owner can edit and approve the update, keep only the new quotation privately or ignore it. Approved versions retain their source texts locally. The Markdown export includes the saved body and conditions only, with a title.

Enable **百炼决策通过后，自动整理并提醒** only if you want a two-stage cloud workflow. Install the official [Bailian CLI](https://www.npmjs.com/package/bailian-cli) globally with npm on Windows. Sign in and configure a Beijing workspace API key. Enable automatic stop at the free quota limit for [decision-model](https://help.aliyun.com/zh/model-studio/decision-model-stable). Saving requires a positive balance and automatic stop. The trial expires. Previous provider consent does not opt you in.

After local privacy checks, new user excerpts from enabled connections, including routine commands and personal statements, go to Bailian for a structured keep, skip or uncertain decision. Only a validated keep passes the excerpt and up to eight relevant scene names to the primary organizer. No automatic forwarding of responses, attachments, directory metadata or chat history. Filters can miss sensitive data. Providers may retain requests and the organizer can incur costs. In this release, **暂停采集和发送** stops capture and automatic processing, clears the preview and queued decisions, and stays paused across restarts. **仅静音一小时** only mutes notifications. Neither action retracts already delivered requests or revokes separate agent read grants.

The reviewer can reuse, create, edit or remove a scene. No fixed scene menu is seeded. The original excerpt is kept for review. Skipped inputs and failed requests do not create proposals. A proposed label enters the active scene list only upon approval. Personal records have no scenes. This option is separate from the local-first reminder modes below.

## Privacy and development

Local discovery, review, retrieval and sharing work offline. A separate model API can organize a suggestion when you click **整理并查看**. With separate consent, **后台自动判断项目** sends the text of eligible, individually selected preference, taste or project-decision reminders to that API for automatic project classification. It omits directory metadata and the project list. Approval remains manual. Personal information and reflections stay private through the agent interface.

**Optional offline reminder ranking.** Close COCLON and run `./install-ranker.ps1` once from PowerShell 7.4+ with 64-bit Python 3.11 or 3.12. The installer downloads roughly 360 MB of model files and a private Python environment. Inference runs on the CPU. Without this component the app keeps single-turn rule notifications.

**Multi-turn recognition (多轮识别)** requires the ranker and both **提醒时可用模型整理** and **多轮识别** under **设置 → 自定义模型 API**. Reconnect old clients to use the new runtime. COCLON compares 3–6 new user inputs from the last 30 minutes in the same working directory and project scope across authorized agents. Only clicking **整理并查看** sends the selected three messages to your configured organizer. Local filters can miss sensitive text. Your provider may store requests and charge for usage.

The model can propose a recurring preference or aesthetic choice. Review the [suggestion](docs/images/semantic-review.png) and its [local source quotes](docs/images/semantic-evidence.png) before saving. Quotes stay out of agent recall. Skill import still requires separate owner confirmation.

The SQLite database is not encrypted at rest. Other programs with access to your Windows files may read it. Keep configuration files and connection secrets private. Closing or quitting the app does not revoke a connection.

To build on Windows with PowerShell 7.4+ and Node.js 22.13.0 x64, run `npm test` and then `./scripts/build.ps1`. Launch the resulting EXE with `--trial` for an isolated run.

[Build and test details](CONTRIBUTING.md) · [Architecture](docs/desktop-architecture.md) · [Third-party notices](docs/open-source.md) · [MIT license](LICENSE)
