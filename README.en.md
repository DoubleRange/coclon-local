# COCLON Local

Keep your preferences, reference material and skills on Windows. An agent can suggest a change. You decide what to save, what to edit and which agents can read the result.

**[Download for Windows x64](https://github.com/DoubleRange/coclon-local/releases/download/v1.0.1/coclon-local-1.0.1-windows-x64.zip)** · [Release and checksum](https://github.com/DoubleRange/coclon-local/releases/tag/v1.0.1) · [简体中文](README.md)

The desktop interface is in Simplified Chinese. The offline rules focus on short Chinese prompts.

<p align="center">
  <img src="docs/images/24-private.png" width="345" alt="A private reminder with the original text hidden">
  <img src="docs/images/08-review-simple.png" width="448" alt="Review an editing preference and choose who can use it">
</p>

## Getting started

1. Extract the ZIP and launch `可可龙.exe`. The app requires Windows x64 and .NET Framework 4.8 or later. Node.js is bundled. The executable is unsigned.
2. Select **连接 Agent**. Create a separate connection for each client. For a simple handoff, let one propose changes and the other read from the same project.
3. For Codex, optionally enable **自动发现值得保留的内容** and pick a working folder. Review the files before approving the change. Restart Codex and review both events in `/hooks`. Close the main window to leave the app in the tray.
4. Ask the first agent to use `coclon_propose`. Open **查看建议**, make any edits, select **仅本项目** for this project and click **确认入库**. The default is **仅自己** (private).
5. Ask the second agent to query the approved text with `coclon_recall`. Revoking access blocks future reads. It cannot retrieve copies already sent to an agent.

## Client support

- **Codex** has an opt-in configuration writer for MCP and input events. Tests with an isolated CLI verified server startup and discovery of four tools and two events.
- **Claude Code** has manual MCP and hook templates. The setup interface was tested without a live Claude session.
- **Other local stdio MCP clients** can use the generated command, arguments and environment. They need to call a tool to submit a suggestion. See the [client-specific guide](docs/agents.md) for Cursor, Gemini CLI, VS Code Copilot, Hermes Agent and DeepSeek Harness. These clients have not been tested individually.

The app does not expose a remote MCP endpoint. Each client must be able to start the local Windows process.

## Privacy and development

Suggestions are stored locally for your review. Personal profiles and reflections stay private through the agent interface. You can opt into a compatible model API for classification. Background use requires a separate opt-in. Keep the default offline settings for sensitive work.

The SQLite database is not encrypted at rest. Other programs with access to your Windows files may read it. Keep configuration files and connection secrets private. Closing or quitting the app does not revoke a connection.

To build on Windows with PowerShell 7.4+ and Node.js 22.13.0 x64, run `node --test` and then `./scripts/build.ps1`. Launch the resulting EXE with `--trial` for an isolated run.

[Build and test details](CONTRIBUTING.md) · [Architecture](docs/desktop-architecture.md) · [Third-party notices](docs/open-source.md) · [MIT license](LICENSE)
