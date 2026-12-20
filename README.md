# 可可龙 · COCLON Local

让不同的 AI Agent 用上你确认过的偏好、资料和技能。平时可可龙留在 Windows 托盘里，遇到值得留下的内容才会提醒你。

**[下载 Windows x64 版](https://github.com/DoubleRange/coclon-local/releases/download/v1.3.0/coclon-local-1.3.0-windows-x64.zip)**　·　[版本与校验值](https://github.com/DoubleRange/coclon-local/releases/tag/v1.3.0)　·　[Agent 接入](docs/agents.md)　·　[English](README.en.md)

<p align="center">
  <img src="docs/images/24-private.png" width="345" alt="后台提示是否要记住这个审美偏好，默认隐藏正文">
  <img src="docs/images/review-auto.png" width="448" alt="本人审核短片的声音偏好，可编辑正文和可见范围">
</p>

比如，剪片时你对第一个 Agent 说「以后做生活短片，转场时尽量保留自然的现场声」。你可以在提醒里补一句「人物对白除外」，确认归属并选择「已授权 Agent」。已连接且允许读取的第二个 Agent 能查到修改后的说法。原话留在本机，供你自己核对。

## 第一次使用

1. 解压上面的 ZIP，双击 `可可龙.exe`。需要 Windows x64 和 .NET Framework 4.8 或更高版本。无需注册或另装 Node.js、Python。程序尚未签名，Windows 可能提示来源未知。
2. 想先看效果，点「预览提醒」。点「连接 Agent」会自动查找本机的五种客户端。找到后点「连接」，选择读写权限即可。
3. 想收到提醒，勾选「自动发现值得保留的内容」，选择工作目录，点「下一步 → 确认接入」。重启客户端并按提示授权。关闭主窗口，程序会留在托盘。
4. 收到提醒后点「查看建议」。默认仅自己可见。想交给第二个 Agent 时，先接入它并允许读取，再选「已授权 Agent」，核对可读名单后确认入库。

同一个 Agent 可以处理多个项目。每条建议都会单独归类，项目和场景都能在审核时改。可可龙先在本机匹配授权目录和正文。开启后台模型后，还会参考模型提取的项目名和场景。新项目要经你确认才会创建。

![点击连接 Agent 后自动检测本机客户端，项目管理默认折叠](docs/images/discovery.png)

## 支持哪些 Agent

| 客户端 | 一键接入 | 自动发现范围 |
| --- | --- | --- |
| Codex | 支持，重启后在 `/hooks` 审核 | 授权目录内的新输入 |
| Claude Code | 支持，使用个人设置 | 授权目录内的新输入 |
| Cursor | 支持，使用个人设置 | 单根工作区，多目录窗口跳过 |
| Hermes Agent | 支持，使用当前配置档 | 本地会话，实测 CLI |
| DeepSeek Harness | 支持，个人补丁应用于所有配置档 | 本地文本输入，实测 headless |
| 其他本地 MCP 客户端 | 手动添加 stdio 服务 | 由 Agent 调用 `coclon_propose` 提议 |

四个新增客户端均用 Windows 真实命令行程序、隔离配置与本机模拟模型验证过。另测了 Claude Code 提交、本人修改确认、DeepSeek Harness 只读接手及撤回。未测试各客户端的图形界面和线上模型。[测试方法与版本](docs/client-tests.md)

需要客户端能在同一台 Windows 电脑上启动本地进程。仅接受远程 URL 的客户端无法直接连接。[配置差异与两端验证](docs/agents.md)

## 导入 Agent 已有的技能

打开「技能」，在「本机技能」里点 **查看**，核对来源和 `SKILL.md` 原文。需要时选择参考文本，点 **确认导入** 才会存入技能库。新副本默认仅自己可见，要给其他 Agent 使用，可在记录里另行设置共享范围。

<p align="center">
  <img src="docs/images/skills-notice.png" width="318" alt="新技能合并为一条提醒">
  <img src="docs/images/skills-review.png" width="430" alt="查看技能原文和来源后确认导入">
</p>

默认在本机检查技能目录，不需要 API 或对话事件。发现阶段只看目录和文件标记，提醒只显示数量。可在「设置 → 发现本机技能」关闭。更新需要重新确认，旧版保留。程序不运行技能脚本，也不会修改原文件。[支持的位置与限制](docs/agents.md)

## 日常使用需要 API 吗

可可龙默认用本机规则发现建议。提醒、本人审核、检索和 Agent 之间的交接都可以离线运行。各 Agent 自己的对话和推理仍使用各自配置的模型。

想用模型辅助分类，可在「设置 → 自定义模型 API」测试并保存一套兼容配置。手动识别按次确认。后台模型需单独开启，暂停提醒不会停止模型请求。接口不可用时，仍能审核本机识别的建议。

## 资料归谁，在哪里用

**生命叙事**中的性格、经历、个人资料、价值观和感悟跟随本人，始终私有。审美、偏好、**知识库**里的材料和**技能**里的方法可按场景整理。标注场景不会自动授予读取权。

<details>
<summary>查看待确认列表与常用操作</summary>

![使用合成资料演示的待确认列表](docs/images/03-inbox.png)

- 点「记一笔」或按 Ctrl+N，输入正文或导入 UTF-8 TXT、Markdown、DOCX 正文、SKILL.md 和选中的参考文本。保存前可改分类。不执行技能脚本。
- 可暂缓、忽略、归档、查看版本或撤销。撤销会阻止后续读取，已交给其他工具的副本无法召回。
- 「设置 → 自定义模型 API」可接兼容 OpenAI 的 Chat Completions 或 Responses 接口。默认离线。后台模型识别需要另行开启，模型没有批准或共享权限。
- 「设置 → 备份与恢复」可以导出有口令保护的备份。恢复后另建私有副本。

</details>

## 隐私边界

**工作目录限制自动发现。** 个人级 MCP 工具也可能在客户端的其他工作区可用，「已授权 Agent」只包含确认当时列出的连接。新连接不继承该名单。另行授权的场景和旧版项目连接仍按原范围读取。候选先写入本机待确认区，未确认的内容不会通过 MCP 返回。规则面向简短中文，可能漏提或误判。普通数据库未额外加密。同一 Windows 用户下有文件读取权限的程序可以绕过应用内权限。模型设置由当前 Windows 账户保护。

客户端配置中含连接密钥，请勿提交、截图公开或粘贴给模型。退出可可龙只停止桌面提醒。要停用客户端访问，请到「连接与项目」撤销授权。

[使用说明](docs/使用说明.txt)　·　[架构与权限](docs/desktop-architecture.md)　·　[构建与验证](CONTRIBUTING.md)　·　[第三方组件](docs/open-source.md)　·　[MIT 许可](LICENSE)
