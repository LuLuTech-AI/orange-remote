<div align="center">

<img src="./assets/logo.png" alt="Orange Remote" width="72" height="72" />

# Orange Remote

**CLI & MCP server for one-time, single-window phone handoff when AI agents hit login, 2FA, or CAPTCHA (HTTP 410 burn).**

<p align="center">
  <a href="https://www.npmjs.com/package/orange-remote"><img alt="npm" src="https://img.shields.io/npm/v/orange-remote?style=flat-square&color=c84b0e&label=npm" /></a>
  <a href="https://github.com/LuLuTech-AI/orange-remote/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/LuLuTech-AI/orange-remote/ci.yml?style=flat-square&label=CI" /></a>
  <a href="https://glama.ai/mcp/servers/LuLuTech-AI/orange-remote"><img alt="MCP Registry" src="https://img.shields.io/badge/MCP-com.orangeremote-6f42c1?style=flat-square" /></a>
  <a href="https://github.com/LuLuTech-AI/orange-remote/blob/main/LICENSE"><img alt="Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-2b6cb0?style=flat-square" /></a>
  <img alt="Node 20+" src="https://img.shields.io/badge/node-%3E%3D20-339933?style=flat-square" />
</p>

<p align="center">
  <a href="https://orangeremote.com/?utm_source=npm_github&amp;utm_medium=readme#demo"><strong>10s Live Sandbox</strong></a> ·
  <a href="https://orangeremote.com/assets/hapi-handoff.mp4"><strong>15s Video Demo</strong></a> ·
  <a href="#quickstart"><strong>CLI &amp; MCP Quickstart</strong></a> ·
  <a href="#security-model"><strong>HTTP 410 Security</strong></a> ·
  <a href="https://orangeremote.com/docs/?utm_source=npm_github&amp;utm_medium=readme"><strong>Docs</strong></a> ·
  <a href="https://orangeremote.com/pricing?utm_source=npm_github&amp;utm_medium=readme"><strong>Pricing</strong></a> ·
  <a href="https://github.com/LuLuTech-AI/orange-remote/blob/main/docs/README.zh-CN.md"><strong>中文</strong></a>
</p>

<img src="./assets/live-handoff-demo.gif" alt="Orange Remote end-to-end demo: Codex in Happy mints a public orangeremote.com link, human completes Windows 11 2FA from phone browser, taps Done, link burns with HTTP 410, and Codex resumes." width="920" />

<sub>Real end-to-end capture: an AI agent mints <code>orangeremote.com/peek/s/&lt;token&gt;</code>, you complete login/2FA in your phone browser with no app installed, tap <strong>Done</strong>, the link permanently burns to <code>HTTP 410 Gone</code>, and the agent resumes. Watch the <a href="https://orangeremote.com/assets/hapi-handoff.mp4">15s Mac single-window 2FA clip</a>, the <a href="https://orangeremote.com/assets/orange-remote-demo.mp4">full 48s walkthrough</a>, or <a href="https://orangeremote.com/?utm_source=npm_github&amp;utm_medium=readme#demo">try the interactive Cloud Sandbox in 10 seconds</a>.</sub>

</div>

## Why this exists (CLI-First + Hosted MCP)

Unattended coding and browser agents on a headless Mac mini, Windows workstation, or SSH server (Claude Code, Codex CLI, Cursor, OpenClaw, Antigravity) can write code, run tests, and deploy until a site hits an expired OAuth session, a 6-digit 2FA prompt, a CAPTCHA, or a checkout approval.

Orange Remote gives any agent a single-window escape hatch via **zero-restart native CLI (`orange-remote`)** or **Hosted Streamable HTTP MCP (`https://orangeremote.com/peek/mcp`)**:

