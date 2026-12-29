<div align="center">

<img src="./assets/logo.png" alt="Orange Remote Logo" width="88" height="88" />

# Orange Remote（`orange-peek-mcp`）

### 手机远程控制 Mac / Windows 与 AI Agent — 无人值守一次性浏览器接管 MCP

*当 Claude Code、Codex、Cursor、Antigravity 卡在登录、2FA、CAPTCHA 或支付确认时，自动签发一次性单窗口接管链接。手机点开即用，点完即焚（`HTTP 410 Gone`）。*

<p align="center">
  <a href="https://orangeremote.com"><strong>官网</strong></a> ·
  <a href="https://orangeremote.com/docs/"><strong>文档</strong></a> ·
  <a href="https://orangeremote.com/compare/claude-code-remote-control"><strong>对比 Claude /rc</strong></a> ·
  <a href="https://orangeremote.com/pricing"><strong>套餐价格</strong></a> ·
  <a href="./README.md"><strong>English</strong></a>
</p>

<br />

<img src="./assets/live-takeover-demo.png" alt="Orange Remote 实机接管画面" width="880" />

</div>

---

## 核心能力与云端入口

- **海外官网与文档站**：[`https://orangeremote.com`](https://orangeremote.com)
- **云端接管网关 API**：`https://orangeremote.com/peek`
- **Streamable HTTP MCP 端点**：`https://orangeremote.com/peek/mcp`

## 开源边界（Open-Core）

本仓库**仅暴露**薄层 MCP 协议壳与 CLI 初始化工具，**不包含**任何屏幕采集、视频编码、中继转发或系统输入注入等闭源核心代码。

| 层级 | 可见性 | 是否在本仓库 |
|---|---|:---:|
| MCP 6 个工具 + `orangepeek://quota` 资源 | **Apache-2.0 开源** | ✅ 是 |
| CLI 初始化（`setup` / `doctor` / `plans`） | **Apache-2.0 开源** | ✅ 是 |
| 各客户端配置示例（Claude Code / Codex / Cursor / Claude Desktop） | **Apache-2.0 开源** | ✅ 是 |
| 零泄露静态与历史扫描（`npm run check:leaks`） | **Apache-2.0 开源** | ✅ 是 |
| 原生画面采集、低延迟传输与键鼠注入引擎 | 闭源宿主组件 | ❌ 否 |
| 托管接管页、云端中继、配额与真实支付系统 | 闭源云端网关 | ❌ 否 |

## 30 秒快速开始

需要 Node.js 20+：

```bash
git clone https://github.com/chengjiangchang/orange-peek-mcp.git
cd orange-peek-mcp
npm install
npm run build

# 注册免费账号（每月 3 次接管 + 内置可交互云端沙盒目标）
node dist/index.js setup --email you@example.com

# 检查网关连通性、API Key、可用目标和剩余配额
node dist/index.js doctor
```

## 端到端实机截图

| 1. 实机浏览器接管 | 2. 沙盒 2FA 验证通过 | 3. 链接阅后即焚（HTTP 410） |
|---|---|---|
| ![Live Takeover](./assets/live-takeover-demo.png) | ![2FA Verified](./assets/sandbox-2fa-verified.png) | ![Link Burned 410](./assets/link-burned-410.png) |

## 套餐价格（USD）

- **Free ($0)**：3 次/月，最长 5 分钟 TTL，1 台宿主 + 云端沙盒，带水印。
- **Pro ($12/月 或 $99/年)**：100 次/月，最长 30 分钟 TTL，3 台宿主，去水印。
- **Team ($49/月)**：1,000 次/月，最长 60 分钟 TTL，15 台宿主，去水印。

支持 **NOWPayments 实时加密货币账单**、**Stripe Checkout** 适配器以及一次性 License Key。详情见 [orangeremote.com/pricing](https://orangeremote.com/pricing)。

## 开发与验证

```bash
npm run typecheck && npm run build && npm test && npm run check:leaks && npm audit --omit=dev
```

完整英文文档请见 [README.md](./README.md)。
