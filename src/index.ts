#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  clientUserAgent,
  DEFAULT_API_URL,
  normalizedHostOs,
  OrangePeekClient,
  saveLocalConfig,
  validateApiUrl,
} from "./client.js";
import { OrangePeekError } from "./protocol.js";
import { createOrangePeekMcpServer, SERVER_INSTRUCTIONS, SERVER_NAME, SERVER_VERSION } from "./server.js";

const SKILL_NAME = "orange-remote-mcp";
const EMBEDDED_CLI_SKILL = `---
name: ${SKILL_NAME}
description: Control a paired Mac or Windows computer from your phone with one-time HTTPS links via the Orange Remote CLI (local AI agents, zero restart) or Hosted MCP (cloud/mobile AI agents).
---

# Orange Remote CLI & MCP Guide (v${SERVER_VERSION})

## Agent Quickstart (CLI-First for local agents with shell access)

Every command reads the unified platform-agnostic \`0600\` local credentials (\`~/.config/orange-remote/\` or \`~/.orange-remote/config.json\`) on every call with zero AI client restart, outputs clean JSON to stdout, and writes human hints to stderr:

- \`orange-remote doctor --json\` — check gateway health, credentials, quota, and online computers
- \`orange-remote targets --json\` (alias \`hosts\`) — list online computers and setup state
- \`orange-remote takeover --reason "..." --host-id <h> --target-id <t> --ttl 300 --json\` — mint one-time phone link (supports \`--dry-run\` and \`--wait\`)
- \`orange-remote status <token> --wait 60 --json\` — check or long-poll a handoff session
- \`orange-remote revoke <token> --json\` (alias \`cancel\`) — immediately burn link to HTTP 410
- \`orange-remote quota --json\` — inspect plan tier, usage, and limits
- \`orange-remote guest --json\` — start/reuse 24h anonymous Guest Trial (3 free handoffs, zero login wall)
- \`orange-remote login --json\` — sign in via browser/phone approval (saves 0600 credentials)
- \`orange-remote skills read\` — print this offline bundled guide

## Behavioral Rules

${SERVER_INSTRUCTIONS}
`;

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

interface CommandArgSpec {
  booleanFlags: Set<string>;
  valueFlags: Set<string>;
  maxPositionals: number;
  allowHyphenPositional?: boolean;
}

class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

const COMMON_BOOL = ["json", "help"];
const COMMON_VAL = ["api-url"];

function spec(
  bools: string[],
  vals: string[],
  maxPositionals = 0,
  allowHyphenPositional = false,
): CommandArgSpec {
  return {
    booleanFlags: new Set([...COMMON_BOOL, ...bools]),
    valueFlags: new Set([...COMMON_VAL, ...vals]),
    maxPositionals,
    allowHyphenPositional,
  };
}

const COMMAND_SPECS: Record<string, CommandArgSpec> = {
  setup: spec([], ["email", "name"], 0),
  doctor: spec([], [], 0),
  targets: spec([], [], 0),
  hosts: spec([], [], 0),
  takeover: spec(["dry-run", "wait"], ["reason", "host-id", "target-id", "window-title", "ttl", "wait-timeout"], 0),
  status: spec([], ["wait"], 1, true),
  revoke: spec([], [], 1, true),
  cancel: spec([], [], 1, true),
  quota: spec([], [], 0),
  redeem: spec([], ["code"], 1),
  guest: spec([], [], 0),
  login: spec(["no-open"], [], 0),
  skills: spec([], [], 2),
  plans: spec([], [], 0),
  serve: spec([], [], 0),
  help: spec([], [], 0),
};

const SESSION_TOKEN_SHAPE = /^[-A-Za-z0-9_]{4,128}$/;

