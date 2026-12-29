# 构建与验证

在本机运行时直接下载 [Windows x64 压缩包](https://github.com/DoubleRange/coclon-local/releases/latest)。下面的环境只供开发和测试。

## 从源码构建

在 Windows x64 上使用 .NET Framework 4.8 或更高版本、PowerShell 7.4+ 和官方 [Node.js 22.13.0 Windows x64](https://nodejs.org/dist/v22.13.0/)。构建脚本使用系统自带的 Framework64 C# 编译器，核对 PATH 中的 `node.exe` 版本及 SHA-256。运行时和许可必须一并更新。JavaScript 依赖已经放在 `vendor/`。不需要 npm install。

```powershell
git clone https://github.com/DoubleRange/coclon-local.git
Set-Location coclon-local
node --disable-warning=ExperimentalWarning --test 'test/*.test.mjs'
./scripts/build.ps1
& ./release/可可龙.exe --trial
```

`--trial` 使用独立临时目录，接入五个客户端的操作只会生成临时配置。退出时清理本次数据。日常使用请直接打开 EXE。二进制含编译器和归档时间等元数据，不保证两次构建得到相同哈希。

## 验证与打包

完整验证还需要交互式桌面、Python 3.11+、[MCP Python SDK](https://github.com/modelcontextprotocol/python-sdk) 和 PATH 中的 `codex.exe`。维护者在 Python 3.11 和 MCP SDK 1.8.1 上验证过。请用独立虚拟环境安装开发依赖。

```powershell
python -m venv .venv
./.venv/Scripts/Activate.ps1
python -m pip install "mcp==1.8.1"
./scripts/verify.ps1
./scripts/package.ps1
```

验证包括 Node 单元测试、合成语料、独立 MCP 会话、隔离的 Codex CLI 发现、千条记录基准、WPF 渲染与真实 EXE 测试。会在屏幕上短暂显示测试窗口。请保持桌面解锁，避免全屏和免打扰。只操作测试程序自己的窗口。Codex 使用临时目录，不启动聊天，不授予事件信任。

单独运行 `npm run evaluate` 即可离线比较提醒覆盖、连续提醒体验、重复和跨 Agent 误用。完整验证也会执行。新版不计算体验总分，详见[评测口径与结果](docs/evaluation.md)。账号开发版的独立回环验证见[免费额度联调](docs/account-preview.md)。

测试结果和截图在 `.local/check/`。打包时会核对通过测试的程序摘要，压缩包和校验值写入 `release/`。GitHub 发布时只上传 ZIP 与对应的 .sha256 文件。

## 代码入口

| 位置 | 用途 |
| --- | --- |
| `desktop/` | WPF 窗口、托盘、提醒、导入、模型设置与程序启动 |
| `bin/desktop.mjs` | 本人界面的本地服务 |
| `bin/adapter.mjs` | 桌面版授权连接使用的 MCP 与事件入口 |
| `lib/library.mjs`、`lib/store.mjs` | SQLite 事务、历史、范围与访问控制 |
| `lib/classify.mjs`、`lib/recognition.mjs` | 本地筛选和模型建议校验 |
| `test/`、`scripts/` | 逻辑、协议、桌面和成品测试 |

`bin/mcp.mjs` 与 `lib/local-client.mjs` 用于早期存储协议的兼容性测试，不随桌面版分发。连接正式资料库时请使用界面生成的服务配置。

四个新增客户端各有一份独立实测脚本，需要分别准备对应 CLI。发布前另跑[真实客户端验证与交接](docs/client-tests.md)。

## 报告问题与贡献

请给出系统版本、客户端版本、最短复现步骤和期望结果，使用合成数据。不要把连接令牌、个人路径、对话、数据库、模型密钥、客户端配置或备份发到公开 Issue。提交涉及权限、识别或修订的改动时，请附带能复现问题的测试。
