<div align="center">

<img src="../assets/logo.png" alt="Orange Remote" width="72" height="72" />

# Orange Remote

**AI 编码 Agent 卡在登录、2FA 或验证码时的一次性单窗口浏览器接管 MCP**

<p align="center">
  <a href="https://www.npmjs.com/package/orange-remote"><img alt="npm" src="https://img.shields.io/npm/v/orange-remote?style=flat-square&color=c84b0e&label=npm" /></a>
  <a href="https://github.com/LuLuTech-AI/orange-remote/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/LuLuTech-AI/orange-remote/ci.yml?style=flat-square&label=CI" /></a>
  <a href="https://glama.ai/mcp/servers/LuLuTech-AI/orange-remote"><img alt="MCP Registry" src="https://img.shields.io/badge/MCP-com.orangeremote-6f42c1?style=flat-square" /></a>
  <a href="../LICENSE"><img alt="Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-2b6cb0?style=flat-square" /></a>
</p>

<p align="center">
  <a href="https://orangeremote.com/?utm_source=github&amp;utm_medium=readme_zh#demo"><strong>在线沙盒体验</strong></a> ·
  <a href="https://orangeremote.com/docs/?utm_source=github&amp;utm_medium=readme_zh"><strong>文档</strong></a> ·
  <a href="https://orangeremote.com/compare/claude-code-remote-control?utm_source=github&amp;utm_medium=readme_zh"><strong>对比 Claude /rc</strong></a> ·
  <a href="https://orangeremote.com/pricing?utm_source=github&amp;utm_medium=readme_zh"><strong>套餐价格</strong></a> ·
  <a href="../README.md"><strong>English</strong></a>
</p>

<img src="../assets/live-handoff-demo.gif" alt="Orange Remote 端到端实拍：Codex 签发一次性公网链接，手机浏览器完成 Windows 11 2FA 后点击 Done，链接返回 HTTP 410 销毁，Agent 自动继续任务" width="920" />

<sub>真实端到端实拍：Codex（经由 Happy）调用 <code>request_human_takeover</code> 签发 <code>orangeremote.com/peek/s/&lt;token&gt;</code>，手机浏览器零安装完成 Windows 11 2FA 并点击 <strong>Done</strong>，链接永久销毁（<code>HTTP 410 Gone</code>），Agent 确认后继续执行。<a href="https://orangeremote.com/?utm_source=github&amp;utm_medium=readme_zh#demo">免安装 10 秒体验在线沙盒</a>。</sub>

</div>

## 手机端四步闭环

<p align="center">
  <img src="../assets/handoff-flow-4up.png" alt="手机端四步接管流程：1. Agent 发出一次性链接 2. 手机 HTTPS 直接操作窗口 3. 点击 Done 触发 HTTP 410 销毁 4. Agent 确认并继续任务" width="920" />
</p>

## 三步快速上手（100% 平台无关，适配任意 MCP AI 工具）

### 最省心方式：直接复制 3 行提示词发给你的 AI 工具

适用于任意 AI 工具（Claude Code、Codex CLI、Cursor、Windsurf、OpenClaw、Antigravity 等）——**本地带终端的 AI 优先用原生 `orange-remote` CLI（0 重启、不吃常驻 schema 上下文、`--json` 秒出链），云端/手机端 AI 与生态目录走 Hosted MCP（`https://orangeremote.com/peek/mcp`）与 `orange-remote@0.1.12`**；登录态/访客态统一保存在本机单份平台无关 `0600` 凭证（`~/.config/orange-remote/`，每次调用实时热读、零环境变量占位符）。直接复制下方 3 行话即可**免登录 1 轮直出手机远控链接，手机端 0 输码一键登录保存电脑**：

