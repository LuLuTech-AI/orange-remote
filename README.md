<div align="center">

<img src="./assets/logo.png" alt="Orange Remote Logo" width="88" height="88" />

# Orange Remote

### Control Mac, Windows & AI Agents from Phone — One-Time Browser Takeover for Unattended Agents

*When Claude Code, Codex, Cursor, or Antigravity hits a login screen, 2FA prompt, CAPTCHA, or payment approval, it sends you a single-window, one-time URL. Tap it on your phone, finish the step, and the link burns permanently (`HTTP 410 Gone`).*

<p align="center">
  <a href="https://orangeremote.com"><img alt="Website" src="https://img.shields.io/badge/website-orangeremote.com-ff6b2b?style=flat-square&logo=safari&logoColor=white" /></a>
  <a href="./LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache--2.0-blue?style=flat-square" /></a>
  <img alt="Node 20+" src="https://img.shields.io/badge/node-20%2B-339933?style=flat-square&logo=node.js&logoColor=white" />
  <a href="https://modelcontextprotocol.io"><img alt="MCP Compatible" src="https://img.shields.io/badge/MCP-compatible-6f42c1?style=flat-square" /></a>
  <img alt="Prod Vulnerabilities" src="https://img.shields.io/badge/npm%20audit-0%20vulns-brightgreen?style=flat-square" />
</p>

<p align="center">
  <a href="https://orangeremote.com"><strong>Website</strong></a> ·
  <a href="https://orangeremote.com/docs/"><strong>Docs</strong></a> ·
  <a href="https://orangeremote.com/compare/claude-code-remote-control"><strong>vs Claude Code /rc</strong></a> ·
  <a href="https://orangeremote.com/pricing"><strong>Pricing</strong></a> ·
  <a href="./README.zh-CN.md"><strong>中文文档</strong></a>
</p>

<br />

<img src="./assets/live-takeover-demo.png" alt="Orange Remote Live Browser Takeover from a Real Mac mini Host" width="880" />

<sub>Real Mac mini (<code>iPhone 17 Pro</code>) live screen streamed through <code>https://orangeremote.com/peek</code> — zero desktop client required on the phone.</sub>

</div>

---

## Why? The "Unattended Agent Problem"

Running AI coding agents 24/7 on a headless Mac mini or Windows PC is awesome — until the agent gets stuck on:

- **OAuth / SSO login expired**
- **2FA / SMS / Authenticator prompt**
- **CAPTCHA / human verification**
- **Checkout / payment confirmation**

Official remote-control features are locked to a single vendor, text-only, or don't support API Key / Bedrock / Vertex setups. **Orange Remote** gives *any* MCP-compatible agent a protocol-level escape hatch to hand you the exact window for 30 seconds — then burn the link immediately.

```mermaid
sequenceDiagram
    participant A as AI Agent (Claude / Codex / Cursor)
    participant G as Orange Remote Gateway (orangeremote.com/peek)
    participant U as Human (Any Mobile/Desktop Browser)

    A->>G: request_human_takeover(target_id, reason)
    G-->>A: One-time URL (https://orangeremote.com/peek/s/...)
    A->>U: Send link (Slack / Feishu / Discord / SMS / Chat)
    U->>G: Open link on phone -> complete login / 2FA / CAPTCHA
    U->>G: Tap "Complete & Hand Back to AI"
    G-->>U: Link permanently burned (HTTP 410 Gone)
    G-->>A: status = "completed" + handoff_note
    A->>A: Resume autonomous task immediately
```

---

## Objective Comparison