1. **Zero-login instant test (`--guest --verify`) or targeted CLI/MCP handoff**: run the one-line guest trial on a fresh Mac/Windows machine for an instant 5-minute phone link (guest trial shares the **full desktop** by default, so close private apps first; for single-window macOS sharing, pair explicitly with `--window-id <id>` in Step 2 below), or call `~/.local/bin/orange-remote takeover --host-id <h> --target-id <t> --reason "Finish 2FA" --json` / `request_human_takeover` over MCP in any chat surface (Claude Code, Codex, Cursor, OpenClaw, Happy, cc-connect, Slack, Discord, Feishu, or SMS).
2. **Phone browser, no app installed**: open the short-lived HTTPS link in mobile Safari or Chrome, complete the login or 2FA inside the shared macOS window (when configured with `--window-id`) or full desktop (default guest trial / Windows), and tap **Done**.
3. **Burns to `HTTP 410 Gone` and resumes**: the link permanently self-destructs across every HTML, frame, and input endpoint; the CLI (`orange-remote status <token> --wait 60 --json`) or MCP receives `completed` plus your optional handoff note and resumes on its own.

## Step-by-step on your phone

<p align="center">
  <img src="./assets/handoff-flow-4up.png" alt="Four-step mobile handoff flow: 01 Agent sends one-time link, 02 Control window on phone over HTTPS, 03 Tap Done and link burns with HTTP 410, 04 Agent verifies status and resumes." width="920" />
</p>

<details>
<summary>Protocol sequence diagram</summary>

```mermaid
sequenceDiagram
    participant A as AI Agent (Claude / Codex / Cursor / Happy)
    participant G as Orange Remote Gateway (orangeremote.com/peek)
    participant U as Human (Any Mobile or Desktop Browser)

    A->>G: request_human_takeover(target_id, reason)
    G-->>A: One-time URL (https://orangeremote.com/peek/s/...)
    A->>U: Send link in existing chat
    U->>G: Open link on phone and finish login / 2FA / CAPTCHA
    U->>G: Tap Done
    G-->>U: Link permanently burned (HTTP 410 Gone)
    G-->>A: status = "completed" + handoff_note
    A->>A: Resume task
```

</details>

## Quickstart (3 steps, works with any MCP AI agent)

