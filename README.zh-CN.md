# OrangePeek MCP（中文说明）

**Apache-2.0 开源**的薄层 [MCP](https://modelcontextprotocol.io) 协议封装，让 Claude Code、Codex、Cursor、Claude Desktop 等 AI Agent 在遇到登录、二次验证、CAPTCHA 或支付确认时，签发一个**一次性、单窗口、短效的远程接管 URL**。

用户在手机浏览器点开链接完成操作，点击 **Complete & Hand Back to AI** 后，链接立即作废（**`HTTP 410 Gone`**），AI 自动恢复执行。

> **海外云端网关：** `https://lulucli.com/peek`  
> **Streamable HTTP MCP 端点：** `https://lulucli.com/peek/mcp`

## 开源边界（Open-Core）

本仓库**只暴露** MCP 协议壳与 CLI 初始化工具，**不包含**任何屏幕采集、视频编码、中继转发或系统输入注入等闭源核心实现。

- 开源：MCP 6 个工具、`setup / doctor / plans` CLI、各客户端配置示例、零泄露静态检查脚本 `scripts/check-leaks.mjs`。
- 闭源：托管接管页面、云端中继、配额计费引擎、宿主采集与键鼠注入连接器。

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

运行验证：

```bash
npm run typecheck && npm run build && npm test && npm run check:leaks
```

## 套餐价格（USD）

- **Free ($0)**：3 次/月，最长 5 分钟 TTL，1 台宿主 + 云端沙盒，带水印。
- **Pro ($12/月 或 $99/年)**：100 次/月，最长 30 分钟 TTL，3 台宿主，去水印。
- **Team ($49/月)**：1,000 次/月，最长 60 分钟 TTL，15 台宿主，去水印。

完整说明见 [README.md](./README.md)。