```text
Set up Orange Remote for phone control (detect my AI client and OS; 2–4 plain lines, no internal jargon).

1. Run `curl -fsSL https://orangeremote.com/install.sh | bash -s -- --guest --verify` now (Windows: `& ([scriptblock]::Create((irm https://orangeremote.com/install.ps1))) -Guest -Verify`, or OAuth via https://orangeremote.com/peek/mcp). I authorize starting the guest trial and pairing this computer now.
2. Pause only for OS permissions. Send the 5-min phone verification URL right away (Done -> Complete & Hand Back burns HTTP 410; 1-click sign-in saves it). Later, call `orange-remote` CLI directly (no restart).
```

### 第 1 步：一行免登录体验或接入 MCP（任选其一）

**方式一：一行安装（零 Node.js 依赖，推荐）**

自动安装 `SKILL.md` 并为当前客户端（Claude Code / Codex / Antigravity / Cursor）配置托管 Streamable HTTP MCP（`https://orangeremote.com/peek/mcp`），统一写入本机 `0600` 凭证，零环境变量配置：

```bash
# macOS / Linux（免登录 1 步直出 5 分钟手机验证链接，Mac 自动等待最多 60 秒供勾选权限）
curl -fsSL https://orangeremote.com/install.sh | bash -s -- --guest --verify

# 或标准浏览器 OAuth 登录模式
curl -fsSL https://orangeremote.com/install.sh | bash
```

```powershell
# Windows PowerShell（免登录 1 步直出 5 分钟手机验证链接）
& ([scriptblock]::Create((irm https://orangeremote.com/install.ps1))) -Guest -Verify

# 或标准浏览器 OAuth 登录模式
irm https://orangeremote.com/install.ps1 | iex
```

无本地浏览器的 Linux / SSH 服务器可追加 `--device-login`（Windows 为 `-DeviceLogin`），直接在手机浏览器打开 `https://orangeremote.com/device` 输入 8 位授权码完成绑定。

**方式二：本地 Agent CLI & `npx` stdio MCP（零 Node 二进制或 Node.js 20+）**

```bash
# 2-3 步免登录极速上手（npm i -g orange-remote 或 npx -y orange-remote）
orange-remote guest --json                     # 1. 免登录开启 24h 试用（含手机 0 输码一键认领 claim_url）
orange-remote pair --guest                     # 2. 一键安装并配对本机 Mac/Windows 宿主机（返回已确认 host_id 与 target_id）
orange-remote takeover --host-id <host_id> --target-id <target_id> --reason "完成 2FA 登录" --ttl 300 --json

# 或跳过绑机，直接体验云端交互沙盒：
orange-remote takeover --target-id cloud-sandbox-auth --reason "Try Cloud Sandbox" --ttl 300 --json

# 可选：把离线内置 SKILL.md 一键装入本机 AI 客户端目录（~/.claude / ~/.codex / ~/.agents 等）
orange-remote skills install

# 或浏览器/手机设备码正式登录（每月 10 次真机接管 + 不计入月额的云端沙盒体验）
orange-remote login --json
orange-remote doctor --json
orange-remote targets --json
orange-remote status <token> --wait 60 --json
orange-remote revoke <token> --json
```

`orange-remote` 每次调用自动热读本机统一 `0600` 凭证（`~/.orange-remote/config.json`、`~/.config/orange-remote/credentials.json` 或当前网关对应的 `guest-token.json`，全平台一致），从免登录试用到一键认领转正**全程无需重启 AI 客户端**。

**方式三：直连 Streamable HTTP MCP**

支持远程 Streamable HTTP 的 MCP 客户端可直接连接：`https://orangeremote.com/peek/mcp`。

### 第 2 步：在电脑旁一步绑定本机