function parseCommandArgs(cmd: string, argv: string[]): ParsedArgs {
  const rule = COMMAND_SPECS[cmd];
  if (!rule) {
    return { positionals: argv, flags: {} };
  }
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  let afterDoubleDash = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (afterDoubleDash) {
      positionals.push(a);
      continue;
    }
    if (a === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (a === "-h") {
      flags.help = true;
      continue;
    }
    if (a === "-v" || a === "--version") {
      flags.version = true;
      continue;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const key = eq !== -1 ? a.slice(2, eq) : a.slice(2);
      if (rule.booleanFlags.has(key)) {
        if (eq !== -1) {
          throw new UsageError(`Option --${key} does not take a value.`);
        }
        flags[key] = true;
        continue;
      }
      if (rule.valueFlags.has(key)) {
        if (eq !== -1) {
          const val = a.slice(eq + 1);
          if (!val) throw new UsageError(`Option --${key} requires a non-empty value.`);
          flags[key] = val;
        } else {
          const next = argv[i + 1];
          if (next === undefined || next === "--") {
            throw new UsageError(`Option --${key} requires a value.`);
          }
          if (next.startsWith("--") && (rule.booleanFlags.has(next.slice(2)) || rule.valueFlags.has(next.slice(2)))) {
            throw new UsageError(`Option --${key} requires a value (got option ${next}).`);
          }
          flags[key] = next;
          i += 1;
        }
        continue;
      }
      if (
        rule.allowHyphenPositional &&
        eq === -1 &&
        positionals.length < rule.maxPositionals &&
        SESSION_TOKEN_SHAPE.test(a)
      ) {
        positionals.push(a);
        continue;
      }
      throw new UsageError(`Unknown option '--${key}' for '${cmd}'. Run 'orange-remote --help' for valid options.`);
    }
    if (a.startsWith("-") && a.length > 1) {
      if (
        rule.allowHyphenPositional &&
        positionals.length < rule.maxPositionals &&
        SESSION_TOKEN_SHAPE.test(a)
      ) {
        positionals.push(a);
        continue;
      }
      throw new UsageError(`Unknown option '${a}' for '${cmd}'. Run 'orange-remote --help' for valid options.`);
    }
    positionals.push(a);
  }
  if (!flags.help && !flags.version && positionals.length > rule.maxPositionals) {
    throw new UsageError(`Unexpected argument '${positionals[rule.maxPositionals]}' for '${cmd}'.`);
  }
  return { positionals, flags };
}

function printHelp(): void {
  console.log(`${SERVER_NAME} v${SERVER_VERSION} — CLI-First local control & stdio MCP server

Agent Quickstart (all commands accept --json; hints go to stderr, JSON to stdout):
  orange-remote doctor --json                         Check gateway, credentials & online hosts
  orange-remote targets --json                        List online computers & targets (alias: hosts)
  orange-remote takeover --reason "..." --dry-run     Preview request before minting link
  orange-remote takeover --reason "..." --host-id <h> --target-id <t> [--ttl 300] [--wait] --json
  orange-remote status <token> [--wait 60] --json     Check or long-poll a handoff session
  orange-remote revoke <token> --json                 Burn link immediately to HTTP 410 (alias: cancel)
  orange-remote quota --json                          Inspect plan tier, usage & limits
  orange-remote guest --json                          Start/reuse 24h anonymous Guest Trial (0600)
  orange-remote login [--no-open] --json              Sign in via browser/phone code (0600)
  orange-remote skills read                           Read offline bundled agent SKILL.md
  orange-remote setup --email you@co.com              Create a free account & save API key
  orange-remote plans --json                          Show Free / Pro / Team USD pricing
  orange-remote [serve]                               Start MCP server over stdio (default)
  orange-remote --version                             Print version

Credentials (platform-agnostic, hot-read on every call, zero client restart):
  ORANGE_REMOTE_API_URL   Gateway base URL (default: ${DEFAULT_API_URL}; legacy ORANGE_PEEK_API_URL supported)
  ORANGE_REMOTE_API_KEY   Optional override (otherwise auto-reads ~/.config/orange-remote/config.json, credentials.json, ~/.orange-remote/config.json, or guest-token.json)`);
}

function resolveClient(flags: Record<string, string | boolean>): OrangePeekClient {
  const apiUrl = typeof flags["api-url"] === "string" ? flags["api-url"] : undefined;
  return new OrangePeekClient(apiUrl ? { apiUrl } : {});
}

function sharedConfigDir(): string {
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  if (xdg) return path.join(xdg, "orange-remote");
  return path.join(os.homedir(), ".config", "orange-remote");
}

function writePrivateAtomic(file: string, content: string): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
  try {
    fs.writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      // Ignore on filesystems without POSIX modes.
    }
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // Ignore cleanup error.
    }
    throw err;
  }
}

