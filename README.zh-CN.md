<div align="center">

<img src="assets/logo.png" width="84" alt="agy-switch logo">

# agy-switch

**零网络请求、基于操作系统原生钥匙串的 Google Antigravity 多账号切换工具。**<br>
一键在自有 `agy` CLI、Antigravity App 2.0+ 及新版 IDE 账号间丝滑切换——零第三方 OAuth、零 API 反代、零明文 Token 落盘、零运行时依赖。

[![CI](https://github.com/ifelseboyxx/agy-switch/actions/workflows/ci.yml/badge.svg)](https://github.com/ifelseboyxx/agy-switch/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Zero Network](https://img.shields.io/badge/network-0%20requests-10B981)
![Zero Runtime Deps](https://img.shields.io/badge/runtime%20deps-0-22D3EE)
![OS Keyring](https://img.shields.io/badge/storage-OS%20Keyring%20Only-34D399)
![Platform: macOS · Linux · Windows](https://img.shields.io/badge/platform-macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-lightgrey.svg)
![Node ^22.20 || >=24](https://img.shields.io/badge/node-%5E22.20%20%7C%7C%20%3E%3D24-brightgreen.svg)

[账号安全边界](#账号安全边界) · [安装方式](#安装方式) · [界面预览](#界面预览) · [命令一览](#命令一览) · [配套工具](#配套工具) · [English](README.md)

<img src="assets/preview.zh-CN.png" width="100%" alt="agy-switch 零闪烁终端交互面板：原生终端 Logo、运行进程提醒、多账号配额展示、邮箱打码与一键切回">
<br>
<sub>零闪烁终端交互面板（<code>agy-switch</code>）：原生终端 Logo（Kitty / iTerm2 / TrueColor）、离线配额记忆、邮箱打码与一键切回</sub>

</div>

## 为什么做这个

工作账号和个人账号共用同一个系统钥匙串登录项。反复登出、打开浏览器再登录，容易打断正在进行的工作。

在官方 `agy` CLI 或 Antigravity App 完成登录后，`agy-switch` 可以把各账号的会话保存到系统钥匙串中。切换时，工具会核对旧会话的备份，写入目标凭据并回读校验。

## 账号安全边界

切换账号在本机完成。手动刷新额度时，工具会调用官方 `agy usage`，由官方客户端发起网络请求。

<div align="center">
<img src="assets/security-architecture.zh-CN.svg" width="100%" alt="agy-switch 凭据存储与网络访问示意图：仅官方 Antigravity 与 Google 通信，agy-switch 通过 stdin 写入钥匙串并回读校验，磁盘仅存脱敏元数据">
</div>

### 与常见多账号切换方案的安全对比

| 安全维度 | `agy-switch` | 常见反代 / OAuth 类切号工具 |
| :--- | :--- | :--- |
| **网络请求** | **`agy-switch` 自身零网络**（CI 解析 `src/` 与发布产物 `dist/`，只放行审核过的 Node 内置模块，禁用 `fetch`、`WebSocket`、`eval`；默认切号 100% 离线；手动刷新额度仅透传调用官方 `agy usage`） | 请求 Google OAuth 与私有 `cloudcode-pa` 接口 |
| **Google OAuth 密钥** | **零内置**——100% 走官方 `agy` CLI / Antigravity App 登录 | 硬编码或混淆内置 Google `client_id` / `client_secret` |
| **API 反代 / 后台配额轮询 / 429 轮换** | **无**——只做纯净手动切号；仅被动读本地 `agy-hud` 快照 + 手动单号调用官方 `agy usage` | 后台多号轮询配额、本地代理转发、自动切号轮刷 |
| **二进制补丁 / `state.vscdb` / 设备指纹** | **无**——绝不改二进制、不写 `state.vscdb`、不伪造 `machineId` | 打二进制补丁、注入 protobuf、伪造机器指纹 |
| **凭据存储位置** | **仅存系统原生钥匙串**（`agy-switch-vault`），**磁盘零 Token** | 明文 JSON / `.token` 落在 `~` 目录或私有数据库 |
| **子进程传参防护** | **全程 stdin 管道**（`security -i` / `secret-tool` / PowerShell P/Invoke） | 命令行 `-w <token>` 传参（`ps aux` 直接可见） |
| **运行中进程处理** | 检测 `agy` CLI / `agy server` / `Antigravity.app` 并提示确认，仅优雅重启（**绝不强杀**） | 直接 `pkill -9` / `taskkill /F` 易损毁状态 |
| **旧号刷新 Token 保护** | 切号前**自动回存刷新后的旧号凭据** + 回读 SHA-256 校验 + 写入或校验失败时尝试回滚 | 直接覆盖活跃槽，静默丢掉刷新后的 Token |
| **第三方供应链依赖** | **0 运行时依赖**（单文件可审计产物 `dist/cli.mjs`） | 数十至上百个第三方 npm / Cargo / Electron 依赖 |

请仅在自己的工作账号和个人账号之间手动切换，避免自动轮换账号刷取配额。

### 不在防护范围内的情况

- **以你的身份运行的恶意程序**：同一用户下的任何进程都能读取系统钥匙串和官方客户端的登录状态。零网络保证 `agy-switch` 不把会话发往任何地方，但挡不住本机攻击者。
- **账号风控**：频繁切换是否触发 Google 风控由 Google 决定，零网络不影响这一点。
- **辅助程序**：macOS 钥匙串固定使用 `/usr/bin/security`。其余辅助程序（`secret-tool`、`powershell.exe`、`ps`、`osascript`）先在系统目录查找，再查 `PATH` 中的绝对路径条目，相对路径和空条目一律忽略；Windows 上依赖当前盘符的 `\tools`、`D:tools` 这类条目也算相对路径。官方 `agy` CLI 按 `PATH` 顺序查找，`PATH` 靠前的目录如果不受你控制，仍可能放入假的 `agy`。`agy-switch doctor` 会列出每个辅助程序实际解析到的路径。
- **磁盘上的元数据**：`accounts.json`（权限 `0600`）包含别名、邮箱、账号 ID、Token 指纹和额度快照。Windows 上权限位不生效，靠用户目录 ACL 保护。分享诊断信息前请先脱敏。

完整的信任模型见 [SECURITY.md](SECURITY.md#local-trust-model)。

> 如果工具检测到当前登录已变化，或已保存账号的备份缺失或不一致，操作会停止。先运行 `agy-switch current` 确认登录身份，再用 `agy-switch doctor` 查看受影响的别名。确认当前登录正确后，用 `agy-switch save` 更新备份。

### 自查验证

可以在本机检查索引、钥匙串状态与源码约束。

```bash
# 1. 查看本地索引（含别名、邮箱、指纹、时间戳和可选的额度快照）
cat ~/.gemini/agy-switch/accounts.json

# 2. 只读体检：核验 Node 版本、系统钥匙串、Vault 完整性与历史明文文件冲突
agy-switch doctor

# 3. 在源码仓库中运行 AST 级零网络、零第三方依赖静态安全守卫
pnpm validate
```

## 安装方式

所有安装渠道都信任维护者的 GitHub 账号。Homebrew 在 formula 中锁定 release 的 SHA-256。安装脚本用同一 release 下的 `SHA256SUMS.txt` 校验产物，能发现下载损坏，防不了账号被盗。npm 包附带发布 workflow 生成的 provenance 证明。`curl ... | sh` 一键命令下载的安装脚本本身来自 `main` 分支。`--from-main` 不做校验和验证。需要锁定版本时，给 `install.sh` 传 `--version vX.Y.Z`，给 `install.ps1` 传 `-Version vX.Y.Z`。

需要 **Node.js `^22.20.0 || >=24.0.0`**（macOS / Linux / Windows），以及使用统一认证层的 Google Antigravity（`agy` CLI、Antigravity App 2.0+ 或新版 IDE 扩展，系统钥匙串条目 `service: "gemini"`, `account: "antigravity"`）。Linux 环境需提前安装 `secret-tool`（Debian/Ubuntu: `libsecret-tools`，Fedora/Arch: `libsecret`）。

### 1. Homebrew（推荐 · macOS / Linux）

```bash
brew install ifelseboyxx/tap/agy-switch
```

升级与卸载：

```bash
brew upgrade agy-switch
brew uninstall agy-switch
```

如此前通过旧版 `ifelseboyxx/agy-switch` tap 安装，可执行以下命令迁移：

```bash
brew uninstall agy-switch && brew untap ifelseboyxx/agy-switch && brew install ifelseboyxx/tap/agy-switch
```

### 2. 一键脚本安装（`curl` / PowerShell）

下载零依赖预构建单文件 `agy-switch.mjs` 并校验 SHA-256，安装至 `~/.local/bin/agy-switch`（macOS / Linux，复用 `agy` 已配好的 PATH）或 `%LOCALAPPDATA%\agy-switch`（Windows）：

```bash
# macOS / Linux（下载最新 GitHub Release 并校验 SHA-256）
curl -fsSL https://raw.githubusercontent.com/ifelseboyxx/agy-switch/main/scripts/install.sh | sh

# 如尚未发布 Release tag，可直接从 main 分支安装预构建单文件
curl -fsSL https://raw.githubusercontent.com/ifelseboyxx/agy-switch/main/scripts/install.sh | sh -s -- --from-main

# 卸载
curl -fsSL https://raw.githubusercontent.com/ifelseboyxx/agy-switch/main/scripts/install.sh | sh -s -- --uninstall
```

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/ifelseboyxx/agy-switch/main/scripts/install.ps1 | iex
```

### 3. npm / pnpm 全局安装

```bash
# 从 npm 全局安装
npm install -g agy-switch
# 或
pnpm add -g agy-switch

# 或不经过 npm，直接从 GitHub 安装（仓库已内置预构建 dist/，零构建步骤）
npm install -g github:ifelseboyxx/agy-switch
```

## 界面预览

直接输入 `agy-switch` 即可进入**零闪烁交互面板**（默认英文界面，支持 `agy-switch --lang zh` 或 `-l zh` 切换中文界面；采用备选屏幕缓冲 + DEC 2026 同步帧绘制，退出时原样恢复终端历史、不刷屏不抖动；在支持的终端内原生渲染像素级 Logo——依次支持 Kitty 图形协议、iTerm2 内联图与 TrueColor 半块字符，窄窗自动折叠、自动适配深浅色主题，遵循 `NO_COLOR` 与 `REDUCED_MOTION=1`）：

```text
┌  ◆ agy-switch v0.3.0  · 零网络请求 · 系统原生钥匙串
│
│  当前  ● work <al***@acme.example> · 已保存
│  提示  ! agy CLI 运行中
│  额度  Gemini 5h 32% (2h42m) · 7d 83% (6d21h)  |  Claude/GPT 100%  · 1分钟前
│
│    1 ● work      al***@acme.example       G 5h 32% · 7d 83%   4分钟前
│ ›  2 ○ personal  al***@example.com        G 5h 98% · 7d 95%   15小时前
│    3 ○ lab       al***@example.org        100% (已重置)       3天前
│
│  ✓ 已切换 personal -> work · 已同步 "personal"
│
│  [↑↓/1-9] 移动  [Enter] 切换  [g] 额度  [u] 切回 personal  [a] 添加  [i] 详情  [r] 重命名
└  [d] 删除  [q] 退出
```

### 把复杂留给工具，把简单留给用户

- **渐进增强的安全额度展示**：默认离线，自动读取本机 `agy-hud` 新鲜快照（带防串号时间戳护栏）并将非敏感剩余比例与重置时间记入 `accounts.json`（0 Token），跨过重置窗口离线自动推算为 `100% (reset)`。若本机装有官方 `agy` CLI，面板内按 `[g]`（非阻塞异步、随时可 `Esc` 取消）或执行 `agy-switch quota` 即可通过官方 `agy usage --json` 刷新**当前活跃账号**实时额度；绝不后台轮询或遍历其他账号，纯桌面端环境自动隐藏无噪音。
- **一键切回上个账号**：在任意终端输入 `agy-switch -`（如同 `cd -` / `git checkout -`），或在面板内按 `u` 切回上一个已保存的账号。重新打开面板或重命名账号后也能切回。
- **默认打码**。面板中的邮箱显示为 `al***@example.com`。按 `i` 查看选中账号的完整邮箱，再按 `i` 或 Esc 收起。Esc 依次关闭详情、取消额度刷新、退出面板。`list` 和 `current` 命令输出完整邮箱。
- **首次保存**。在官方 agy CLI 或 Antigravity App 登录后，回到已打开的面板按 `s`，核对别名后按 Enter 保存，无需手动刷新。
- **添加账号**。按 `a` 备份当前登录并清空活跃槽，在另一个终端运行 `agy login` 或在 App 登录，再核对检测到的账号和别名。按 Esc 取消时，如果活跃槽仍为空，工具会尝试恢复原账号。如果已登录新账号，工具会保留新登录，并提示是否需要保存。
- **确认切换**。先核对切换方向，例如 `personal -> work`。如果当前登录尚未保存，按 Enter 会先保存再切换；不保存直接切换请执行 `agy-switch use <别名> --discard-unsaved`。若 App 或空闲的后台 `agy server` 正在运行，按 Enter 会请求优雅重启，按 `s` 则仅切换账号；有活跃轮次的后台服务不会被自动打断。在当前账号上按 Enter 会重新读取登录状态。
- **别名输入**。别名过长或含不支持的字符时，提示框下方会直接显示错误，修正前按 Enter 不会提交。
- **小窗口操作**。用方向键或数字键 `1-9` 选择账号，列表随光标滚动。删除备份需要按 `y` 确认，当前登录不受影响。窗口放不下完整确认内容时，请放大终端后继续，或按 Esc 取消。

### 日常上手 3 步

```bash
# 1. 先在官方 "agy login" 或 Antigravity App 登录第一个账号，归档保存
agy-switch save work

# 2. 通过引导流程添加第二个账号（自动保护旧号、自动侦测新登录）
agy-switch add personal

# 3. 打开交互面板、一键切回上个号，或命令行直接切换
agy-switch
agy-switch -
agy-switch use work --restart-app
agy-switch use work --restart-server
```

## 命令一览

| 命令 | 别名 | 说明 |
| :--- | :--- | :--- |
| `agy-switch` | — | 打开零闪烁交互选择面板（非 TTY 自动回退为 `list`） |
| `agy-switch -` | `use -` | 一键切回上一个活跃账号 |
| `agy-switch use <target>` | `switch` | 切换到目标账号并回读校验（支持拼写纠错提示与自动回存旧号） |
| `agy-switch save [alias]` | — | 将当前活跃会话快照存入系统钥匙串 Vault（省略别名时自动提取邮箱前缀） |
| `agy-switch add [alias]` | — | 引导式官方登录（自动保护旧会话、本地自动侦测登录、取消时保留已有的新登录） |
| `agy-switch list [--json]` | `ls` | 列出已保存账号、当前激活会话及已记录额度（存在时展示） |
| `agy-switch current [--quota] [--json]` | `whoami`, `status` | 查看当前系统钥匙串活跃会话、Vault 同步状态与额度 |
| `agy-switch quota [--json]` | `usage` | 通过官方 `agy usage --json` 刷新当前活跃账号实时额度（无 CLI 时回退本地缓存） |
| `agy-switch rename <target> <new>` | `mv` | 重命名账号别名，不触碰凭据本身 |
| `agy-switch remove <target>` | `rm`, `delete` | 从系统钥匙串 Vault 删除账号（交互终端需二次确认，不退出当前登录态） |
| `agy-switch logout` | — | 清空系统钥匙串中的当前活跃 `gemini:antigravity` 会话 |
| `agy-switch doctor [--json]` | — | 只读体检运行环境、系统钥匙串健康度、Vault 一致性、运行进程（含后台 `agy server`）与明文 Token 文件冲突 |

<details>
<summary><strong>参数、环境变量与本地开发</strong></summary>

### 常用参数

- `-l, --lang <en|zh>`：设置 TUI 与命令行界面语言（默认英文 `en`，传入 `--lang zh` 或 `-l zh` 开启中文界面）
- `-a, --alias <name>`：为 `save` / `add` 指定别名
- `-f, --force`：忽略正在运行的 `agy` CLI / `agy server` / `Antigravity.app` 进程拦截（或跳过交互式 `remove` 确认）
- `--discard-unsaved`：允许在当前会话未保存时直接切换或登出
- `--restart-app`：切换后在 macOS/Linux 上优雅重启 Antigravity 桌面端，在 Windows 上优雅关闭（需从开始菜单重新打开；绝不使用强杀）
- `--restart-server`：切换后通过官方 `agy server restart` 优雅重启空闲的后台 `agy server`（存在活跃轮次或无法确认轮次状态时自动跳过，不打断运行中的任务）
- `--quota`：在 `current` / `use` 时通过官方 `agy usage --json` 实时刷新当前活跃账号额度
- `--json`：输出结构化 JSON（永不含原始 Token）
- `--no-color`：关闭 ANSI 颜色与动态效果

### 环境变量

- `AGY_SWITCH_HOME`：覆盖脱敏索引目录（默认 `~/.gemini/agy-switch`，兼容 `GEMINI_CLI_HOME`）
- `AGY_SWITCH_MACOS_KEYCHAIN`：覆盖 macOS 目标钥匙串路径（用于隔离测试）
- `NO_COLOR`：关闭 ANSI 颜色
- `REDUCED_MOTION=1` / `AGY_SWITCH_REDUCED_MOTION=1`：关闭终端动效与过渡高亮

### 本地开发与校验

```bash
pnpm install
pnpm check:fast   # lint + format:check + typecheck + 安全与结构 AST 守卫
pnpm verify       # 全套并发静态校验 + 构建 + Formula 校验 + 单元与集成测试
pnpm dist:check   # 校验预构建 dist/ 产物与 Homebrew Formula SHA-256 一致性
```

</details>

## 配套工具

如果你在 Antigravity CLI 日常对话中也想实时看清当前模型、剩余配额、上下文占用与 `/swarm` 子代理状态，推荐搭配同作者、同样坚守**零网络请求、零运行时依赖**标准的 **[`agy-hud`](https://github.com/ifelseboyxx/agy-hud)** 一起使用：

- **核心能力**：常驻 `agy` CLI 输入框下方的实时终端状态栏，一目了然展示当前模型与思考强度、`Gemini` / `Claude/GPT` 的 5 小时与 7 天剩余配额、上下文预算进度条、吞吐延迟（`token/s`、`TTFT`、`Cache%`）、离线美元/人民币费用、增强 Git 变更统计、活跃工具 / Skills / MCP 与 `/swarm` 成员状态。
- **配额联动**：`agy-switch` 会在本机读取 `agy-hud` 的最近额度快照，显示已记录的剩余额度和重置倒计时。
- **零构建一键安装**：

```bash
agy plugin install https://github.com/ifelseboyxx/agy-hud
```

安装后在 `agy` 会话内输入 `/hud setup` 即可热重载生效。

## 参与项目

[贡献指南](CONTRIBUTING.md) · [私下报告安全问题](SECURITY.md)

## 许可证

[MIT](./LICENSE)

## Star 历史

<a href="https://star-history.com/#ifelseboyxx/agy-switch&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=ifelseboyxx/agy-switch&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=ifelseboyxx/agy-switch&type=Date&theme=light" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=ifelseboyxx/agy-switch&type=Date" />
  </picture>
</a>