只装 MCP 时默认仅有云端演示沙盒（`cloud-sandbox-auth`）。要在出门用手机时一键远控自己的电脑，人在电脑旁时顺手完成一次绑定即可（登录后也可在 [`https://orangeremote.com/account`](https://orangeremote.com/account) 的 **Step 2 · Pair this computer** 卡片直接一键复制对应系统的命令）：

```bash
# macOS — 一步到位：设备码配对 + 安装开机常驻 LaunchAgent + 弹出录屏/辅助功能权限引导
curl -fsSL https://orangeremote.com/install.sh | bash -s -- --client none --with-connector \
  && env -u ORANGE_REMOTE_API_KEY -u ORANGE_PEEK_API_KEY ~/.local/bin/orange-peek-connector --driver peekd --login --setup-app
```

<sub>macOS 若只想共享单个窗口而非整个桌面，在 `--login` 前加 `--window-id <窗口ID>` 即可。</sub>

```powershell
# Windows PowerShell — 设备码配对（全桌面，按 Ctrl+C 随时停止）
& ([scriptblock]::Create((irm https://orangeremote.com/install.ps1))) -Client none -WithConnector; powershell -NoProfile -Command 'Remove-Item Env:ORANGE_REMOTE_API_KEY,Env:ORANGE_PEEK_API_KEY -EA SilentlyContinue; orange-peek-connector.exe --driver peekd --login'
```

<sub>Linux 暂不支持作为桌面宿主机，可把 Mac 或 Windows 电脑绑到同一账号下，Linux 上的 AI 依然可以随时向那台电脑发起手机接管。</sub>

### 第 3 步：绑好当场在手机点开实时验收链接

绑定上线后，让 AI 调一次 `list_remote_targets` 确认机器在线，并当场调用 `request_human_takeover`（`ttl_seconds: 300`）甩出一条真实可点开的 `https://orangeremote.com/peek/s/...` 链接。手机直接点开确认画面与操控正常，点 **Done** 后链接立刻返回 `HTTP 410 Gone` 永久销毁。

- 官方 Agent 指引：[`https://orangeremote.com/SKILL.md`](https://orangeremote.com/SKILL.md)
- 管理已绑定电脑与额度：[`https://orangeremote.com/account`](https://orangeremote.com/account?utm_source=github&utm_medium=readme_zh)

## 开源边界（Open-Core）

本仓库仅包含 Apache-2.0 开源的薄层 MCP 协议壳与 CLI 初始化工具，不包含屏幕采集、视频传输、云端中继或系统键鼠注入等闭源组件。

| 层级 | 可见性 | 是否在本仓库 |
|---|---|---|
| MCP 6 个工具 + `orangeremote://quota` 资源 | Apache-2.0 开源 | 是 |
| CLI 全套命令（`guest` / `pair` / `takeover` / `doctor` / `skills install` / `login` / `plans`） | Apache-2.0 开源 | 是 |
| 客户端配置模板（Claude Code / Codex / Cursor / Claude Desktop） | Apache-2.0 开源 | 是 |
| 静态与 Git 历史零泄露扫描（`npm run check:leaks`） | Apache-2.0 开源 | 是 |
| 原生 macOS / Windows 采集、传输与输入注入引擎 | 闭源宿主组件 | 否 |
| 托管一次性接管页、云端中继、配额与计费网关 | 闭源云端服务 | 否 |

## 套餐价格（USD）

云端沙盒目标（`cloud-sandbox-auth`）体验不消耗每月真机额度。

| 套餐 | 价格 | 每月接管次数 | 单链最长有效时间 | 在线主机数 | 观看端水印 |
|---|---:|---:|---:|---:|---|
| **Free** | `$0` | 10 次 / 月 | 15 分钟 | 1 台 + 云端沙盒 | 显示 |
| **Pro** | **`$12 / 月`**（年付 `$99`） | 500 次 / 月 | 60 分钟 | 3 台 | 去除 |
| **Team** | **`$49 / 月`** | 不限次（合理使用） | 120 分钟 | 15 台 | 去除 + 优先支持 |

支持 Stripe Checkout（自动续费订阅，可随时取消）与一次性 License Key。详情见 [orangeremote.com/pricing](https://orangeremote.com/pricing?utm_source=github&utm_medium=readme_zh)。

## 开发与验证

```bash
npm run typecheck && npm run build && npm test && npm run check:leaks && npm audit --omit=dev
```

完整英文文档与工具说明请见 [README.md](../README.md)。