async function cmdSetup(flags: Record<string, string | boolean>): Promise<void> {
  const email = typeof flags.email === "string" ? flags.email.trim() : "";
  const name = typeof flags.name === "string" ? flags.name.trim() : undefined;
  const apiUrl = validateApiUrl(
    typeof flags["api-url"] === "string"
      ? flags["api-url"]
      : process.env.ORANGE_REMOTE_API_URL || process.env.ORANGE_PEEK_API_URL || DEFAULT_API_URL,
  );
  if (!email) {
    console.error("Error: --email is required (e.g. orange-remote setup --email dev@example.com)");
    process.exit(2);
  }
  const client = new OrangePeekClient({ apiUrl, apiKey: "" });
  const res = await client.registerAccount(email, name);
  const cfgPath = saveLocalConfig({
    api_url: apiUrl,
    api_key: res.api_key,
    email: res.email,
    account_id: res.account_id,
  });
  const selfBin = path.resolve(fileURLToPath(import.meta.url));
  const snippetEnv: Record<string, string> = { ORANGE_REMOTE_API_URL: apiUrl };
  const customCfg = process.env.ORANGE_REMOTE_CONFIG_PATH || process.env.ORANGE_PEEK_CONFIG_PATH;
  if (customCfg && customCfg.trim()) {
    snippetEnv.ORANGE_REMOTE_CONFIG_PATH = customCfg.trim();
  }
  const mcpConfig = {
    mcpServers: {
      "orange-remote": {
        command: "node",
        args: [selfBin],
        env: snippetEnv,
      },
    },
  };
  const siteBase = apiUrl.endsWith("/peek") ? apiUrl.slice(0, -"/peek".length) : "https://orangeremote.com";
  const nonDefaultSite = siteBase !== "https://orangeremote.com";
  const nonDefaultApi = apiUrl !== DEFAULT_API_URL;
  const shServerFlag = nonDefaultSite ? ` --server '${siteBase}'` : "";
  const psServerFlag = nonDefaultSite ? ` -Server '${siteBase}'` : "";
  const apiFlag = nonDefaultApi ? ` --api-url '${apiUrl}'` : "";
  console.log(
    JSON.stringify(
      {
        ok: true,
        config_saved_to: cfgPath,
        account_id: res.account_id,
        email: res.email,
        api_key_prefix: `${res.api_key.slice(0, 14)}...`,
        quota: res.quota,
        mcp_endpoint: res.mcp_endpoint,
        mcp_config: mcpConfig,
        claude_code_config: mcpConfig,
        next_steps: {
          pair_computer_note:
            "Pair this computer while at your desk so any AI agent (via CLI or MCP) can send you a one-time phone takeover link later, then run a live phone verification check.",
          macos_command: `curl -fsSL ${siteBase}/install.sh | bash -s -- --client none --with-connector${shServerFlag} && env -u ORANGE_REMOTE_API_KEY -u ORANGE_PEEK_API_KEY ~/.local/bin/orange-peek-connector --driver peekd${apiFlag} --login --setup-app`,
          windows_command: `& ([scriptblock]::Create((irm ${siteBase}/install.ps1))) -Client none -WithConnector${psServerFlag}; powershell -NoProfile -Command 'Remove-Item Env:ORANGE_REMOTE_API_KEY,Env:ORANGE_PEEK_API_KEY -EA SilentlyContinue; orange-peek-connector.exe --driver peekd${apiFlag} --login'`,
          account_url: `${siteBase}/account`,
          skill_url: `${siteBase}/SKILL.md`,
        },
      },
      null,
      2,
    ),
  );
}

async function cmdDoctor(flags: Record<string, string | boolean>): Promise<void> {
  const client = resolveClient(flags);
  const health = await client.health();
  const out: Record<string, unknown> = {
    ok: true,
    api_url: client.apiUrl,
    gateway: health,
    has_api_key: Boolean(client.apiKey),
  };
  if (client.apiKey) {
    const account = await client.getAccount();
    const targetsRes = await client.listTargetsResponse();
    out.email = account.email;
    out.quota = account.quota;
    out.targets = targetsRes.targets;
    if (typeof targetsRes.online_real_hosts === "number") {
      out.online_real_hosts = targetsRes.online_real_hosts;
    }
    if (typeof targetsRes.paired_real_hosts === "number") {
      out.paired_real_hosts = targetsRes.paired_real_hosts;
    }
    if (targetsRes.host_setup) {
      out.host_setup = targetsRes.host_setup;
    }
  }
  console.log(JSON.stringify(out, null, 2));
}

