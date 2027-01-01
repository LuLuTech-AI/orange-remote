<div align="center">

<img src="./assets/logo.png" alt="Orange Remote" width="72" height="72" />

# Orange Remote

**AI 编码 Agent 卡在登录、2FA 或验证码时的一次性单窗口浏览器接管 MCP**

<p align="center">
  <a href="https://www.npmjs.com/package/orange-remote"><img alt="npm" src="https://img.shields.io/npm/v/orange-remote?style=flat-square&color=c84b0e&label=npm" /></a>
  <a href="https://github.com/LuLuTech-AI/orange-remote/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/LuLuTech-AI/orange-remote/ci.yml?style=flat-square&label=CI" /></a>
  <a href="https://glama.ai/mcp/servers/LuLuTech-AI/orange-remote"><img alt="MCP Registry" src="https://img.shields.io/badge/MCP-com.orangeremote-6f42c1?style=flat-square" /></a>
  <a href="./LICENSE"><img alt="Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-2b6cb0?style=flat-square" /></a>
</p>

<p align="center">
  <a href="https://orangeremote.com/#demo"><strong>在线沙盒体验</strong></a> ·
  <a href="https://orangeremote.com/docs/"><strong>文档</strong></a> ·
  <a href="https://orangeremote.com/compare/claude-code-remote-control"><strong>对比 Claude /rc</strong></a> ·
  <a href="https://orangeremote.com/pricing"><strong>套餐价格</strong></a> ·
  <a href="./README.md"><strong>English</strong></a>
</p>

<img src="./assets/live-handoff-demo.gif" alt="Orange Remote 端到端实拍：Codex 签发一次性公网链接，手机浏览器完成 Windows 11 2FA 后点击 Done，链接返回 HTTP 410 销毁，Agent 自动继续任务" width="920" />

<sub>真实端到端实拍：Codex（经由 Happy）调用 <code>request_human_takeover</code> 签发 <code>orangeremote.com/peek/s/&lt;token&gt;</code>，手机浏览器零安装完成 Windows 11 2FA 并点击 <strong>Done</strong>，链接永久销毁（<code>HTTP 410 Gone</code>），Agent 确认后继续执行。<a href="https://orangeremote.com/#demo">免安装 10 秒体验在线沙盒</a>。</sub>

</div>

## 手机端四步闭环

<p align="center">
  <img src="./assets/handoff-flow-4up.png" alt="手机端四步接管流程：1. Agent 发出一次性链接 2. 手机 HTTPS 直接操作窗口 3. 点击 Done 触发 HTTP 410 销毁 4. Agent 确认并继续任务" width="920" />
</p>

## 30 秒快速接入

### 方式一：一行安装（零 Node.js 依赖，推荐）

自动安装 `SKILL.md` 并为 Claude Code、Codex CLI、Cursor、Antigravity 配置托管 Streamable HTTP MCP（`https://orangeremote.com/peek/mcp`）：

```bash
# macOS / Linux
curl -fsSL https://orangeremote.com/install.sh | bash
```

```powershell
# Windows PowerShell
irm https://orangeremote.com/install.ps1 | iex
```

无本地浏览器的 Linux / SSH 服务器可追加 `--device-login`（Windows 为 `-DeviceLogin`），直接在手机浏览器打开 `https://orangeremote.com/device` 输入 8 位授权码完成绑定。

### 方式二：`npx` 本地 stdio MCP（Node.js 20+）

```bash
# 创建免费账号（每月 10 次真机接管 + 不计入额度的云端沙盒体验）
npx -y orange-remote setup --email you@example.com

# 检查网关连通性、API Key、在线目标与剩余额度
npx -y orange-remote doctor
```

### 方式三：直连 Streamable HTTP MCP

支持远程 Streamable HTTP 的 MCP 客户端可直接连接：`https://orangeremote.com/peek/mcp`。

## 开源边界（Open-Core）

本仓库仅包含 Apache-2.0 开源的薄层 MCP 协议壳与 CLI 初始化工具，不包含屏幕采集、视频传输、云端中继或系统键鼠注入等闭源组件。

| 层级 | 可见性 | 是否在本仓库 |
|---|---|---|
| MCP 6 个工具 + `orangeremote://quota` 资源 | Apache-2.0 开源 | 是 |
| CLI 初始化（`setup` / `doctor` / `plans`） | Apache-2.0 开源 | 是 |
| 客户端配置模板（Claude Code / Codex / Cursor / Claude Desktop） | Apache-2.0 开源 | 是 |
| 静态与 Git 历史零泄露扫描（`npm run check:leaks`） | Apache-2.0 开源 | 是 |
| 原生 macOS / Windows 采集、传输与输入注入引擎 | 闭源宿主组件 | 否 |
| 托管一次性接管页、云端中继、配额与计费网关 | 闭源云端服务 | 否 |

## 套餐价格（USD）

云端沙盒目标（`cloud-sandbox-auth`）体验不消耗每月真机额度。

| 套餐 | 价格 | 每月接管次数 | 单链最长有效时间 | 在线主机数 | 观看端水印 |
|---|---:|---:|---:|---:|---|
| **Free** | `$0` | 10 次 / 月 | 15 分钟 | 1 台 + 云端沙盒 | 显示 |
| **Pro** | **`$12 / 月`**（年付 `$99`） | 100 次 / 月 | 60 分钟 | 3 台 | 去除 |
| **Team** | **`$49 / 月`** | 1,000 次 / 月 | 120 分钟 | 15 台 | 去除 + 优先支持 |

支持 Stripe（银行卡 / Apple Pay / Google Pay）、NOWPayments（USDT / 加密货币）与一次性 License Key。详情见 [orangeremote.com/pricing](https://orangeremote.com/pricing)。

## 开发与验证

```bash
npm run typecheck && npm run build && npm test && npm run check:leaks && npm audit --omit=dev
```

完整英文文档与工具说明请见 [README.md](./README.md)。
