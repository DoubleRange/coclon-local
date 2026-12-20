# Windows 客户端实测 · 1.1.0

验证问题很具体。工作时说了一句长期偏好，可可龙能否只在授权目录里发出提醒？另一个 Agent 能否只在本人确认后读到修改版？撤回后能否立刻停止新的读取？

## 结果和范围

在 Windows x64 上启动下列真实客户端，使用临时个人目录、临时资料库和合成中文输入。四个新客户端连接本地的确定性模型应答程序，客户端自身负责加载配置、启动工具和发送事件。没有登录个人账号、调用付费模型或测试各家的图形界面。模型是否会主动使用工具仍由模型和权限决定。

| 客户端 | 实测版本 | 通过的检查 |
| --- | --- | --- |
| Codex CLI | 0.179.0-alpha.5.1 | 通过 App Server 启动服务，发现四项工具和两项事件。用测试进程另行发送输入和结束事件，未批准真实事件或发起模型对话 |
| Claude Code | 2.1.353 | 真正执行 `UserPromptSubmit`、`Stop` 和 MCP 读取，移除后重新启动，保留客户端原有的语言和设置 |
| Cursor Agent CLI | 2026.12.15-99da7c2 | 枚举四项工具，通过本机测试端点请求客户端执行两项事件和读取，移除后重新启动。另用适配器测试多根工作区跳过 |
| Hermes Agent | [1.0.6，98bed1c](https://github.com/NousResearch/hermes-agent/tree/98bed1c3bc8191beb32c3b0373f823d86ed593e3) | CLI 真正加载插件，单轮两次模型调用只生成一条建议。上游插件分发器另测历史、回复与委派子进程过滤 |
| DeepSeek Harness | `@deepseek-ai/dsh@0.3.0-rc.4`，Node 24.22.3 | headless 加载个人补丁、执行原生事件及 MCP 读取，移除后重载。导出的配置不含连接密钥 |

四个新增客户端分别验证了未授权目录不产生候选、授权输入生成一条待审建议、结束后可提醒、待审时查不到、批准后只返回修改版、撤销后再次读取为空、移除连接。若客户端版本或通信协议变更，需重新验证。

**交接实测**　Claude Code 在授权目录收到「以后剪辑短片时，我偏好自然的现场声。」另一个只读的 DeepSeek Harness 在同一项目、不同目录检索，首次结果为空。通过桌面程序的本人接口将建议改为「短片转场时保留现场声，人物对白除外。」并按项目批准后，重新查询只得到修改版。撤回后再次查为空。独立的成品界面测试用两个 MCP 进程验证弹窗、点击、编辑、批准和撤销。

## 验收标准

- **权限是硬条件。** 越界自动采集、读取未批准的内容、泄露私人依据、撤回后仍能重新读取、移除时破坏其他配置，任一失败均应阻止发版。
- **操作路径。** 四个新增客户端都在打包版 WPF 测试窗口中走完选择、选目录、确认接入、管理、撤销和核对文件。默认不自动发现，配置与凭据保持折叠。共通过 70 项 Node 测试和 105 项 WPF 检查。
- **等待时间。** 在可显示提醒的桌面上，三次独立启动成品 EXE，从结束事件返回到提醒可操作分别用时 1.78、1.49、2.93 秒。三个场景为交接、快速私存、个人内容。免打扰、冷却和锁屏会延后提示。千条资料、32 次渲染，列表 P95 为 77 毫秒，搜索 P95 为 81 毫秒。
- **识别。** 固定合成语料含 190 条正例、190 条反例。命中 187 条，误提 2 条，准确提议比例 98.94%，召回率 98.42%。仍会漏掉部分含蓄的感悟和方法，也可能把临时愿望当作长期偏好。这些指标不代表真实用户满意度。

![隔离测试中的 Hermes 连接管理界面](images/manage-hermes.png)

## 复测

基础套件见[构建说明](../CONTRIBUTING.md)。以下命令从仓库根目录运行，按实际安装位置替换变量。需要 Git for Windows、Python 3.11+、对应的官方客户端以及 Hermes 自带的 Python 环境。测试程序不随应用发布。

```powershell
python -B scripts/check-claude.py $ClaudeExe
node scripts/check-cursor.mjs $CursorDistPackage
node --disable-warning=ExperimentalWarning scripts/check-hermes.mjs $HermesExe
& $HermesPython -B scripts/check-hermes-hooks.py
node --disable-warning=ExperimentalWarning scripts/check-dsh.mjs $Node24Exe $DshBinJs
python -B scripts/check-claude.py $ClaudeExe $Node24Exe $DshBinJs
```

`$CursorDistPackage` 是包含 `node.exe` 和 `index.js` 的 Windows CLI 目录，`$HermesExe` 使用绝对路径，`$DshBinJs` 指向已安装的 `@deepseek-ai/dsh/lib/bin.js`。最后一条运行双客户端交接。Cursor 的无交互授权标志仅用于本机固定应答程序和临时空工作区，生产接入不添加这些标志。