async function cmdTargets(flags: Record<string, string | boolean>): Promise<void> {
  const client = resolveClient(flags);
  const res = await client.listTargetsResponse();
  console.log(JSON.stringify(res, null, 2));
}

async function cmdQuota(flags: Record<string, string | boolean>): Promise<void> {
  const client = resolveClient(flags);
  const account = await client.getAccount();
  console.log(JSON.stringify({ ok: true, ...account }, null, 2));
}

async function cmdTakeover(flags: Record<string, string | boolean>): Promise<void> {
  const reason = typeof flags.reason === "string" ? flags.reason.trim() : "";
  if (!reason || reason.length > 280) {
    console.error("Error: --reason is required (1..280 characters).");
    process.exit(2);
  }
  const client = resolveClient(flags);
  const input: {
    host_id?: string;
    target_id?: string;
    window_title?: string;
    reason: string;
    ttl_seconds?: number;
  } = { reason };
  if (typeof flags["host-id"] === "string" && flags["host-id"].trim()) {
    input.host_id = flags["host-id"].trim();
  }
  if (typeof flags["target-id"] === "string" && flags["target-id"].trim()) {
    input.target_id = flags["target-id"].trim();
  }
  if (typeof flags["window-title"] === "string" && flags["window-title"].trim()) {
    input.window_title = flags["window-title"].trim();
  }
  if (typeof flags.ttl === "string") {
    const ttl = Number(flags.ttl);
    if (!Number.isInteger(ttl) || ttl < 30 || ttl > 7200) {
      console.error("Error: --ttl must be an integer between 30 and 7200.");
      process.exit(2);
    }
    input.ttl_seconds = ttl;
  }
  const wait = Boolean(flags.wait);
  let waitTimeout = 60;
  if (typeof flags["wait-timeout"] === "string") {
    waitTimeout = Number(flags["wait-timeout"]);
    if (!Number.isInteger(waitTimeout) || waitTimeout < 1 || waitTimeout > 120) {
      console.error("Error: --wait-timeout must be an integer between 1 and 120.");
      process.exit(2);
    }
  }
  if (flags["dry-run"]) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          dry_run: true,
          method: "POST",
          endpoint: `${client.apiUrl}/api/v1/sessions`,
          body: input,
          wait,
          wait_timeout_seconds: waitTimeout,
        },
        null,
        2,
      ),
    );
    return;
  }

  const session = await client.createTakeoverSession(input);
  let finalSession = session;
  if (wait) {
    console.error(`Takeover link ready (token=${session.token}): ${session.takeover_url}`);
    console.error(`Waiting up to ${waitTimeout}s for human completion...`);
    const deadline = Date.now() + waitTimeout * 1000;
    while (Date.now() < deadline) {
      const left = Math.max(1, Math.min(30, Math.ceil((deadline - Date.now()) / 1000)));
      try {
        const polled = await client.getTakeoverStatus(session.token, left);
        finalSession = { ...session, ...polled };
        if (!["waiting_human", "active"].includes(polled.status)) {
          break;
        }
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`Polling failed after creating session (token=${session.token}, url=${session.takeover_url}): ${detail}`);
      }
    }
  }
  console.log(JSON.stringify(finalSession, null, 2));
}

async function cmdStatus(positionals: string[], flags: Record<string, string | boolean>): Promise<void> {
  const token = (positionals[0] || "").trim();
  if (token.length < 4) {
    console.error("Error: session token is required (e.g. orange-remote status <token> --wait 30 --json).");
    process.exit(2);
  }
  const waitRaw = typeof flags.wait === "string" ? Number(flags.wait) : 0;
  if (!Number.isInteger(waitRaw) || waitRaw < 0 || waitRaw > 60) {
    console.error("Error: --wait must be an integer between 0 and 60.");
    process.exit(2);
  }
  const client = resolveClient(flags);
  const session = await client.getTakeoverStatus(token, waitRaw);
  console.log(JSON.stringify({ ok: true, session }, null, 2));
}