Want to see it work before installing anything? Open the hosted [Cloud Sandbox](https://orangeremote.com/?utm_source=npm_github&utm_medium=readme#demo) in your browser to run a live 2FA handoff and inspect the `HTTP 410` burn.

### Fastest way: paste one platform-agnostic prompt into your AI agent

Works in any AI agent (Claude Code, Codex CLI, Cursor, Windsurf, OpenClaw, Antigravity, or custom hosts) — **CLI-First for local agents with shell access (zero restart, instant `--json`), plus Hosted Streamable HTTP MCP (`https://orangeremote.com/peek/mcp`) and `orange-remote@0.1.12` for cloud/mobile apps & MCP directories**. Both ship built-in onboarding guidance and share one platform-agnostic `0600` local credential store (`~/.config/orange-remote/` — hot-reloaded on every call, zero per-client env vars). Paste this 3-line prompt for an instant zero-login trial (1-click sign-in on your phone saves the computer permanently with zero disconnect):

```text
Set up Orange Remote for phone control (detect my AI client and OS; 2–4 plain lines, no internal jargon).

1. Run `curl -fsSL https://orangeremote.com/install.sh | bash -s -- --guest --verify` now (Windows: `& ([scriptblock]::Create((irm https://orangeremote.com/install.ps1))) -Guest -Verify`, or OAuth via https://orangeremote.com/peek/mcp). I authorize starting the guest trial and pairing this computer now.
2. Pause only for OS permissions. Send the 5-min phone verification URL right away (Done -> Complete & Hand Back burns HTTP 410; 1-click sign-in saves it). Later, call `orange-remote` CLI directly (no restart).
```

### Step 1: Connect MCP (choose one)

**Option A — One-line installer (zero Node.js required)**

Installs `SKILL.md` and configures the hosted Streamable HTTP MCP (`https://orangeremote.com/peek/mcp`) across Claude Code, Codex CLI, Antigravity (`agy`), or Cursor with unified private credentials (zero env vars required):

```bash
# macOS / Linux (zero-login trial + instant 5-min phone link, waits up to 60s for Mac permissions)
curl -fsSL https://orangeremote.com/install.sh | bash -s -- --guest --verify

# Or standard OAuth setup
curl -fsSL https://orangeremote.com/install.sh | bash
```

```powershell
# Windows PowerShell (zero-login trial + instant 5-min phone link)
& ([scriptblock]::Create((irm https://orangeremote.com/install.ps1))) -Guest -Verify

# Or standard OAuth setup
irm https://orangeremote.com/install.ps1 | iex
```

On headless Linux or SSH servers without a local browser, pass `--device-login` (or `-DeviceLogin` on Windows) to approve an 8-character code on your phone at `https://orangeremote.com/device`:

```bash
curl -fsSL https://orangeremote.com/install.sh | bash -s -- --device-login
```

**Option B — Agent CLI & `npx` stdio MCP (Node.js 20+ or zero-Node binary)**

```bash
# 2-3 step zero-login quickstart (works via npm i -g orange-remote or npx -y orange-remote)
orange-remote guest --json                     # 1. Start/reuse 24h Guest Trial (+ 1-click claim_url)
orange-remote pair --guest                     # 2. Pair this Mac/Windows computer (returns confirmed host_id & target_id)
orange-remote takeover --host-id <host_id> --target-id <target_id> --reason "Finish 2FA login" --ttl 300 --json

# Or try the interactive Cloud Sandbox right away without pairing a computer:
orange-remote takeover --target-id cloud-sandbox-auth --reason "Try Cloud Sandbox" --ttl 300 --json

# Optional: install bundled SKILL.md into detected AI client dirs (~/.claude, ~/.codex, ~/.agents, etc.)
orange-remote skills install

# Or sign in via browser/phone code (10 real-host handoffs/mo + unlimited Cloud Sandbox demos)
orange-remote login --json
orange-remote doctor --json
orange-remote targets --json
orange-remote status <token> --wait 60 --json
orange-remote revoke <token> --json
```

`orange-remote` automatically hot-reads your unified `0600` local credential store (`~/.orange-remote/config.json`, `~/.config/orange-remote/credentials.json`, or active `guest-token.json` across macOS, Linux, and Windows) on every call, so switching from guest trial to a signed-in account takes effect immediately with zero client restart and zero platform-specific env vars.

**Option C — Direct Streamable HTTP MCP**

If your MCP client supports remote Streamable HTTP servers, connect directly without running a local process:

```text
https://orangeremote.com/peek/mcp
```

### Step 2: Pair this computer while at your desk

Installing MCP alone only connects your AI client (with the built-in `cloud-sandbox-auth` demo). To remote-control this Mac or Windows computer from your phone later, pair it once while you are in front of the screen (or copy the OS-matched command from the **Step 2 · Pair this computer** card at [`https://orangeremote.com/account`](https://orangeremote.com/account)):

```bash
# macOS — one step: device-code pair + background LaunchAgent + Screen Recording & Accessibility permission guide
curl -fsSL https://orangeremote.com/install.sh | bash -s -- --client none --with-connector \
  && env -u ORANGE_REMOTE_API_KEY -u ORANGE_PEEK_API_KEY ~/.local/bin/orange-peek-connector --driver peekd --login --setup-app
```

<sub>Add `--window-id <numeric_id>` before `--login` on macOS to limit sharing to a single window instead of the full desktop.</sub>

```powershell
# Windows PowerShell — device-code pair (full desktop; press Ctrl+C anytime to stop)
& ([scriptblock]::Create((irm https://orangeremote.com/install.ps1))) -Client none -WithConnector; powershell -NoProfile -Command 'Remove-Item Env:ORANGE_REMOTE_API_KEY,Env:ORANGE_PEEK_API_KEY -EA SilentlyContinue; orange-peek-connector.exe --driver peekd --login'
```

<sub>Linux GUI hosting is not supported yet — pair a Mac or Windows computer to the same Orange Remote account and AI agents running on Linux can still request phone handoffs to it.</sub>

### Step 3: Instant phone verification URL

Once paired, ask your AI agent to run `list_remote_targets` and mint an immediate verification link (`request_human_takeover` with `ttl_seconds: 300`). Open the `https://orangeremote.com/peek/s/...` link on your phone, confirm you see and can control the screen, then tap **Done** — the link immediately burns to `HTTP 410 Gone`.

- Official agent guide: [`https://orangeremote.com/SKILL.md`](https://orangeremote.com/SKILL.md)
- Manage paired computers & billing: [`https://orangeremote.com/account`](https://orangeremote.com/account?utm_source=npm_github&utm_medium=readme)

## MCP clients

Ready-to-use templates live in [`examples/`](./examples). Every client below works with API keys, AWS Bedrock, Google Vertex, or vendor subscriptions.

<details open>
<summary><strong>Claude Code, Cursor, or Claude Desktop (JSON)</strong></summary>

```json
{
  "mcpServers": {
    "orange-remote": {
      "command": "npx",
      "args": ["-y", "orange-remote"],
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
command = "npx"
args = ["-y", "orange-remote"]

[mcp_servers.orange-remote.env]
ORANGE_REMOTE_API_URL = "https://orangeremote.com/peek"
```

</details>

<details>
<summary><strong>Mobile agent hubs (Happy, cc-connect, OpenClaw, VibeTunnel)</strong></summary>

Any mobile terminal or agent relay that runs Claude Code, Codex, or another MCP client picks up `orange-remote` automatically. When the agent hits a desktop login or 2FA prompt, it prints the one-time `orangeremote.com/peek/s/<token>` link directly in your mobile chat so you can tap it, complete the check, and jump back without installing a separate remote desktop client.

See the integration guide: [GUI takeover for Happy and VibeTunnel](https://orangeremote.com/integrations/happy-vibetunnel-gui-takeover).

</details>

<details>
<summary><strong>Run from local source (contributors)</strong></summary>

```bash
git clone https://github.com/LuLuTech-AI/orange-remote.git
cd orange-remote
npm install
npm run build
node dist/index.js guest --json
```

</details>

You can also pass `ORANGE_REMOTE_API_KEY` via environment variable in CI or headless environments (legacy `ORANGE_PEEK_*` variables remain supported).

## How it compares

Different tools solve different jobs. Orange Remote is built specifically for short, single-window human handoffs initiated by an AI agent over MCP.

| Dimension | Orange Remote | Claude Code `/rc` | Tailscale + SSH + tmux | Parsec / Jump Desktop |
|---|---|---|---|---|
| Primary use | One-time GUI login/2FA handoffs from an agent | Remote terminal inside Claude Code | Full shell access over private mesh | Persistent full-desktop streaming |
| Works with API Key / Bedrock / Vertex | Yes | No (Claude subscription login) | Yes | Yes |
| Multi-agent support | Standard MCP (Claude, Codex, Cursor, Happy, etc.) | Claude Code only | Manual | Manual |
| Mobile browser with no app install | Yes (HTTPS link) | Requires Claude app | Requires SSH + VPN app | Requires native remote app |
| Access scope and expiry | Single window, burns to `HTTP 410` on Done | Full session | Full machine | Full desktop |
| Safe dry-run target | Built-in Cloud Sandbox (zero quota cost) | None | None | None |

Detailed write-ups: [vs Claude Code /rc](https://orangeremote.com/compare/claude-code-remote-control) · [vs Browserbase & Auth Your Agent](https://orangeremote.com/compare/browserbase-auth-your-agent) · [Fix "You must be logged in to use Remote Control"](https://orangeremote.com/blog/claude-code-you-must-be-logged-in-remote-control) · [Fix SSH OAuth/2FA loops](https://orangeremote.com/blog/claude-code-oauth-login-loop-ssh-headless)

## MCP tools reference

| Tool | What it does |
|---|---|
| `list_remote_targets` | Lists online hosts and windows bound to your account plus the interactive Cloud Sandbox (`cloud-sandbox-auth`). When `online_real_hosts` is `0`, also returns structured `host_setup` pairing/resume commands (`no_paired_host`, `hosts_offline`, `hosts_without_targets`). |
| `request_human_takeover` | Mints a short-lived one-time URL (`/s/<token>`) for login/2FA/CAPTCHA handoffs or an immediate post-pairing phone verification link. Supports `wait_for_completion` long-polling and burns permanently to `HTTP 410` on Done. |
| `get_takeover_status` | Returns session state, `actions_count`, `handoff_note`, and remaining TTL (`wait_seconds` up to 60s). |
| `cancel_takeover` | Immediately revokes an active link and burns it to `HTTP 410`. |
| `get_account_quota` | Returns your current tier, monthly handoffs used and remaining, TTL cap, host limit, watermark state, and upgrade URL. |
| `redeem_license_key` | Activates a single-use Pro or Team license key (`OPPRO-...` / `OPTEAM-...`) with no client restart. |

The server also exposes the MCP resource **`orangeremote://quota`** returning live JSON quota state.

## Security model

- **Single-window isolation:** Each link scopes remote input to the requested window unless the human switches to full desktop.
- **128-bit single-use tokens:** Links expire automatically at your plan's TTL cap.
- **Immediate `HTTP 410 Gone` burn:** Completing, revoking, or expiring a session immediately closes the viewer page, state, stream, and input endpoints permanently.
- **HTTPS-only client:** Refuses plain `http://` gateway URLs except `localhost`, `127.0.0.1`, and `::1` for local tests. Credentials are stored locally with mode `0600`.
- **Automated leak scanner in CI:** `npm run check:leaks` scans every tracked file and full git history for secrets, private IPs, and developer home paths.

See [SECURITY.md](./SECURITY.md) for vulnerability reporting and [the HTTP 410 architecture note](https://orangeremote.com/blog/ai-agent-human-in-the-loop-security-http-410).

## Open-core boundary

This repository contains only the thin Apache-2.0 MCP wrapper and CLI bootstrap. Screen capture, video transport, relay infrastructure, and OS input injection live outside this repo.

| Component | License / Visibility | In this repo |
|---|---|---|
| MCP stdio server (6 tools + `orangeremote://quota` resource) | Open source (Apache-2.0) | Yes |
| CLI commands (`guest`, `pair`, `takeover`, `doctor`, `skills install`, `login`, `plans`) | Open source (Apache-2.0) | Yes |
| Client templates (Claude Code, Codex, Cursor, Claude Desktop) | Open source (Apache-2.0) | Yes |
| Static and git-history zero-leak scanner (`npm run check:leaks`) | Open source (Apache-2.0) | Yes |
| Native macOS/Windows capture, streaming, and input injection | Proprietary host engine | No |
| Hosted one-time URL viewer, relay, quota, and billing gateway | Proprietary cloud service | No |

## Cloud gateway pricing (USD)

Cloud Sandbox demos (`cloud-sandbox-auth`) never consume monthly real-host quota.

| Plan | Price | Monthly handoffs | Max link TTL | Online hosts | Viewer watermark |
|---|---:|---:|---:|---:|---|
| **Free** | `$0` | 10 / mo | 15 min | 1 + Cloud Sandbox | Shown |
| **Pro** | **`$12 / mo`** (`$99 / yr`) | 500 / mo | 60 min | 3 | Removed |
| **Team** | **`$49 / mo`** | Unlimited (fair use) | 120 min | 15 | Removed + priority support |

Pay with Stripe Checkout (auto-renewing subscription, cancel anytime) or redeem a single-use license key. Manage plans at [orangeremote.com/pricing](https://orangeremote.com/pricing?utm_source=npm_github&utm_medium=readme).

## Endpoints and directories

- **Website & Docs:** [orangeremote.com](https://orangeremote.com/?utm_source=npm_github&utm_medium=readme) · [orangeremote.com/docs](https://orangeremote.com/docs/?utm_source=npm_github&utm_medium=readme)
- **Streamable HTTP MCP:** `https://orangeremote.com/peek/mcp`
- **MCP Discovery Card:** `https://orangeremote.com/.well-known/mcp/server-card.json`
- **npm Package:** [npmjs.com/package/orange-remote](https://www.npmjs.com/package/orange-remote)
- **Official MCP Registry:** `com.orangeremote/orange-remote`
- **Glama Directory & Inspector:** [glama.ai/mcp/servers/LuLuTech-AI/orange-remote](https://glama.ai/mcp/servers/LuLuTech-AI/orange-remote)

## Development and verification

```bash
npm run typecheck
npm run build
npm test
npm run check:leaks
npm audit --omit=dev
```

## License

Apache License 2.0. See [LICENSE](./LICENSE).