| Capability | **Orange Remote** | Claude Code `/remote-control` | Tailscale + SSH + tmux | Jump Desktop / Parsec |
|---|:---:|:---:|:---:|:---:|
| Works with API Key / Bedrock / Vertex | ✅ | ❌ | ✅ | ✅ |
| Unified across Claude / Codex / Cursor / Antigravity | ✅ | ❌ Claude only | Manual | Manual |
| Mac + Windows host support | ✅ | Terminal only | ✅ | ✅ |
| Native browser screen view for login / 2FA / CAPTCHA | ✅ | ❌ Text only | ❌ Text only | ⚠️ Requires app install |
| One-time URL that burns to `HTTP 410` after use | ✅ | ❌ | ❌ | ❌ |
| MCP tool protocol (`request_human_takeover`) | ✅ | ❌ | ❌ | ❌ |
| Built-in interactive Cloud Sandbox target | ✅ | ❌ | ❌ | ❌ |

> Deep-dive comparisons & troubleshooting: [vs Claude Code /rc](https://orangeremote.com/compare/claude-code-remote-control) · [vs Browserbase & Auth Your Agent](https://orangeremote.com/compare/browserbase-auth-your-agent) · [Fix "You must be logged in to use Remote Control"](https://orangeremote.com/blog/claude-code-you-must-be-logged-in-remote-control) · [Fix SSH OAuth/2FA Loops](https://orangeremote.com/blog/claude-code-oauth-login-loop-ssh-headless) · [HTTP 410 Security Model](https://orangeremote.com/blog/ai-agent-human-in-the-loop-security-http-410)

---

## 30-Second Quickstart

Requires **Node.js 20+**.

```bash
git clone https://github.com/LuLuTech-AI/orange-remote.git
cd orange-remote
npm install
npm run build

# Create a Free account (3 takeover sessions/mo + interactive Cloud Sandbox)
node dist/index.js setup --email you@example.com

# Verify gateway health, API key, targets, and remaining quota
node dist/index.js doctor
```

`setup` stores your key at `~/.orange-remote/config.json` (`0600` permissions) and prints copy-paste MCP snippets.

### Live Endpoints

- **Official Website & Docs:** [`https://orangeremote.com`](https://orangeremote.com)
- **Cloud Gateway API:** `https://orangeremote.com/peek`
- **Direct Streamable HTTP MCP:** `https://orangeremote.com/peek/mcp`
- **MCP Discovery Server Card:** `https://orangeremote.com/.well-known/mcp/server-card.json`
- **Glama MCP Directory & Inspector:** [`glama.ai/mcp/servers/LuLuTech-AI/orange-remote`](https://glama.ai/mcp/servers/LuLuTech-AI/orange-remote) — browse tools, check quality score, and test online with MCP Inspector

### Client Configurations

Ready-to-use templates live in [`examples/`](./examples):

<details>
<summary><strong>Claude Code / Cursor / Claude Desktop (JSON)</strong></summary>

```json
{
  "mcpServers": {
    "orange-remote": {
      "command": "node",
      "args": ["/absolute/path/to/orange-remote/dist/index.js"],
      "env": {
        "ORANGE_REMOTE_API_URL": "https://orangeremote.com/peek"
      }
    }
  }
}
```
</details>

<details>
<summary><strong>OpenAI Codex CLI (<code>~/.codex/config.toml</code>)</strong></summary>

```toml
[mcp_servers.orange-remote]
command = "node"
args = ["/absolute/path/to/orange-remote/dist/index.js"]

[mcp_servers.orange-remote.env]
ORANGE_REMOTE_API_URL = "https://orangeremote.com/peek"
```
</details>

You can also set `ORANGE_REMOTE_API_KEY` via environment variable instead of the config file (legacy `ORANGE_PEEK_*` variables remain supported).

---

## Screenshot Gallery (End-to-End Flow)

<table>
  <tr>
    <td width="33%" align="center"><strong>1. Live Host Takeover</strong></td>
    <td width="33%" align="center"><strong>2. 2FA Verified (Sandbox)</strong></td>
    <td width="33%" align="center"><strong>3. One-Time Link Burned</strong></td>
  </tr>
  <tr>
    <td><img src="./assets/live-takeover-demo.png" alt="Live Host Remote Takeover" /></td>
    <td><img src="./assets/sandbox-2fa-verified.png" alt="2FA Verification Complete" /></td>
    <td><img src="./assets/link-burned-410.png" alt="HTTP 410 Link Burned" /></td>
  </tr>
  <tr>
    <td><sub>Real Mac mini frame stream &amp; remote input via browser — no client install needed.</sub></td>
    <td><sub>Interactive Cloud Sandbox verifies OTP / login handoff flow in seconds.</sub></td>
    <td><sub>Completing or revoking burns the token permanently (<code>HTTP 410 Gone</code>) with handoff note.</sub></td>
  </tr>
</table>

---

## MCP Tools Reference

| Tool | Description |
|---|---|
| `list_remote_targets` | Lists online hosts/windows bound to your account plus the built-in interactive Cloud Sandbox (`cloud-sandbox-auth`). |
| `request_human_takeover` | Mints a short-lived one-time URL (`/s/<token>`). Supports `wait_for_completion` long-polling so your agent resumes automatically. |
| `get_takeover_status` | Polls session status, `actions_count`, `handoff_note`, and remaining TTL (`wait_seconds` up to 60s). |
| `cancel_takeover` | Immediately revokes and burns a takeover URL (`HTTP 410`). |
| `get_account_quota` | Shows current plan tier, monthly sessions used/remaining, TTL cap, watermark status, and upgrade URL. |
| `redeem_license_key` | Redeems a single-use Pro/Team license key (`OPPRO-...` / `OPTEAM-...`) to unlock quota instantly. |

Also exposes MCP resource **`orangeremote://quota`** returning live JSON quota state.

---

## Open-Core Architecture

This repository intentionally exposes **only** the thin MCP protocol wrapper and CLI bootstrap. It contains **zero** screen-capture, video-encoding, relay, or OS input-injection code.

| Layer | Visibility | In this repo? |
|---|---|---|
| MCP stdio server (6 tools + `orangepeek://quota` resource) | **Open Source (Apache-2.0)** | ✅ Yes |
| CLI bootstrap (`setup`, `doctor`, `plans`) | **Open Source (Apache-2.0)** | ✅ Yes |
| Client configs (Claude Code, Codex, Cursor, Claude Desktop) | **Open Source (Apache-2.0)** | ✅ Yes |
| Zero-leak static & git-history scanner (`npm run check:leaks`) | **Open Source (Apache-2.0)** | ✅ Yes |
| Native macOS/Windows capture, UDP/FEC streaming & input injection | Proprietary Host Engine | ❌ No |
| Hosted one-time URL viewer, relay, quota & billing gateway | Proprietary Cloud | ❌ No |

---

## Cloud Gateway Pricing (USD)

| Plan | Price | Monthly Sessions | Max Link TTL | Hosts | Watermark |
|---|---:|---:|---:|---:|:---:|
| **Free** | `$0` | 3 / mo | 5 min | 1 + Cloud Sandbox | Yes |
| **Pro** | **`$12 / mo`** (`$99 / yr`) | 100 / mo | 30 min | 3 | Removed |
| **Team** | **`$49 / mo`** | 1,000 / mo | 60 min | 15 | Removed |

Supports **crypto checkout (NOWPayments — live)**, **Stripe Checkout**, and instant single-use license keys. Manage plans at [**orangeremote.com/pricing**](https://orangeremote.com/pricing).

---

## Security Model

- **128-bit single-use tokens**: Strictly clamped to your plan's maximum TTL.
- **Immediate link burn**: Completing, revoking, or expiring a session immediately switches `/s/<token>`, state, frame, stream, and input endpoints to **`HTTP 410 Gone`**.
- **HTTPS-only client**: Rejects plain `http://` URLs except `localhost` / `127.0.0.1` / `::1` for local testing.
- **Automated zero-leak CI**: Run `npm run check:leaks` anytime to scan every file and full git history for secrets, private IPs, local paths, or proprietary identifiers.
- Report vulnerabilities via [SECURITY.md](./SECURITY.md).

## Development & Verification

```bash
npm run typecheck
npm run build
npm test
npm run check:leaks
npm audit --omit=dev
```

## License

Apache License 2.0 — see [LICENSE](./LICENSE).