async function cmdRevoke(positionals: string[], flags: Record<string, string | boolean>): Promise<void> {
  const token = (positionals[0] || "").trim();
  if (token.length < 4) {
    console.error("Error: session token is required (e.g. orange-remote revoke <token> --json).");
    process.exit(2);
  }
  const client = resolveClient(flags);
  const session = await client.cancelTakeover(token);
  console.log(JSON.stringify({ ok: true, session }, null, 2));
}

async function cmdRedeem(positionals: string[], flags: Record<string, string | boolean>): Promise<void> {
  const code = (positionals[0] || (typeof flags.code === "string" ? flags.code : "")).trim();
  if (code.length < 8) {
    console.error("Error: license key is required (e.g. orange-remote redeem OPPRO-... --json).");
    process.exit(2);
  }
  const client = resolveClient(flags);
  const res = await client.redeemLicenseKey(code);
  console.log(JSON.stringify(res, null, 2));
}

async function cmdGuest(flags: Record<string, string | boolean>): Promise<void> {
  const apiUrl = validateApiUrl(
    typeof flags["api-url"] === "string"
      ? flags["api-url"]
      : process.env.ORANGE_REMOTE_API_URL || process.env.ORANGE_PEEK_API_URL || DEFAULT_API_URL,
  );
  const dir = sharedConfigDir();
  const guestJson = path.join(dir, "guest-token.json");
  const guestTok = path.join(dir, "guest-token");
  const fpFile = path.join(dir, "machine-id");

  if (fs.existsSync(guestJson)) {
    let saved: Record<string, unknown> | null = null;
    try {
      saved = JSON.parse(fs.readFileSync(guestJson, "utf8")) as Record<string, unknown>;
    } catch {
      fs.rmSync(guestJson, { force: true });
    }
    if (saved) {
      const savedUrl = typeof saved.api_url === "string" ? saved.api_url.trim().replace(/\/+$/, "") : "";
      const savedKey = typeof saved.api_key === "string" ? saved.api_key.trim() : "";
      if (savedUrl === apiUrl && savedKey.startsWith("opk_guest_") && savedKey.length >= 20) {
        const chk = await fetch(`${apiUrl}/api/v1/account`, {
          headers: {
            Authorization: `Bearer ${savedKey}`,
            "User-Agent": clientUserAgent(),
          },
        });
        if (chk.ok) {
          const acct = (await chk.json().catch(() => null)) as Record<string, unknown> | null;
          if (!acct || typeof acct !== "object") {
            throw new Error("Gateway returned invalid JSON while validating cached guest trial.");
          }
          writePrivateAtomic(guestTok, `${savedKey}\n`);
          const quota = (acct.quota && typeof acct.quota === "object" ? acct.quota : {}) as Record<string, unknown>;
          const isGuest = quota.guest === true || quota.plan === "guest_trial";
          if (isGuest) {
            const claimUrl =
              typeof quota.claim_url === "string" && quota.claim_url
                ? quota.claim_url
                : typeof saved.claim_url === "string"
                  ? saved.claim_url
                  : "";
            console.log(
              JSON.stringify(
                {
                  ok: true,
                  mode: "guest",
                  reused: true,
                  api_url: apiUrl,
                  saved_to: guestJson,
                  claim_url: claimUrl,
                  quota,
                },
                null,
                2,
              ),
            );
          } else {
            console.log(
              JSON.stringify(
                {
                  ok: true,
                  mode: "account",
                  claimed: true,
                  reused: true,
                  api_url: apiUrl,
                  saved_to: guestJson,
                  email: acct.email ?? "",
                  quota,
                },
                null,
                2,
              ),
            );
          }
          return;
        }
        if ([401, 403, 404, 410].includes(chk.status)) {
          fs.rmSync(guestJson, { force: true });
        } else {
          throw new Error(`Gateway returned HTTP ${chk.status} while validating cached guest trial (credentials preserved).`);
        }
      }
    }
  }

  let fp = "";
  if (fs.existsSync(fpFile)) {
    fp = fs.readFileSync(fpFile, "utf8").trim();
  }
  if (fp.length < 16) {
    fp = crypto.randomBytes(24).toString("hex");
    writePrivateAtomic(fpFile, `${fp}\n`);
  }

  const hostOs = normalizedHostOs();
  const res = await fetch(`${apiUrl}/api/v1/guest/bootstrap`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": clientUserAgent(),
    },
    body: JSON.stringify({
      machine_fingerprint: fp,
      client_name: "orange-remote-npm-cli",
      installer: "npm_cli",
      ...(hostOs ? { host_os: hostOs } : {}),
    }),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(String(body.error ?? `Guest trial bootstrap failed (HTTP ${res.status})`));
  }
  const apiKey = typeof body.api_key === "string" ? body.api_key.trim() : "";
  if (!apiKey) {
    throw new Error("Gateway returned no guest api_key");
  }
  const claimUrl = typeof body.claim_url === "string" ? body.claim_url : "";
  const confirmCode = typeof body.confirm_code === "string" ? body.confirm_code : "";
  writePrivateAtomic(
    guestJson,
    `${JSON.stringify({ api_url: apiUrl, api_key: apiKey, claim_url: claimUrl, confirm_code: confirmCode }, null, 2)}\n`,
  );
  writePrivateAtomic(guestTok, `${apiKey}\n`);
  console.log(
    JSON.stringify(
      {
        ok: true,
        mode: "guest",
        reused: false,
        api_url: apiUrl,
        saved_to: guestJson,
        claim_url: claimUrl,
      },
      null,
      2,
    ),
  );
}

