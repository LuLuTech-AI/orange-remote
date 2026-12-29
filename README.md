# OrangePeek MCP

Thin, **Apache-2.0 open-source** [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server that lets AI agents (Claude Code, Codex, Cursor, Claude Desktop) mint **one-time, single-window remote takeover URLs** whenever they hit a login screen, 2FA prompt, CAPTCHA, or payment approval.

The human taps the link on their phone, finishes the step, clicks **Complete & Hand Back to AI**, and the link **burns permanently (`HTTP 410 Gone`)** while the agent resumes immediately.

> **Live Cloud Gateway:** `https://lulucli.com/peek`  
> **Direct Streamable HTTP MCP:** `https://lulucli.com/peek/mcp`

---

## Open-Core Architecture

This repository exposes **only** the thin MCP protocol wrapper and CLI setup tool. It contains **zero** screen-capture, video-encoding, relay, or OS input-injection code.

| Layer | Visibility | Included here? |
|---|---|---|
| MCP stdio server (`list_remote_targets`, `request_human_takeover`, `get_takeover_status`, `cancel_takeover`, `get_account_quota`, `redeem_license_key`) | **Open Source (Apache-2.0)** | Yes |
| CLI bootstrap (`setup`, `doctor`, `plans`) | **Open Source (Apache-2.0)** | Yes |
| Client configs (Claude Code, Codex, Cursor, Claude Desktop) | **Open Source (Apache-2.0)** | Yes |
| Zero-leak scanner (`npm run check:leaks`) | **Open Source (Apache-2.0)** | Yes |
| Native desktop/mobile capture & input injection engine | Proprietary Cloud / Host Agent | **No** |
| Hosted one-time URL viewer, relay, quota & billing backend | Proprietary Cloud | **No** |

---

## 30-Second Quickstart

Requires **Node.js 20+**.

```bash
git clone https://github.com/chengjiangchang/orange-peek-mcp.git
cd orange-peek-mcp
npm install
npm run build

# Create a Free account (3 takeover sessions/mo + interactive Cloud Sandbox)
node dist/index.js setup --email you@example.com

# Verify gateway health, API key, targets, and remaining quota
node dist/index.js doctor
```

`setup` saves your API key to `~/.orange-peek/config.json` with `0600` permissions and prints a ready-to-paste MCP config snippet.

---

## Configure Your MCP Client

See ready-made files in [`examples/`](./examples):

- **Claude Code / Cursor / Claude Desktop**:
  ```json
  {
    "mcpServers": {
      "orange-peek": {
        "command": "node",
        "args": ["/absolute/path/to/orange-peek-mcp/dist/index.js"],
        "env": {
          "ORANGE_PEEK_API_URL": "https://lulucli.com/peek"
        }
      }
    }
  }
  ```
- **Codex (`~/.codex/config.toml`)**:
  ```toml
  [mcp_servers.orange-peek]
  command = "node"
  args = ["/absolute/path/to/orange-peek-mcp/dist/index.js"]

  [mcp_servers.orange-peek.env]
  ORANGE_PEEK_API_URL = "https://lulucli.com/peek"
  ```

You can also pass `ORANGE_PEEK_API_KEY` via environment variable instead of the config file.

---

## MCP Tools Reference

| Tool | Purpose |
|---|---|
| `list_remote_targets` | Lists online hosts/windows bound to your account plus the built-in interactive Cloud Sandbox target (`cloud-sandbox-auth`). |
| `request_human_takeover` | Mints a short-lived one-time URL (`/s/<token>`). Supports optional `wait_for_completion` long-polling so the agent resumes the moment the human clicks **Complete & Hand Back to AI**. Returns L1 (`plain_text`), L2 (`og`), and L3 (`mcp_app_resource_uri`) metadata. |
| `get_takeover_status` | Polls session status, `actions_count`, `handoff_note`, and remaining TTL (`wait_seconds` up to 60s). |
| `cancel_takeover` | Immediately revokes and burns a takeover URL (`HTTP 410`). |
| `get_account_quota` | Shows current plan tier, monthly sessions used/remaining, TTL cap, watermark flag, and upgrade URL. |
| `redeem_license_key` | Redeems a single-use Pro/Team license key (`OPPRO-...` / `OPTEAM-...`) to unlock quota immediately. |

Also exposes MCP resource `orangepeek://quota` returning live JSON quota state.

---

## Pricing (Cloud Gateway)

| Plan | Price | Monthly Sessions | Max Link TTL | Hosts | Watermark |
|---|---|---|---|---|---|
| **Free** | `$0` | 3 / mo | 5 min | 1 + Cloud Sandbox | Yes |
| **Pro** | `$12 / mo` (`$99 / yr`) | 100 / mo | 30 min | 3 | Removed |
| **Team** | `$49 / mo` | 1,000 / mo | 60 min | 15 | Removed |

When a Free account hits its monthly limit, `request_human_takeover` returns a structured `QUOTA_EXCEEDED` error (`HTTP 402`) with the exact upgrade URL and available plans.

---

## Security Model

- **One-time short-lived URLs**: 128-bit URL-safe random tokens; clamped to plan max TTL.
- **Immediate link burn**: Completing, revoking, or expiring a session immediately switches `/s/<token>`, state, frame, stream, and input endpoints to **`HTTP 410 Gone`**.
- **HTTPS-only enforcement**: The client refuses plain `http://` endpoints except `localhost` / `127.0.0.1` / `::1` for local testing.
- **No secrets in repo**: Run `npm run check:leaks` anytime to verify zero credentials, private IPs, or proprietary code.

---

## Development & Verification

```bash
npm run typecheck
npm run build
npm test
npm run check:leaks
```

## License

Apache License 2.0 — see [LICENSE](./LICENSE).  
[中文说明 (Chinese README)](./README.zh-CN.md)
