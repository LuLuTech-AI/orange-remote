# MCP Directory Distribution & Launch Kit

Use this metadata kit to publish **Orange Remote** across the major Model Context Protocol (MCP) registries and developer discovery indexes.

## Canonical Metadata

- **Name:** Orange Remote (`orange-remote`)
- **Tagline (≤100 chars):** One-time single-window HTTPS takeover links for AI agents blocked on login, 2FA, or CAPTCHA (HTTP 410).
- **Homepage:** `https://orangeremote.com`
- **Documentation:** `https://orangeremote.com/docs/`
- **Repository:** `https://github.com/LuLuTech-AI/orange-remote`
- **License:** `Apache-2.0`
- **Hosted Streamable HTTP Endpoint:** `https://orangeremote.com/peek/mcp`
- **Machine-Readable Server Card:** `https://orangeremote.com/.well-known/mcp/server-card.json`
- **Zero-Node Quick Install:** `curl -fsSL https://orangeremote.com/install.sh | bash`
- **Categories / Tags:** `human-in-the-loop`, `remote-desktop`, `authentication`, `2fa`, `captcha`, `claude-code`, `codex`, `cursor`, `antigravity`, `macos`, `windows`, `mcp-server`

## 1. GitHub Repository Metadata (5-Minute Setup)

Run once with an authenticated GitHub CLI (`gh`):

```bash
gh repo edit LuLuTech-AI/orange-remote \
  --homepage "https://orangeremote.com" \
  --description "Open-source CLI & MCP server for one-time, single-window phone takeover links when AI agents hit login, 2FA, or CAPTCHA (HTTP 410 burn)." \
  --add-topic cli \
  --add-topic mcp \
  --add-topic mcp-server \
  --add-topic openclaw \
  --add-topic claude-code \
  --add-topic codex \
  --add-topic cursor \
  --add-topic ai-agents \
  --add-topic browser-automation \
  --add-topic headless-mac-mini \
  --add-topic human-in-the-loop \
  --add-topic remote-desktop \
  --add-topic 2fa \
  --add-topic captcha \
  --add-topic macos \
  --add-topic windows
```

## 2. Target MCP Directories Checklist

| Directory | Manifest / Submission Entry | Status |
|---|---|---|
| **Official MCP Registry** | `server.json` (included at repo root) via `mcp-publisher publish` | Ready |
| **Glama.ai** | `glama.json` (included at repo root) — claim ownership & sync | Indexed, claim ready |
| **Smithery.ai** | `smithery.yaml` (included at repo root) — submit `https://github.com/LuLuTech-AI/orange-remote` | Ready |
| **mcpservers.org** | Submit `https://github.com/LuLuTech-AI/orange-remote` under *Browser / Human-in-the-Loop / Security* | Ready |
| **mcpmarket.com** | Submit `https://github.com/LuLuTech-AI/orange-remote` + `https://orangeremote.com/peek/mcp` | Ready |
| **PulseMCP** | Submit via `pulsemcp.com/servers/submit` referencing `server.json` | Ready |
| **punkpeye/awesome-mcp-servers** | PR entry below under *Security* or *Developer Tools* | Ready |

## 3. Ready-to-Paste `awesome-mcp-servers` PR Line

```markdown
- [LuLuTech-AI/orange-remote](https://github.com/LuLuTech-AI/orange-remote) 📇 ☁️ 🍎 🪟 - Open-source MCP server (`Apache-2.0`) that lets AI coding agents (Claude Code, Codex CLI, Cursor, Antigravity) mint one-time, single-window HTTPS takeover links for login, 2FA, and CAPTCHA prompts on macOS and Windows — permanently burning links to `HTTP 410 Gone` after hand-back.
```