async function cmdLogin(flags: Record<string, string | boolean>): Promise<void> {
  const apiUrl = validateApiUrl(
    typeof flags["api-url"] === "string"
      ? flags["api-url"]
      : process.env.ORANGE_REMOTE_API_URL || process.env.ORANGE_PEEK_API_URL || DEFAULT_API_URL,
  );
  const startRes = await fetch(`${apiUrl}/api/v1/auth/cli/start`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": clientUserAgent(),
    },
    body: JSON.stringify({ client_name: "orange-remote-npm-cli" }),
  });
  const start = (await startRes.json().catch(() => ({}))) as Record<string, unknown>;
  if (!startRes.ok || !start.device_code || !start.user_code || !start.verification_url) {
    throw new Error(String(start.error ?? `CLI login start failed (HTTP ${startRes.status})`));
  }
  const verifyUrl = String(start.verification_url);
  const userCode = String(start.user_code);
  const deviceCode = String(start.device_code);
  const intervalMs = Math.max(1000, Math.min(30_000, Number(start.interval || 2) * 1000));
  const deadline = Date.now() + Math.min(3600, Math.max(30, Number(start.expires_in || 600))) * 1000;
  console.error(`Open ${verifyUrl}\nUser code: ${userCode}`);

  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, intervalMs));
    const pollRes = await fetch(`${apiUrl}/api/v1/auth/cli/poll`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": clientUserAgent(),
      },
      body: JSON.stringify({ device_code: deviceCode }),
    });
    const poll = (await pollRes.json().catch(() => ({}))) as Record<string, unknown>;
    const st = String(poll.status || "");
    if (st === "approved" && typeof poll.api_key === "string" && poll.api_key.trim()) {
      const cfgPath = saveLocalConfig({
        api_url: apiUrl,
        api_key: poll.api_key.trim(),
        email: typeof poll.email === "string" ? poll.email : "",
        account_id: typeof poll.account_id === "string" ? poll.account_id : "",
      });
      console.log(
        JSON.stringify(
          {
            ok: true,
            saved_to: cfgPath,
            api_url: apiUrl,
            account_id: poll.account_id ?? "",
            email: poll.email ?? "",
          },
          null,
          2,
        ),
      );
      return;
    }
    if (st === "pending") continue;
    if (st === "expired") throw new Error("Device authorization expired");
    if (st === "consumed") throw new Error("Device authorization was already consumed");
    throw new Error(String(poll.error ?? `Unexpected login status (HTTP ${pollRes.status})`));
  }
  throw new Error("Device authorization expired");
}

function cmdSkills(positionals: string[], flags: Record<string, string | boolean>): void {
  const sub = (positionals[0] || "list").trim();
  const asJson = Boolean(flags.json);
  if (sub === "list") {
    if (asJson) {
      console.log(
        JSON.stringify(
          {
            ok: true,
            skills: [{ name: SKILL_NAME, description: "Orange Remote CLI-First & Hosted MCP agent guide (bundled offline)" }],
          },
          null,
          2,
        ),
      );
    } else {
      console.log(`${SKILL_NAME}\tOrange Remote CLI-First & Hosted MCP agent guide (bundled offline)`);
    }
    return;
  }
  if (sub === "read") {
    const target = (positionals[1] || SKILL_NAME).trim();
    if (target !== SKILL_NAME && target !== "orange-remote") {
      console.error(`Error: unknown bundled skill '${target}'. Run 'orange-remote skills list'.`);
      process.exit(2);
    }
    if (asJson) {
      console.log(JSON.stringify({ ok: true, name: SKILL_NAME, content: EMBEDDED_CLI_SKILL }, null, 2));
    } else {
      process.stdout.write(EMBEDDED_CLI_SKILL);
    }
    return;
  }
  console.error(`Error: unknown skills subcommand '${sub}' (expected: list | read).`);
  process.exit(2);
}

async function cmdPlans(flags: Record<string, string | boolean>): Promise<void> {
  const client = resolveClient(flags);
  const plans = await client.getPlans();
  console.log(JSON.stringify(plans, null, 2));
}

async function cmdServe(flags: Record<string, string | boolean>): Promise<void> {
  const client = resolveClient(flags);
  const server = createOrangePeekMcpServer(client);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0] ?? "serve";
  if (cmd === "--version" || cmd === "-v") {
    console.log(SERVER_VERSION);
    return;
  }
  if (cmd === "--help" || cmd === "-h" || cmd === "help") {
    printHelp();
    return;
  }
  if (!COMMAND_SPECS[cmd]) {
    console.error(`Unknown command: ${cmd}`);
    printHelp();
    process.exit(2);
  }
  const { positionals, flags } = parseCommandArgs(cmd, args.slice(1));

  if (flags.version) {
    console.log(SERVER_VERSION);
    return;
  }
  if (flags.help) {
    printHelp();
    return;
  }
  if (cmd === "setup") {
    await cmdSetup(flags);
    return;
  }
  if (cmd === "doctor") {
    await cmdDoctor(flags);
    return;
  }
  if (cmd === "targets" || cmd === "hosts") {
    await cmdTargets(flags);
    return;
  }
  if (cmd === "takeover") {
    await cmdTakeover(flags);
    return;
  }
  if (cmd === "status") {
    await cmdStatus(positionals, flags);
    return;
  }
  if (cmd === "revoke" || cmd === "cancel") {
    await cmdRevoke(positionals, flags);
    return;
  }
  if (cmd === "quota") {
    await cmdQuota(flags);
    return;
  }
  if (cmd === "redeem") {
    await cmdRedeem(positionals, flags);
    return;
  }
  if (cmd === "guest") {
    await cmdGuest(flags);
    return;
  }
  if (cmd === "login") {
    await cmdLogin(flags);
    return;
  }
  if (cmd === "skills") {
    cmdSkills(positionals, flags);
    return;
  }
  if (cmd === "plans") {
    await cmdPlans(flags);
    return;
  }
  if (cmd === "serve") {
    await cmdServe(flags);
    return;
  }
}

main().catch((err) => {
  if (err instanceof UsageError) {
    console.error(`Error: ${err.message}`);
    process.exit(2);
  }
  if (err instanceof OrangePeekError && err.payload) {
    const d = err.payload;
    if (
      err.status === 402 ||
      err.code === "QUOTA_EXCEEDED" ||
      d.quota !== undefined ||
      d.upgrade_url !== undefined ||
      d.claim_url !== undefined
    ) {
      const structured: Record<string, unknown> = {
        ok: false,
        status: err.status,
        code: err.code,
        error: err.message,
      };
      if (d.quota !== undefined) structured.quota = d.quota;
      if (d.upgrade_url !== undefined) structured.upgrade_url = d.upgrade_url;
      if (d.claim_url !== undefined) structured.claim_url = d.claim_url;
      console.log(JSON.stringify(structured, null, 2));
    }
  }
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
