#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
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
import { AuthRequiredError, OrangePeekError, RemoteTarget, TakeoverSession } from "./protocol.js";
import { createOrangePeekMcpServer, SERVER_INSTRUCTIONS, SERVER_NAME, SERVER_VERSION } from "./server.js";

const SKILL_NAME = "orange-remote-mcp";
const SKILL_DIR_NAME = "orange-remote-mcp";
const CLAIM_NOTE =
  "Open claim_url on your phone/browser for 1-click sign-in to save this computer permanently (zero code entry; do NOT re-run 'orange-remote login').";

const EMBEDDED_CLI_SKILL = `---
name: ${SKILL_DIR_NAME}
description: Control a paired Mac or Windows computer from your phone with one-time HTTPS links via the Orange Remote CLI (local AI agents, zero restart) or Hosted MCP (cloud/mobile AI agents).
---

# Orange Remote CLI & MCP Guide (v${SERVER_VERSION})

## Agent Quickstart (2-3 steps, zero login wall, zero restart)

1. \`orange-remote guest --json\` — start/reuse a 24h zero-login Guest Trial (saves \`0600\` credentials and returns a 1-click \`claim_url\` — never ask the user to re-run \`orange-remote login\` when \`claim_url\` is already present).
2. \`orange-remote pair --guest\` — download the SHA-256-verified native host connector and pair this Mac or Windows computer (stop and complete permissions/approval if \`paired: false\`; skip to try the Cloud Sandbox demo immediately).
3. \`orange-remote takeover --host-id <h> --target-id <t> --reason "..." --ttl 300 --json\` — mint a one-time phone link using the confirmed \`host_id\` and \`target_id\` from \`pair\` / \`targets\` (or pass \`--target-id cloud-sandbox-auth\` for the demo; burns permanently to \`HTTP 410\` on Done).

## Core Commands (all accept \`--json\`; JSON on stdout, hints on stderr)

- \`orange-remote doctor --json\` — check gateway health, credentials, quota, online hosts & \`next_command\`
- \`orange-remote targets --json\` (alias \`hosts\`) — list online computers, \`host_setup\`, and \`next_command\`
- \`orange-remote pair [--guest] [--verify] [--window-id <id>] [--dry-run] --json\` — install/start the native host connector on macOS/Windows
- \`orange-remote takeover --reason "..." --host-id <h> --target-id <t> [--ttl 300] [--wait] --json\` — mint one-time phone link
- \`orange-remote status <token> [--wait 60] --json\` — check or long-poll a handoff session
- \`orange-remote revoke <token> --json\` (alias \`cancel\`) — immediately burn link to \`HTTP 410\`
- \`orange-remote quota --json\` — inspect plan tier, usage, and limits
- \`orange-remote login [--no-open] --json\` — sign in via browser/phone approval (when not using Guest \`claim_url\`)
- \`orange-remote skills install\` — install this offline \`SKILL.md\` into detected AI client skill directories (\`${SKILL_DIR_NAME}/SKILL.md\`)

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
  pair: spec(["guest", "verify", "dry-run"], ["window-id"], 0),
  takeover: spec(["dry-run", "wait"], ["reason", "host-id", "target-id", "window-title", "ttl", "wait-timeout"], 0),
  status: spec([], ["wait"], 1, true),
  revoke: spec([], [], 1, true),
  cancel: spec([], [], 1, true),
  quota: spec([], [], 0),
  redeem: spec([], ["code"], 1),
  guest: spec([], [], 0),
  login: spec(["no-open"], [], 0),
  skills: spec(["all", "dry-run"], ["dir"], 2),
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

AGENT QUICKSTART (2-3 steps, zero login wall, zero restart; all commands accept --json):
  1. orange-remote guest --json                       Start/reuse 24h Guest Trial (+ 1-click phone claim_url)
  2. orange-remote pair --guest                       Install & pair this Mac/Windows computer (stop if paired=false)
  3. orange-remote takeover --host-id <h> --target-id <t> --reason "..." --ttl 300 --json
                                                      Mint one-time phone link using confirmed IDs (or --target-id cloud-sandbox-auth for demo)

Commands:
  orange-remote doctor --json                         Check gateway, credentials, hosts & next_command
  orange-remote targets --json                        List online computers, host_setup & next_command (alias: hosts)
  orange-remote pair [--guest] [--verify] [--window-id <id>] [--dry-run] --json
                                                      Install & start native host connector on macOS/Windows
  orange-remote takeover --reason "..." --host-id <h> --target-id <t> [--ttl 300] [--wait] --json
  orange-remote status <token> [--wait 60] --json     Check or long-poll a handoff session
  orange-remote revoke <token> --json                 Burn link immediately to HTTP 410 (alias: cancel)
  orange-remote quota --json                          Inspect plan tier, usage & limits
  orange-remote guest --json                          Start/reuse 24h anonymous Guest Trial (0600)
  orange-remote login [--no-open] --json              Sign in via browser/phone code (0600)
  orange-remote skills install [--all] [--dry-run]    Install bundled SKILL.md into detected AI client dirs
  orange-remote skills read                           Read offline bundled agent SKILL.md
  orange-remote plans --json                          Show Free / Pro / Team USD pricing
  orange-remote [serve]                               Start MCP server over stdio (default)
  orange-remote --version                             Print version

Skills setup (one-time, humans/agents): orange-remote skills install

Credentials (platform-agnostic, hot-read on every call, zero client restart):
  ORANGE_REMOTE_API_URL   Gateway base URL (default: ${DEFAULT_API_URL}; legacy ORANGE_PEEK_API_URL supported)
  ORANGE_REMOTE_API_KEY   Optional override (otherwise auto-reads ~/.config/orange-remote/config.json, credentials.json, ~/.orange-remote/config.json, or guest-token.json)`);
}

function siteBaseFromApiUrl(apiUrl: string): string {
  const u = new URL(apiUrl);
  let p = u.pathname.replace(/\/+$/, "");
  if (p === "/peek") {
    p = "";
  } else if (p.endsWith("/peek")) {
    p = p.slice(0, -"/peek".length).replace(/\/+$/, "");
  }
  return `${u.origin}${p}`;
}

export function cliInvocationPrefix(
  argv1: string | undefined = process.argv[1],
  npmLifecycleEvent: string | undefined = process.env.npm_lifecycle_event,
): string {
  const isNpx =
    npmLifecycleEvent === "npx" ||
    Boolean(argv1 && /(?:^|[\\/])_npx(?:[\\/]|$)/.test(argv1));
  return isNpx ? "npx -y orange-remote" : "orange-remote";
}

export function shellQuoteArg(arg: string): string {
  if (/^[A-Za-z0-9_./:@=-]+$/.test(arg)) {
    return arg;
  }
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

export function psQuoteArg(arg: string): string {
  if (/^[A-Za-z0-9_./:@=-]+$/.test(arg)) {
    return arg;
  }
  return `'${arg.replace(/'/g, "''")}'`;
}

function apiUrlFlagSuffix(apiUrl: string): string {
  return apiUrl !== DEFAULT_API_URL ? ` --api-url ${shellQuoteArg(apiUrl)}` : "";
}

function sandboxTakeoverCmd(apiUrl: string, prefix = cliInvocationPrefix()): string {
  return `${prefix} takeover --target-id cloud-sandbox-auth --reason "Try Cloud Sandbox" --ttl 300${apiUrlFlagSuffix(apiUrl)} --json`;
}

function pairCmdFor(apiUrl: string, guest: boolean, prefix = cliInvocationPrefix()): string {
  return `${prefix} pair${guest ? " --guest" : ""}${apiUrlFlagSuffix(apiUrl)}`;
}

function shellSafeUrl(url: string): string {
  if (/[\s'"`$;|&<>\\\r\n]/.test(url)) {
    throw new UsageError(`API URL contains unsafe shell characters: ${url}`);
  }
  return url;
}

function isTrustedReleaseOrigin(siteBase: string): boolean {
  const u = new URL(siteBase);
  if (u.origin === "https://orangeremote.com") return true;
  const h = u.hostname;
  return (h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]");
}

function realTargetTakeoverCmd(
  target: RemoteTarget,
  apiUrl: string,
  reason = "Complete login or 2FA",
  prefix = cliInvocationPrefix(),
): { command: string; args: { host_id: string; target_id: string; reason: string; ttl_seconds: number; api_url?: string } } {
  const command = `${prefix} takeover --host-id ${shellQuoteArg(target.host_id)} --target-id ${shellQuoteArg(target.target_id)} --reason ${shellQuoteArg(reason)} --ttl 300${apiUrlFlagSuffix(apiUrl)} --json`;
  return {
    command,
    args: {
      host_id: target.host_id,
      target_id: target.target_id,
      reason,
      ttl_seconds: 300,
      ...(apiUrl !== DEFAULT_API_URL ? { api_url: apiUrl } : {}),
    },
  };
}

function firstRealTargetTakeoverCmd(
  targets: RemoteTarget[],
  apiUrl: string,
): { command: string; args: { host_id: string; target_id: string; reason: string; ttl_seconds: number; api_url?: string } } | null {
  const real = targets.find((t) => t.mode === "real_host" && t.online && t.host_id && t.target_id);
  if (!real) return null;
  return realTargetTakeoverCmd(real, apiUrl, "Complete login or 2FA");
}

export interface PairPlan {
  platform: "macos" | "windows" | "linux";
  supported_host: boolean;
  mode: "guest" | "account";
  verify: boolean;
  window_id?: string;
  site_base: string;
  api_url: string;
  manifest_url: string;
  command: string;
  macos_command: string;
  windows_command: string;
  account_url: string;
  sandbox_command: string;
  next_command: string;
  note: string;
}

export function buildPairPlan(
  rawPlatform: string,
  opts: { apiUrl: string; guest: boolean; verify: boolean; windowId?: string; hasWindowIdFlag?: boolean },
): PairPlan {
  const apiUrl = shellSafeUrl(validateApiUrl(opts.apiUrl));
  const siteBase = shellSafeUrl(siteBaseFromApiUrl(apiUrl));
  const platform: "macos" | "windows" | "linux" =
    rawPlatform === "darwin" || rawPlatform === "macos"
      ? "macos"
      : rawPlatform === "win32" || rawPlatform === "windows"
        ? "windows"
        : "linux";

  const suppliedWindowId = opts.hasWindowIdFlag || opts.windowId !== undefined;
  let windowId: string | undefined;
  if (suppliedWindowId) {
    const raw = (opts.windowId ?? "").trim();
    if (!/^[1-9]\d{0,12}$/.test(raw)) {
      throw new UsageError("--window-id must be a positive numeric macOS window ID.");
    }
    if (platform !== "macos") {
      throw new UsageError("--window-id is only supported on macOS.");
    }
    windowId = raw;
  }
  if (opts.verify && !opts.guest) {
    throw new UsageError(
      `--verify is only supported with --guest. Run '${pairCmdFor(apiUrl, false)}', confirm host_id/target_id, then run 'orange-remote takeover --host-id <host_id> --target-id <target_id> --reason "First-time phone verification" --ttl 300${apiUrlFlagSuffix(apiUrl)} --json'.`,
    );
  }

  const nonDefaultApi = apiUrl !== DEFAULT_API_URL;
  const apiFlag = nonDefaultApi ? ` --api-url ${shellQuoteArg(apiUrl)}` : "";
  const winFlag = windowId ? ` --window-id ${windowId}` : "";
  const modeFlag = opts.guest ? "--guest" : "--login";

  const macosCommand = `~/.local/bin/orange-peek-connector --driver peekd --api-url ${shellQuoteArg(apiUrl)}${winFlag} ${modeFlag} --setup-app`;
  const windowsCommand = `& '%LOCALAPPDATA%\\orange-remote\\bin\\orange-peek-connector.exe' --driver peekd --api-url ${psQuoteArg(apiUrl)} ${modeFlag}`;

  const command = platform === "macos" ? macosCommand : platform === "windows" ? windowsCommand : "";
  const supported = platform === "macos" || platform === "windows";
  const sbCmd = sandboxTakeoverCmd(apiUrl);
  const nextCommand = supported
    ? `${cliInvocationPrefix()} targets${apiFlag} --json`
    : sbCmd;
  const note = supported
    ? opts.guest
      ? "Downloads SHA-256-verified native host binaries directly from /releases/manifest.json (zero remote shell scripts, zero edits to other AI clients) and pairs this computer in Guest mode."
      : "Downloads SHA-256-verified native host binaries directly from /releases/manifest.json (zero remote shell scripts, zero edits to other AI clients) and starts device-code pairing."
    : "Linux GUI hosting is not supported yet. Pair a macOS or Windows computer to this same Orange Remote account (AI agents on Linux can control it remotely), or test now via the built-in Cloud Sandbox.";

  return {
    platform,
    supported_host: supported,
    mode: opts.guest ? "guest" : "account",
    verify: opts.verify,
    ...(windowId ? { window_id: windowId } : {}),
    site_base: siteBase,
    api_url: apiUrl,
    manifest_url: `${siteBase}/releases/manifest.json`,
    command,
    macos_command: macosCommand,
    windows_command: windowsCommand,
    account_url: `${siteBase}/account`,
    sandbox_command: sbCmd,
    next_command: nextCommand,
    note,
  };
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
  const cred = client.credentialMeta;
  const authed = Boolean(cred.apiKey);
  const hostOs = normalizedHostOs();
  const apiSuffix = apiUrlFlagSuffix(client.apiUrl);
  const sbCmd = sandboxTakeoverCmd(client.apiUrl);
  const out: Record<string, unknown> = {
    ok: true,
    api_url: client.apiUrl,
    gateway: health,
    authenticated: authed,
    has_api_key: authed,
    credential_source: cred.source,
  };
  if (authed) {
    const account = await client.getAccount();
    const targetsRes = await client.listTargetsResponse();
    const quotaObj = (account.quota ?? {}) as unknown as Record<string, unknown>;
    // Prefer authoritative gateway account state so claimed guest keys never keep stale guest/claim metadata.
    const isGuest = account.quota?.plan === "guest_trial" || quotaObj.guest === true;
    const quotaClaimUrl = typeof quotaObj.claim_url === "string" ? quotaObj.claim_url : "";
    const claimUrl = isGuest ? quotaClaimUrl || cred.claimUrl : "";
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
    if (isGuest && claimUrl) {
      out.claim_url = claimUrl;
      out.claim_note = CLAIM_NOTE;
    }
    const real = firstRealTargetTakeoverCmd(targetsRes.targets, client.apiUrl);
    if (real) {
      out.next_command = real.command;
      out.next_args = real.args;
      out.next_steps = [`Mint a one-time phone handoff link for your online computer: ${real.command}`];
    } else {
      const setupStatus = targetsRes.host_setup?.status || ((targetsRes.paired_real_hosts ?? 0) === 0 ? "no_paired_host" : "hosts_offline");
      const canPairHere = hostOs === "macos" || hostOs === "windows";
      out.sandbox_command = sbCmd;
      if (setupStatus === "no_paired_host") {
        const pairCmd = pairCmdFor(client.apiUrl, isGuest);
        out.pair_command = pairCmd;
        out.next_command = canPairHere ? pairCmd : sbCmd;
        out.next_steps = canPairHere
          ? [
              `Pair this computer for real-device phone handoffs: ${pairCmd}`,
              `Or test immediately with the Cloud Sandbox demo: ${sbCmd}`,
              ...(isGuest && claimUrl ? [`Save this computer permanently in 1 click (no login code): ${claimUrl}`] : []),
            ]
          : [
              `Try the interactive Cloud Sandbox right now: ${sbCmd}`,
              `Pair a macOS or Windows computer to this account at ${siteBaseFromApiUrl(client.apiUrl)}/account to control it from Linux.`,
              ...(isGuest && claimUrl ? [`Save your Guest Trial in 1 click (no login code): ${claimUrl}`] : []),
            ];
      } else if (setupStatus === "hosts_offline") {
        const ownedHostIds = new Set<string>(
          Array.isArray(account.hosts)
            ? account.hosts
                .map((h) => (h && typeof h === "object" ? String((h as Record<string, unknown>).id || "").trim() : ""))
                .filter(Boolean)
            : [],
        );
        const resumeCmd = resolveLocalOfflineResumeCommand(hostOs, client.apiUrl, isGuest, ownedHostIds);
        out.next_command = resumeCmd || sbCmd;
        out.next_steps = [
          resumeCmd
            ? `Resume this computer's verified host connector keeping its original scope: ${resumeCmd}`
            : `Resume the existing host connector on your paired macOS/Windows computer keeping its original scope (never pass --login/--guest), or manage hosts at ${targetsRes.host_setup?.account_url || `${siteBaseFromApiUrl(client.apiUrl)}/account`}.`,
          `Or test with the Cloud Sandbox demo: ${sbCmd}`,
        ];
      } else {
        out.next_command = sbCmd;
        out.next_steps = [
          `A paired computer is online with no advertised target; check its shared window scope or visit ${targetsRes.host_setup?.account_url || `${siteBaseFromApiUrl(client.apiUrl)}/account`}.`,
          `Or test with the Cloud Sandbox demo: ${sbCmd}`,
        ];
      }
    }
  } else {
    const cli = cliInvocationPrefix();
    out.next_command = `${cli} guest${apiSuffix} --json`;
    out.login_command = `${cli} login${apiSuffix} --json`;
    out.pair_command = pairCmdFor(client.apiUrl, true, cli);
    out.next_steps = [
      `Start a zero-login 24h Guest Trial: ${cli} guest${apiSuffix} --json`,
      `Then pair this Mac/Windows computer: ${pairCmdFor(client.apiUrl, true, cli)}`,
      `Or sign in via browser/phone code: ${cli} login${apiSuffix} --json`,
    ];
  }
  console.log(JSON.stringify(out, null, 2));
}

async function cmdTargets(flags: Record<string, string | boolean>): Promise<void> {
  const client = resolveClient(flags);
  const cred = client.credentialMeta;
  const res = await client.listTargetsResponse();
  const out: Record<string, unknown> = { ...res };
  const sbCmd = sandboxTakeoverCmd(client.apiUrl);
  const hostOs = normalizedHostOs();
  // Detect whether gateway still considers this an active guest trial (suppress stale claim_url after conversion).
  const gatewayIndicatesGuest = Boolean(
    res.host_setup?.macos_command?.includes(" --guest") ||
      res.host_setup?.windows_command?.includes(" --guest"),
  );
  const gatewayIndicatesFormal = Boolean(
    res.host_setup?.macos_command?.includes(" --login") ||
      res.host_setup?.windows_command?.includes(" --login"),
  );
  const activeGuest = gatewayIndicatesGuest || (cred.isGuest && !gatewayIndicatesFormal && res.host_setup?.status === "no_paired_host");

  const real = firstRealTargetTakeoverCmd(res.targets, client.apiUrl);
  if (real) {
    out.next_command = real.command;
    out.next_args = real.args;
  } else {
    const setupStatus = res.host_setup?.status || ((res.paired_real_hosts ?? 0) === 0 ? "no_paired_host" : "hosts_offline");
    out.sandbox_command = sbCmd;
    if (setupStatus === "no_paired_host") {
      const pairCmd = pairCmdFor(client.apiUrl, activeGuest);
      out.pair_command = pairCmd;
      out.next_command = hostOs === "macos" || hostOs === "windows" ? pairCmd : sbCmd;
    } else if (setupStatus === "hosts_offline") {
      // Fail closed without owned host IDs from /api/v1/account: never guess which local state file belongs to this account.
      out.next_command = sbCmd;
      out.resume_hint = `Run '${cliInvocationPrefix()} doctor${apiUrlFlagSuffix(client.apiUrl)} --json' to verify local host ownership before resuming.`;
    } else {
      out.next_command = sbCmd;
    }
  }
  if (activeGuest && cred.claimUrl) {
    out.claim_url = cred.claimUrl;
    out.claim_note = CLAIM_NOTE;
  }
  console.log(JSON.stringify(out, null, 2));
}

interface ConnectorSavedState {
  api_url?: string;
  driver?: string;
  host_id?: string;
  host_token?: string;
  target_id?: string;
  scope?: string;
}

function connectorStatePath(guest: boolean): string {
  return path.join(sharedConfigDir(), guest ? "connector-guest.json" : "connector.json");
}

function readConnectorState(file: string): ConnectorSavedState | null {
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as ConnectorSavedState) : null;
  } catch {
    return null;
  }
}

function readMatchingConnectorState(file: string, apiUrl: string): ConnectorSavedState | null {
  const st = readConnectorState(file);
  if (!st || typeof st.host_id !== "string" || !st.host_id.trim()) return null;
  const savedUrl = typeof st.api_url === "string" ? st.api_url.trim().replace(/\/+$/, "") : "";
  const targetUrl = apiUrl.trim().replace(/\/+$/, "");
  if (savedUrl !== targetUrl) return null;
  return st;
}

export type SavedConnectorScope =
  | { kind: "desktop" }
  | { kind: "window"; windowId: string; customTargetId?: string }
  | { kind: "unknown"; raw: string };

export function parseSavedConnectorScope(state: ConnectorSavedState | null, apiUrl: string): SavedConnectorScope | null {
  if (!state) return null;
  const savedUrl = typeof state.api_url === "string" ? state.api_url.trim().replace(/\/+$/, "") : "";
  if (savedUrl && savedUrl !== apiUrl.trim().replace(/\/+$/, "")) return null;
  const scope = typeof state.scope === "string" ? state.scope.trim() : "";
  const tid = typeof state.target_id === "string" ? state.target_id.trim() : "";

  const mScope = /^(?:peekd-window-|window[:\-])(\d+)$/i.exec(scope);
  if (mScope) {
    const windowId = mScope[1];
    const defaultTid = `peekd-window-${windowId}`;
    const customTargetId = tid && tid !== defaultTid && tid !== `window-${windowId}` ? tid : undefined;
    return { kind: "window", windowId, ...(customTargetId ? { customTargetId } : {}) };
  }
  const mTid = /^(?:peekd-window-|window[:\-])(\d+)$/i.exec(tid);
  if (mTid) {
    return { kind: "window", windowId: mTid[1] };
  }
  if (
    (!scope || scope === "desktop" || scope === "full_desktop" || scope === "peekd-desktop") &&
    (!tid || tid === "desktop" || tid === "peekd-desktop")
  ) {
    return { kind: "desktop" };
  }
  return { kind: "unknown", raw: scope || tid };
}

export function extractSavedWindowScope(state: ConnectorSavedState | null, apiUrl: string): string | null {
  const parsed = parseSavedConnectorScope(state, apiUrl);
  if (!parsed || parsed.kind === "desktop") return null;
  return parsed.kind === "window" ? parsed.windowId : parsed.raw;
}

export function formatOfflineResumeCommand(
  hostOs: "macos" | "windows",
  bin: string,
  apiUrl: string,
  stateFile: string,
  parsedScope: SavedConnectorScope,
): string | null {
  if (parsedScope.kind === "unknown") return null;
  if (hostOs === "windows") {
    if (parsedScope.kind === "window") return null;
    return `& ${psQuoteArg(bin)} --driver peekd --api-url ${psQuoteArg(apiUrl)} --state-file ${psQuoteArg(stateFile)}`;
  }
  const parts = [
    shellQuoteArg(bin),
    "--driver",
    "peekd",
    "--api-url",
    shellQuoteArg(apiUrl),
    "--state-file",
    shellQuoteArg(stateFile),
  ];
  if (parsedScope.kind === "window") {
    parts.push("--window-id", parsedScope.windowId);
    if (parsedScope.customTargetId) {
      parts.push("--target-id", shellQuoteArg(parsedScope.customTargetId));
    }
  }
  return parts.join(" ");
}

function resolveLocalOfflineResumeCommand(
  hostOs: "macos" | "windows" | "linux" | "",
  apiUrl: string,
  preferGuest: boolean,
  ownedHostIds: Set<string>,
): string | null {
  if ((hostOs !== "macos" && hostOs !== "windows") || ownedHostIds.size === 0) return null;
  const candidateFiles = preferGuest
    ? [connectorStatePath(true), connectorStatePath(false)]
    : [connectorStatePath(false), connectorStatePath(true)];
  for (const stateFile of candidateFiles) {
    const st = readMatchingConnectorState(stateFile, apiUrl);
    if (!st || !st.host_id || !ownedHostIds.has(st.host_id.trim())) continue;
    const parsedScope = parseSavedConnectorScope(st, apiUrl);
    if (!parsedScope || parsedScope.kind === "unknown") continue;
    const bin = path.join(connectorBinDir(hostOs), hostOs === "windows" ? "orange-peek-connector.exe" : "orange-peek-connector");
    return formatOfflineResumeCommand(hostOs, bin, apiUrl, stateFile, parsedScope);
  }
  return null;
}

async function fetchSameOriginStrict(urlStr: string, expectedOrigin: string, maxRedirects = 2): Promise<Response> {
  let current = urlStr;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const u = new URL(current);
    if (u.origin !== expectedOrigin) {
      throw new OrangePeekError(
        `Refusing cross-origin artifact fetch (${u.origin} !== ${expectedOrigin})`,
        400,
        "UNTRUSTED_ORIGIN",
      );
    }
    const resp = await fetch(current, {
      redirect: "manual",
      headers: { "User-Agent": clientUserAgent() },
    });
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get("location");
      if (!loc) {
        throw new OrangePeekError(`Redirect without Location header from ${current}`, 502, "INVALID_REDIRECT");
      }
      current = new URL(loc, current).toString();
      continue;
    }
    return resp;
  }
  throw new OrangePeekError(`Too many redirects fetching ${urlStr}`, 502, "TOO_MANY_REDIRECTS");
}

function connectorBinDir(platform: "macos" | "windows"): string {
  if (platform === "windows") {
    const localAppData = process.env.LOCALAPPDATA?.trim() || path.join(os.homedir(), "AppData", "Local");
    return path.join(localAppData, "orange-remote", "bin");
  }
  return path.join(os.homedir(), ".local", "bin");
}

function platformArtifactSuffix(platform: "macos" | "windows", arch: string): { suffix: string; ext: string; connectorBin: string } {
  if (platform === "macos") {
    const tag = arch === "arm64" ? "darwin-arm64" : arch === "x64" ? "darwin-x86_64" : "";
    if (!tag) {
      throw new OrangePeekError(`Unsupported macOS architecture: ${arch}`, 400, "UNSUPPORTED_ARCH");
    }
    return { suffix: `-${tag}`, ext: "", connectorBin: "orange-peek-connector" };
  }
  if (arch !== "x64") {
    throw new OrangePeekError(`Unsupported Windows architecture: ${arch} (x64 required)`, 400, "UNSUPPORTED_ARCH");
  }
  return { suffix: "-windows-x86_64.exe", ext: ".exe", connectorBin: "orange-peek-connector.exe" };
}

function resolveManifestArtifactsForPlatform(
  artifacts: Record<string, { sha256?: string; size_bytes?: number; url?: string }>,
  platform: "macos" | "windows",
  arch: string,
): {
  items: Array<{ key: string; binName: string; entry: { sha256?: string; size_bytes?: number; url?: string } }>;
  connectorBin: string;
  helperBin: string;
} {
  const { suffix, ext, connectorBin } = platformArtifactSuffix(platform, arch);
  const selected: Array<{ key: string; binName: string; entry: { sha256?: string; size_bytes?: number; url?: string } }> = [];
  for (const [key, entry] of Object.entries(artifacts)) {
    if (!key.endsWith(suffix)) continue;
    const base = key.slice(0, -suffix.length);
    const binName = `${base}${ext}`;
    if (!/^[a-z0-9][a-z0-9_-]{1,60}(?:\.exe)?$/i.test(binName)) {
      throw new OrangePeekError(`Refusing unsafe artifact name in manifest: ${key}`, 502, "INVALID_MANIFEST");
    }
    selected.push({ key, binName, entry });
  }
  if (!selected.some((s) => s.binName === connectorBin)) {
    throw new OrangePeekError(
      `Release manifest missing connector binary for ${platform}/${arch}`,
      502,
      "INVALID_MANIFEST",
    );
  }
  const helpers = selected.filter((s) => s.binName !== connectorBin);
  if (helpers.length !== 1) {
    throw new OrangePeekError(
      `Release manifest must include exactly one native capture helper alongside ${connectorBin} for ${platform}/${arch} (found ${helpers.length})`,
      502,
      "INVALID_MANIFEST",
    );
  }
  return { items: selected, connectorBin, helperBin: helpers[0].binName };
}

function fileSha256(filePath: string): string {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

async function ensureVerifiedNativeBinaries(
  siteBase: string,
  platform: "macos" | "windows",
): Promise<{ connectorPath: string; helperPath: string; manifestCommit: string }> {
  if (!isTrustedReleaseOrigin(siteBase)) {
    throw new OrangePeekError(
      `Refusing to download executable binaries from untrusted origin '${siteBase}'. Only https://orangeremote.com or localhost test gateways are permitted.`,
      400,
      "UNTRUSTED_RELEASE_ORIGIN",
    );
  }
  const expectedOrigin = new URL(siteBase).origin;
  const manifestUrl = `${siteBase}/releases/manifest.json`;
  console.error(`Fetching SHA-256 release manifest from ${manifestUrl}...`);
  const mResp = await fetchSameOriginStrict(manifestUrl, expectedOrigin);
  if (!mResp.ok) {
    throw new OrangePeekError(
      `Failed to fetch release manifest (HTTP ${mResp.status})`,
      mResp.status,
      "MANIFEST_FETCH_FAILED",
    );
  }
  const manifest = (await mResp.json().catch(() => null)) as {
    commit?: string;
    artifacts?: Record<string, { sha256?: string; size_bytes?: number; url?: string }>;
  } | null;
  if (!manifest || !manifest.artifacts || typeof manifest.artifacts !== "object") {
    throw new OrangePeekError("Release manifest is malformed", 502, "INVALID_MANIFEST");
  }

  const binDir = connectorBinDir(platform);
  fs.mkdirSync(binDir, { recursive: true, mode: 0o755 });
  const resolved = resolveManifestArtifactsForPlatform(manifest.artifacts, platform, process.arch);

  // Two-phase atomic staging: verify & stage ALL changed binaries before committing any replacement
  // so connector + helper never drift into mixed revisions on partial download failure.
  const staged: Array<{ tmp: string; dest: string }> = [];
  try {
    for (const specItem of resolved.items) {
      const entry = specItem.entry;
      const expectedSha = typeof entry?.sha256 === "string" ? entry.sha256.trim().toLowerCase() : "";
      if (!/^[a-f0-9]{64}$/.test(expectedSha)) {
        throw new OrangePeekError(
          `Release manifest missing valid SHA-256 for ${specItem.key}`,
          502,
          "INVALID_MANIFEST",
        );
      }
      const dest = path.join(binDir, specItem.binName);
      if (fs.existsSync(dest)) {
        try {
          if (fileSha256(dest) === expectedSha) {
            continue;
          }
        } catch {
          // Re-download if unreadable.
        }
      }
      const artifactUrl =
        typeof entry?.url === "string" && entry.url.trim()
          ? entry.url.trim()
          : `${siteBase}/releases/${specItem.key}`;
      console.error(`Downloading ${specItem.key} (SHA-256 verified)...`);
      const aResp = await fetchSameOriginStrict(artifactUrl, expectedOrigin);
      if (!aResp.ok) {
        throw new OrangePeekError(
          `Failed to download ${specItem.key} (HTTP ${aResp.status})`,
          aResp.status,
          "ARTIFACT_FETCH_FAILED",
        );
      }
      const bytes = Buffer.from(await aResp.arrayBuffer());
      if (typeof entry?.size_bytes === "number" && entry.size_bytes > 0 && bytes.length !== entry.size_bytes) {
        throw new OrangePeekError(
          `Size mismatch for ${specItem.key} (expected ${entry.size_bytes}, got ${bytes.length})`,
          502,
          "ARTIFACT_INTEGRITY_FAILED",
        );
      }
      const actualSha = crypto.createHash("sha256").update(bytes).digest("hex");
      if (actualSha !== expectedSha) {
        throw new OrangePeekError(
          `SHA-256 mismatch for ${specItem.key} (expected ${expectedSha.slice(0, 12)}..., got ${actualSha.slice(0, 12)}...)`,
          502,
          "ARTIFACT_INTEGRITY_FAILED",
        );
      }
      const tmp = `${dest}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
      fs.writeFileSync(tmp, bytes, { mode: 0o755 });
      staged.push({ tmp, dest });
    }
    for (const item of staged) {
      fs.renameSync(item.tmp, item.dest);
      if (platform !== "windows") {
        fs.chmodSync(item.dest, 0o755);
      }
    }
  } catch (err) {
    for (const item of staged) {
      try {
        fs.unlinkSync(item.tmp);
      } catch {
        // Ignore cleanup failure.
      }
    }
    throw err;
  }

  return {
    connectorPath: path.join(binDir, resolved.connectorBin),
    helperPath: path.join(binDir, resolved.helperBin),
    manifestCommit: String(manifest.commit || ""),
  };
}

export function matchPairedTarget(
  targets: RemoteTarget[],
  expectedHostId: string | null,
  expectedTargetId: string | null,
  requestedWindowId?: string,
  preservedCustomTargetId?: string,
): RemoteTarget | null {
  if (!expectedHostId) return null;
  const hostTargets = targets.filter((t) => t.mode === "real_host" && t.online && t.host_id === expectedHostId);
  if (hostTargets.length === 0) return null;
  if (requestedWindowId) {
    return (
      hostTargets.find(
        (t) =>
          t.target_id === `peekd-window-${requestedWindowId}` ||
          t.target_id === `window-${requestedWindowId}` ||
          Boolean(preservedCustomTargetId && t.target_id === preservedCustomTargetId),
      ) || null
    );
  }
  if (expectedTargetId) {
    return hostTargets.find((t) => t.target_id === expectedTargetId) || null;
  }
  return hostTargets.length === 1 ? hostTargets[0] : null;
}

function isLocalWindowsConnectorProcessRunning(stateFile: string): boolean {
  if (process.platform !== "win32") return false;
  try {
    const script =
      "Get-CimInstance Win32_Process -Filter \"Name='orange-peek-connector.exe'\" | Select-Object -ExpandProperty CommandLine";
    const res = spawnSync("powershell", ["-NoProfile", "-Command", script], {
      encoding: "utf8",
      timeout: 5_000,
    });
    if (res.status !== 0 || !res.stdout) return false;
    const normState = path.resolve(stateFile).toLowerCase();
    const lines = res.stdout
      .split(/\r?\n/)
      .map((l) => l.trim().toLowerCase())
      .filter(Boolean);
    return lines.some(
      (cmd) =>
        cmd.includes("orange-peek-connector") &&
        (cmd.includes(normState) || (!cmd.includes("--state-file") && normState.endsWith("connector.json"))),
    );
  } catch {
    return false;
  }
}

export function parseMacSetupReadiness(stdout: string): {
  remote_ready: boolean | null;
  screen_recording?: boolean;
  accessibility?: boolean;
} {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line.startsWith("{") || !line.endsWith("}")) continue;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (typeof obj.remote_ready === "boolean") {
        return {
          remote_ready: obj.remote_ready,
          ...(typeof obj.screen_recording === "boolean" ? { screen_recording: obj.screen_recording } : {}),
          ...(typeof obj.accessibility === "boolean" ? { accessibility: obj.accessibility } : {}),
        };
      }
    } catch {
      // Ignore non-JSON lines.
    }
  }
  return { remote_ready: null };
}

async function cmdPair(flags: Record<string, string | boolean>): Promise<void> {
  const client = resolveClient(flags);
  const cred = client.credentialMeta;
  const verify = Boolean(flags.verify);
  const hasWindowIdFlag = Object.prototype.hasOwnProperty.call(flags, "window-id");
  const windowId = typeof flags["window-id"] === "string" ? flags["window-id"].trim() : undefined;

  // Enforce the same release-origin policy offline (including --dry-run) so previews never suggest disallowed hosts.
  if (flags["dry-run"]) {
    const dryGuest = Boolean(flags.guest) || !cred.apiKey || cred.isGuest;
    const plan = buildPairPlan(process.platform, {
      apiUrl: client.apiUrl,
      guest: dryGuest,
      verify,
      windowId,
      hasWindowIdFlag,
    });
    if (plan.supported_host && !isTrustedReleaseOrigin(plan.site_base)) {
      throw new OrangePeekError(
        `Refusing to preview or download executable binaries from untrusted origin '${plan.site_base}'. Only https://orangeremote.com or localhost test gateways are permitted.`,
        400,
        "UNTRUSTED_RELEASE_ORIGIN",
      );
    }
    console.log(JSON.stringify({ ok: true, dry_run: true, ...plan }, null, 2));
    return;
  }

  // Validate platform and release origin policy BEFORE making any authenticated network call.
  const preliminaryGuest = Boolean(flags.guest) || !cred.apiKey || cred.isGuest;
  const prelimPlan = buildPairPlan(process.platform, {
    apiUrl: client.apiUrl,
    guest: preliminaryGuest,
    verify,
    windowId,
    hasWindowIdFlag,
  });

  if (!prelimPlan.supported_host || prelimPlan.platform === "linux") {
    console.log(
      JSON.stringify(
        {
          ok: false,
          code: "LINUX_HOST_UNSUPPORTED",
          error: prelimPlan.note,
          ...prelimPlan,
        },
        null,
        2,
      ),
    );
    console.error(prelimPlan.note);
    process.exit(1);
  }

  if (!isTrustedReleaseOrigin(prelimPlan.site_base)) {
    throw new OrangePeekError(
      `Refusing to download executable binaries from untrusted origin '${prelimPlan.site_base}'. Only https://orangeremote.com or localhost test gateways are permitted.`,
      400,
      "UNTRUSTED_RELEASE_ORIGIN",
    );
  }

  // Validate authoritative account/guest state BEFORE deciding guest mode or resuming saved state.
  // Never swallow transient network/5xx errors into false ownership mismatches or bypassed claim checks.
  let authoritativeIsGuest = cred.isGuest;
  let ownedHostIds = new Set<string>();
  const guestFile = path.join(sharedConfigDir(), "guest-token.json");
  const savedGuestKey = (() => {
    if (!fs.existsSync(guestFile)) return "";
    try {
      const obj = JSON.parse(fs.readFileSync(guestFile, "utf8")) as Record<string, unknown>;
      const u = typeof obj.api_url === "string" ? obj.api_url.trim().replace(/\/+$/, "") : "";
      const k = typeof obj.api_key === "string" ? obj.api_key.trim() : "";
      return u === client.apiUrl && k ? k : "";
    } catch {
      return "";
    }
  })();

  if (flags.guest) {
    // Reject guest-only pairing/verification if the local guest key has already been claimed into a formal account.
    if (savedGuestKey) {
      try {
        const gAcct = await new OrangePeekClient({ apiUrl: client.apiUrl, apiKey: savedGuestKey }).getAccount();
        const gq = (gAcct.quota ?? {}) as unknown as Record<string, unknown>;
        const stillGuest = gAcct.quota?.plan === "guest_trial" || gq.guest === true;
        if (!stillGuest) {
          throw new OrangePeekError(
            "This machine's Guest Trial has already been claimed into a formal signed-in account. Run without --guest (and never use guest-only --verify on a claimed account).",
            409,
            "GUEST_ALREADY_CLAIMED",
            {
              next_command: pairCmdFor(client.apiUrl, false),
            },
          );
        }
        if (Array.isArray(gAcct.hosts)) {
          ownedHostIds = new Set(
            gAcct.hosts
              .map((h) => (h && typeof h === "object" ? String((h as Record<string, unknown>).id || "").trim() : ""))
              .filter(Boolean),
          );
        }
      } catch (err) {
        if (err instanceof AuthRequiredError) {
          // Expired/revoked guest key will be bootstrapped cleanly by the connector.
        } else {
          throw err;
        }
      }
    }
    authoritativeIsGuest = true;
  } else if (cred.apiKey) {
    try {
      const acct = await client.getAccount();
      const q = (acct.quota ?? {}) as unknown as Record<string, unknown>;
      authoritativeIsGuest = acct.quota?.plan === "guest_trial" || q.guest === true;
      if (Array.isArray(acct.hosts)) {
        ownedHostIds = new Set(
          acct.hosts
            .map((h) => (h && typeof h === "object" ? String((h as Record<string, unknown>).id || "").trim() : ""))
            .filter(Boolean),
        );
      }
    } catch (err) {
      if (err instanceof AuthRequiredError) {
        // Invalid/expired credentials -> fall back to explicit auth required instead of silently guessing.
        throw err;
      }
      throw err;
    }
  }

  const useGuest = Boolean(flags.guest) || !cred.apiKey || authoritativeIsGuest;
  const plan = buildPairPlan(process.platform, {
    apiUrl: client.apiUrl,
    guest: useGuest,
    verify,
    windowId,
    hasWindowIdFlag,
  });

  // Fail closed BEFORE launching the connector if active env/config credentials conflict with guest-token.json.
  const customCfgEnv = process.env.ORANGE_REMOTE_CONFIG_PATH?.trim() || process.env.ORANGE_PEEK_CONFIG_PATH?.trim() || "";
  if (useGuest) {
    const activeKey = cred.apiKey;
    const activeFromOverride = cred.source === "env" || cred.source === "config_file" || Boolean(customCfgEnv);
    if (activeFromOverride && activeKey && activeKey !== savedGuestKey) {
      throw new OrangePeekError(
        `Active credential (${cred.source}) differs from guest-token.json, so launching native --guest would bind this computer to a different guest account. Clear ORANGE_REMOTE_API_KEY / ORANGE_REMOTE_CONFIG_PATH or run '${pairCmdFor(plan.api_url, false)}' for your active account.`,
        409,
        "GUEST_CREDENTIAL_CONFLICT",
        {
          active_source: cred.source,
          next_command: pairCmdFor(plan.api_url, false),
        },
      );
    }
    if (customCfgEnv && !activeKey) {
      throw new OrangePeekError(
        "ORANGE_REMOTE_CONFIG_PATH is set without a matching api_key, which blocks default CLI calls from reading guest-token.json. Unset ORANGE_REMOTE_CONFIG_PATH before guest pairing.",
        409,
        "GUEST_CREDENTIAL_CONFLICT",
      );
    }
  }

  // Locate existing owned connector state across BOTH connector.json and connector-guest.json
  // (after claiming a guest account, host credentials remain in connector-guest.json until rotated).
  const candidateStateFiles = useGuest
    ? [connectorStatePath(true)]
    : [connectorStatePath(false), connectorStatePath(true)];
  let stateFile = candidateStateFiles[0];
  let existingState: ConnectorSavedState | null = null;
  let unownedStateFound: { file: string; hostId: string } | null = null;
  for (const cand of candidateStateFiles) {
    const st = readMatchingConnectorState(cand, plan.api_url);
    if (!st) continue;
    const sid = st.host_id?.trim() || "";
    if (sid && ownedHostIds.has(sid)) {
      stateFile = cand;
      existingState = st;
      break;
    }
    if (!unownedStateFound) {
      unownedStateFound = { file: cand, hostId: sid };
    }
  }
  if (!existingState && unownedStateFound) {
    throw new OrangePeekError(
      `Saved connector state (${unownedStateFound.file}) belongs to host '${unownedStateFound.hostId || "unknown"}', which is not owned by the active authenticated account. Refusing to resume across accounts; switch back to the original account or remove the stale state file before pairing.`,
      409,
      "STATE_HOST_OWNERSHIP_MISMATCH",
      { host_id: unownedStateFound.hostId, state_file: unownedStateFound.file },
    );
  }
  const isResume = Boolean(existingState);
  const parsedScope = parseSavedConnectorScope(existingState, plan.api_url);
  if (parsedScope?.kind === "unknown") {
    throw new OrangePeekError(
      `Saved connector state has an unrecognized scope ('${parsedScope.raw}'). Refusing automatic resume to avoid expanding access scope.`,
      409,
      "UNKNOWN_SAVED_SCOPE",
      { host_id: existingState?.host_id || "", scope: parsedScope.raw },
    );
  }
  if (parsedScope?.kind === "window" && (!plan.window_id || plan.window_id !== parsedScope.windowId)) {
    throw new OrangePeekError(
      `Existing paired host (${existingState?.host_id || "saved"}) is scoped to single window '${parsedScope.windowId}'. Pass --window-id ${parsedScope.windowId} to preserve its original scope instead of expanding to full desktop.`,
      409,
      "EXISTING_WINDOW_SCOPE",
      {
        host_id: existingState?.host_id || "",
        saved_window_id: parsedScope.windowId,
        next_command: `${cliInvocationPrefix()} pair${useGuest ? " --guest" : ""}${verify ? " --verify" : ""} --window-id ${parsedScope.windowId}${apiUrlFlagSuffix(plan.api_url)} --json`,
      },
    );
  }
  const preservedCustomTargetId = parsedScope?.kind === "window" ? parsedScope.customTargetId : undefined;

  let macReadiness: { remote_ready: boolean | null; screen_recording?: boolean; accessibility?: boolean } = {
    remote_ready: null,
  };
  let windowsPendingLog: string | null = null;
  let windowsReusedRunning = false;
  let manifestCommit = "";

  // On Windows resume, check for a verified running LOCAL connector BEFORE touching/replacing binaries
  // (avoids renameSync failure over an in-use .exe and prevents duplicate processes).
  if (plan.platform === "windows" && isResume && existingState?.host_id) {
    const checkKey = useGuest && savedGuestKey ? savedGuestKey : cred.apiKey;
    if (checkKey && isLocalWindowsConnectorProcessRunning(stateFile)) {
      try {
        const preTargets = await new OrangePeekClient({ apiUrl: plan.api_url, apiKey: checkKey }).listTargetsResponse();
        const preMatch = matchPairedTarget(
          preTargets.targets,
          existingState.host_id.trim(),
          existingState.target_id?.trim() || null,
          plan.window_id,
          preservedCustomTargetId,
        );
        if (preMatch && preMatch.last_seen_ms_ago < 20_000) {
          windowsReusedRunning = true;
        }
      } catch {
        // Fall through to verified install/resume if check fails.
      }
    }
  }

  if (!windowsReusedRunning) {
    // Download & SHA-256-verify both native binaries directly from /releases/manifest.json (two-phase atomic staging).
    const verifiedBins = await ensureVerifiedNativeBinaries(
      plan.site_base,
      plan.platform === "macos" ? "macos" : "windows",
    );
    const { connectorPath, helperPath } = verifiedBins;
    manifestCommit = verifiedBins.manifestCommit;

    // Strip inherited gateway/helper overrides so child always uses the explicitly resolved gateway and verified helper.
    const cleanEnv = { ...process.env };
    delete cleanEnv.ORANGE_REMOTE_API_KEY;
    delete cleanEnv.ORANGE_PEEK_API_KEY;
    delete cleanEnv.ORANGE_REMOTE_API_URL;
    delete cleanEnv.ORANGE_PEEK_API_URL;
    delete cleanEnv.PEEKD_BIN;

    if (plan.platform === "macos") {
      const connArgs = [
        "--driver",
        "peekd",
        "--peekd-bin",
        helperPath,
        "--api-url",
        plan.api_url,
        "--state-file",
        stateFile,
      ];
      if (plan.window_id) connArgs.push("--window-id", plan.window_id);
      if (preservedCustomTargetId) connArgs.push("--target-id", preservedCustomTargetId);
      if (!isResume) {
        connArgs.push(useGuest ? "--guest" : "--login");
      }
      connArgs.push("--setup-app");
      const conn = spawnSync(connectorPath, connArgs, {
        env: cleanEnv,
        stdio: ["inherit", "pipe", "inherit"],
        encoding: "utf8",
      });
      if (conn.stdout) {
        process.stderr.write(conn.stdout);
        macReadiness = parseMacSetupReadiness(conn.stdout);
      }
      if (conn.status !== 0) {
        throw new OrangePeekError(
          `Host connector setup exited with status ${conn.status ?? 1}. Grant Screen Recording & Accessibility permissions if prompted, then retry.`,
          500,
          "CONNECTOR_SETUP_FAILED",
          { command: plan.command },
        );
      }
    } else {
      const connArgs = [
        "--driver",
        "peekd",
        "--peekd-bin",
        helperPath,
        "--api-url",
        plan.api_url,
        "--state-file",
        stateFile,
      ];
      if (!isResume) {
        connArgs.push(useGuest ? "--guest" : "--login");
      }
      const logPath = path.join(sharedConfigDir(), useGuest ? "connector-guest.log" : "connector.log");
      fs.mkdirSync(path.dirname(logPath), { recursive: true, mode: 0o700 });
      const prevLogSize = fs.existsSync(logPath) ? fs.statSync(logPath).size : 0;
      const logFd = fs.openSync(logPath, "a");
      let exitedEarly: number | null = null;
      const child = spawn(connectorPath, connArgs, {
        env: cleanEnv,
        detached: true,
        stdio: ["ignore", logFd, logFd],
        windowsHide: false,
      });
      fs.closeSync(logFd);
      child.once("exit", (code) => {
        exitedEarly = code ?? 1;
      });
      child.unref();

      const waitMs = !isResume && !useGuest ? 30_000 : 15_000;
      const waitEnd = Date.now() + waitMs;
      let printedApproval = false;
      let resumeConfirmed = false;
      while (Date.now() < waitEnd) {
        await new Promise((r) => setTimeout(r, 750));
        if (exitedEarly !== null && exitedEarly !== 0) {
          throw new OrangePeekError(
            `Windows host connector exited early (code ${exitedEarly}). Check ${logPath} or run: ${plan.command}`,
            500,
            "CONNECTOR_SETUP_FAILED",
            { command: plan.command },
          );
        }
        const tail = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8").slice(prevLogSize) : "";
        if (!isResume && !useGuest && !printedApproval && (tail.includes("http") || /code/i.test(tail))) {
          process.stderr.write(tail);
          printedApproval = true;
        }
        if (isResume) {
          if (/(?:resumed|connected|heartbeat|listening|ready)/i.test(tail)) {
            resumeConfirmed = true;
            break;
          }
          const checkKey = useGuest && savedGuestKey ? savedGuestKey : cred.apiKey;
          if (checkKey && existingState?.host_id) {
            try {
              const liveTargets = await new OrangePeekClient({ apiUrl: plan.api_url, apiKey: checkKey }).listTargetsResponse();
              const m = matchPairedTarget(
                liveTargets.targets,
                existingState.host_id.trim(),
                existingState.target_id?.trim() || null,
                plan.window_id,
                preservedCustomTargetId,
              );
              if (m && m.last_seen_ms_ago < 5_000) {
                resumeConfirmed = true;
                break;
              }
            } catch {
              // Keep waiting within bounded window.
            }
          }
        } else {
          const st = readMatchingConnectorState(stateFile, plan.api_url);
          if (st?.host_id && st.host_id !== existingState?.host_id) {
            resumeConfirmed = true;
            break;
          }
        }
      }
      if (!resumeConfirmed) {
        windowsPendingLog = logPath;
      }
    }
  }

  if (windowsPendingLog) {
    const cli = cliInvocationPrefix();
    const pendingMsg = !useGuest
      ? `Windows device approval or resume is still pending. Complete approval in your browser/phone (instructions logged to ${windowsPendingLog}), then run '${cli} targets${apiUrlFlagSuffix(plan.api_url)} --json'.`
      : `Windows host connector has not confirmed online registration yet. Inspect ${windowsPendingLog} and re-run '${cli} targets${apiUrlFlagSuffix(plan.api_url)} --json'.`;
    console.log(
      JSON.stringify(
        {
          ok: false,
          paired: false,
          code: "PAIRING_PENDING_APPROVAL",
          platform: plan.platform,
          mode: plan.mode,
          manifest_commit: manifestCommit,
          log_path: windowsPendingLog,
          error: pendingMsg,
          next_command: `${cli} targets${apiUrlFlagSuffix(plan.api_url)} --json`,
        },
        null,
        2,
      ),
    );
    console.error(pendingMsg);
    process.exit(1);
  }

  // Bind verification strictly to the newly paired host's gateway-matched state file & credentials.
  const latestState = readMatchingConnectorState(stateFile, plan.api_url);
  const expectedHostId = typeof latestState?.host_id === "string" && latestState.host_id.trim() ? latestState.host_id.trim() : null;
  const expectedTargetId = typeof latestState?.target_id === "string" && latestState.target_id.trim() ? latestState.target_id.trim() : null;

  let queryClient = new OrangePeekClient({ apiUrl: plan.api_url });
  let credentialConflict = false;
  const envOverrideKey = process.env.ORANGE_REMOTE_API_KEY?.trim() || process.env.ORANGE_PEEK_API_KEY?.trim() || "";
  if (useGuest) {
    const guestObj = fs.existsSync(guestFile)
      ? (() => {
          try {
            return JSON.parse(fs.readFileSync(guestFile, "utf8")) as Record<string, unknown>;
          } catch {
            return null;
          }
        })()
      : null;
    const guestKey = typeof guestObj?.api_key === "string" ? guestObj.api_key.trim() : "";
    const guestUrl = typeof guestObj?.api_url === "string" ? guestObj.api_url.trim().replace(/\/+$/, "") : "";
    if (guestKey && guestUrl === plan.api_url) {
      const defaultMeta = queryClient.credentialMeta;
      if (
        (envOverrideKey && envOverrideKey !== guestKey) ||
        (defaultMeta.source === "config_file" && !defaultMeta.isGuest)
      ) {
        credentialConflict = true;
      }
      queryClient = new OrangePeekClient({ apiUrl: plan.api_url, apiKey: guestKey });
    }
  }

  let targetsRes: Awaited<ReturnType<OrangePeekClient["listTargetsResponse"]>> | null = null;
  let matched: RemoteTarget | null = null;
  if (queryClient.apiKey && expectedHostId) {
    const pollUntil = Date.now() + 8_000;
    while (Date.now() <= pollUntil) {
      try {
        targetsRes = await queryClient.listTargetsResponse();
        matched = matchPairedTarget(
          targetsRes.targets,
          expectedHostId,
          expectedTargetId,
          plan.window_id,
          preservedCustomTargetId,
        );
        if (matched) break;
      } catch {
        // Retry briefly while LaunchAgent/daemon finishes connecting.
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  // On macOS, gate BOTH verification AND takeover next_command on confirmed Screen Recording + Accessibility readiness.
  const hostReady = Boolean(matched) && (plan.platform !== "macos" || macReadiness.remote_ready === true);

  let verification: TakeoverSession | null = null;
  let verificationError: string | null = null;
  if (verify && matched && hostReady) {
    try {
      verification = await queryClient.createTakeoverSession({
        host_id: matched.host_id,
        target_id: matched.target_id,
        reason: "First-time phone verification",
        ttl_seconds: 300,
      });
    } catch (err) {
      verificationError = err instanceof Error ? err.message : String(err);
    }
  }

  const cli = cliInvocationPrefix();
  const nextTakeover = matched && hostReady ? realTargetTakeoverCmd(matched, plan.api_url, "Complete login or 2FA", cli) : null;
  const permissionRecoveryCmd = `${cli} pair${useGuest ? " --guest" : ""}${verify ? " --verify" : ""}${plan.window_id ? ` --window-id ${plan.window_id}` : ""}${apiUrlFlagSuffix(plan.api_url)} --json`;
  const nextCommand = credentialConflict
    ? null
    : verification?.token
      ? `${cli} status ${shellQuoteArg(verification.token)} --wait 60${apiUrlFlagSuffix(plan.api_url)} --json`
      : matched && !hostReady
        ? permissionRecoveryCmd
        : nextTakeover?.command || `${cli} targets${apiUrlFlagSuffix(plan.api_url)} --json`;

  // Only surface claim_url if gateway confirms this is still an unclaimed guest trial.
  let claimUrl = "";
  if (useGuest && queryClient.apiKey) {
    try {
      const acct = await queryClient.getAccount();
      const q = (acct.quota ?? {}) as unknown as Record<string, unknown>;
      if (acct.quota?.plan === "guest_trial" || q.guest === true) {
        claimUrl = typeof q.claim_url === "string" ? q.claim_url : "";
      }
    } catch {
      // Ignore optional lookup failure.
    }
  }

  const verifyPendingReason =
    matched && !hostReady
      ? "macOS Screen Recording & Accessibility permissions are not both granted yet; takeover and verification commands are withheld until permissions are enabled in System Settings."
      : verify && !matched
        ? "Paired host is not advertising the requested target yet (confirm OS permissions and run targets --json)."
        : null;

  console.log(
    JSON.stringify(
      {
        ok: !verificationError,
        paired: hostReady,
        host_online: Boolean(matched),
        resumed: isResume,
        ...(windowsReusedRunning ? { reused_running: true } : {}),
        platform: plan.platform,
        mode: plan.mode,
        manifest_commit: manifestCommit,
        host_id: expectedHostId,
        matched_target: matched,
        ...(plan.platform === "macos" && macReadiness.remote_ready !== null
          ? {
              remote_ready: macReadiness.remote_ready,
              permissions: {
                screen_recording: macReadiness.screen_recording ?? null,
                accessibility: macReadiness.accessibility ?? null,
              },
            }
          : {}),
        online_real_hosts: targetsRes?.online_real_hosts ?? 0,
        targets: targetsRes?.targets ?? [],
        ...(credentialConflict
          ? {
              credential_conflict: true,
              warning:
                "A signed-in account config or ORANGE_REMOTE_API_KEY/ORANGE_PEEK_API_KEY env override takes precedence over guest credentials. Follow-up commands are withheld until you use the formal account or clear the override.",
            }
          : {}),
        ...(claimUrl ? { claim_url: claimUrl, claim_note: CLAIM_NOTE } : {}),
        ...(verification ? { verification } : {}),
        ...(verifyPendingReason
          ? { verification_pending: true, pending_reason: verifyPendingReason }
          : {}),
        ...(verificationError ? { error: verificationError, code: "VERIFICATION_FAILED" } : {}),
        next_command: nextCommand,
        ...(nextTakeover && !verification && !credentialConflict ? { next_args: nextTakeover.args } : {}),
      },
      null,
      2,
    ),
  );
  if (verificationError) {
    console.error(`Verification link failed: ${verificationError}`);
    process.exit(1);
  }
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
            const hostOs = normalizedHostOs();
            const canPairHere = hostOs === "macos" || hostOs === "windows";
            const pairCmd = pairCmdFor(apiUrl, true);
            const sbCmd = sandboxTakeoverCmd(apiUrl);
            const selectable = new OrangePeekClient({ apiUrl }).credentialMeta.apiKey === savedKey;
            console.log(
              JSON.stringify(
                {
                  ok: true,
                  mode: "guest",
                  reused: true,
                  api_url: apiUrl,
                  saved_to: guestJson,
                  claim_url: claimUrl,
                  ...(claimUrl ? { claim_note: CLAIM_NOTE } : {}),
                  ...(selectable
                    ? {
                        pair_command: pairCmd,
                        sandbox_command: sbCmd,
                        next_command: canPairHere ? pairCmd : sbCmd,
                      }
                    : {
                        credential_conflict: true,
                        warning:
                          "Saved guest-token.json is currently shadowed by ORANGE_REMOTE_CONFIG_PATH, ORANGE_REMOTE_API_KEY, or a formal account config. Unset the override or use your signed-in account before running follow-up commands.",
                        next_command: null,
                      }),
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
                  next_command: `orange-remote targets${apiUrlFlagSuffix(apiUrl)} --json`,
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
  const canPairHere = hostOs === "macos" || hostOs === "windows";
  const pairCmd = pairCmdFor(apiUrl, true);
  const sbCmd = sandboxTakeoverCmd(apiUrl);
  const resolvedMeta = new OrangePeekClient({ apiUrl }).credentialMeta;
  const selectable = resolvedMeta.apiKey === apiKey;
  console.log(
    JSON.stringify(
      {
        ok: true,
        mode: "guest",
        reused: false,
        api_url: apiUrl,
        saved_to: guestJson,
        claim_url: claimUrl,
        ...(claimUrl ? { claim_note: CLAIM_NOTE } : {}),
        ...(selectable
          ? {
              pair_command: pairCmd,
              sandbox_command: sbCmd,
              next_command: canPairHere ? pairCmd : sbCmd,
            }
          : {
              credential_conflict: true,
              warning:
                "Saved guest-token.json is currently shadowed by ORANGE_REMOTE_CONFIG_PATH, ORANGE_REMOTE_API_KEY, or a formal account config. Unset the override or use your signed-in account before running follow-up commands.",
              next_command: null,
            }),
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

function detectSkillRoots(installAll: boolean): string[] {
  const home = os.homedir();
  const candidates = [
    { parent: path.join(home, ".claude"), root: path.join(home, ".claude", "skills") },
    { parent: path.join(home, ".codex"), root: path.join(home, ".codex", "skills") },
    { parent: path.join(home, ".agents"), root: path.join(home, ".agents", "skills") },
    { parent: path.join(home, ".gemini", "config"), root: path.join(home, ".gemini", "config", "skills") },
    { parent: path.join(home, ".cursor"), root: path.join(home, ".cursor", "skills") },
  ];
  if (installAll) {
    return candidates.map((c) => c.root);
  }
  const found = candidates.filter((c) => fs.existsSync(c.parent)).map((c) => c.root);
  return found.length > 0 ? found : [path.join(home, ".agents", "skills")];
}

function writeSkillAtomic(file: string, content: string): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  const tmp = `${file}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
  try {
    fs.writeFileSync(tmp, content, { encoding: "utf8", mode: 0o644 });
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // Ignore cleanup error.
    }
    throw err;
  }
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
      throw new UsageError(`unknown bundled skill '${target}'. Run 'orange-remote skills list'.`);
    }
    if (asJson) {
      console.log(JSON.stringify({ ok: true, name: SKILL_NAME, content: EMBEDDED_CLI_SKILL }, null, 2));
    } else {
      process.stdout.write(EMBEDDED_CLI_SKILL);
    }
    return;
  }
  if (sub === "install") {
    const customDir = typeof flags.dir === "string" ? flags.dir.trim() : "";
    const dryRun = Boolean(flags["dry-run"]);
    const roots = customDir ? [path.resolve(customDir)] : detectSkillRoots(Boolean(flags.all));
    const installed: string[] = [];
    for (const root of roots) {
      const dest = path.join(root, SKILL_DIR_NAME, "SKILL.md");
      if (fs.existsSync(dest)) {
        const existing = fs.readFileSync(dest, "utf8").slice(0, 2048);
        const isManaged =
          existing.includes(`name: ${SKILL_DIR_NAME}`) ||
          existing.includes("Orange Remote CLI & MCP Guide");
        if (!isManaged) {
          throw new OrangePeekError(
            `Refusing to overwrite unrelated existing skill file at ${dest}. Pass --dir <custom_dir> to install elsewhere.`,
            409,
            "SKILL_FILE_CONFLICT",
          );
        }
      }
      if (!dryRun) {
        writeSkillAtomic(dest, EMBEDDED_CLI_SKILL);
      }
      installed.push(dest);
    }
    if (asJson) {
      console.log(
        JSON.stringify(
          {
            ok: true,
            skill: SKILL_DIR_NAME,
            version: SERVER_VERSION,
            dry_run: dryRun,
            installed,
            next_command: "orange-remote guest --json",
          },
          null,
          2,
        ),
      );
    } else {
      const prefix = dryRun ? "[dry-run] Would install" : "Installed";
      for (const dest of installed) {
        console.log(`${prefix} ${SKILL_DIR_NAME} skill -> ${dest}`);
      }
      console.error("Next step: orange-remote guest --json");
    }
    return;
  }
  throw new UsageError(`unknown skills subcommand '${sub}' (expected: list | read | install).`);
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
  if (cmd === "pair") {
    await cmdPair(flags);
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

const WANTS_JSON = process.argv.includes("--json");
const RAW_API_URL_ARG = (() => {
  const idx = process.argv.indexOf("--api-url");
  if (idx !== -1 && typeof process.argv[idx + 1] === "string") return process.argv[idx + 1];
  const eq = process.argv.find((a) => a.startsWith("--api-url="));
  return eq ? eq.slice("--api-url=".length) : "";
})();
const IS_DIRECT_CLI =
  typeof process.argv[1] === "string" &&
  (() => {
    try {
      return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
    } catch {
      return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
    }
  })();

if (IS_DIRECT_CLI) {
  main().catch((err) => {
    if (err instanceof UsageError) {
      if (WANTS_JSON) {
        console.log(JSON.stringify({ ok: false, code: "USAGE_ERROR", error: err.message }, null, 2));
      }
      console.error(`Error: ${err.message}`);
      process.exit(2);
    }
    if (err instanceof AuthRequiredError) {
      const cli = cliInvocationPrefix();
      let apiSuffix = "";
      let pairCmd = pairCmdFor(DEFAULT_API_URL, true, cli);
      try {
        const effectiveApi = validateApiUrl(
          err.apiUrl ||
            RAW_API_URL_ARG ||
            process.env.ORANGE_REMOTE_API_URL ||
            process.env.ORANGE_PEEK_API_URL ||
            DEFAULT_API_URL,
        );
        apiSuffix = apiUrlFlagSuffix(effectiveApi);
        pairCmd = pairCmdFor(effectiveApi, true, cli);
      } catch {
        // Fallback to default hints if URL itself was invalid.
      }
      console.log(
        JSON.stringify(
          {
            ok: false,
            status: 401,
            code: err.code,
            error: err.message,
            next_command: `${cli} guest${apiSuffix} --json`,
            login_command: `${cli} login${apiSuffix} --json`,
            pair_command: pairCmd,
            next_steps: [
              `Start a zero-login 24h Guest Trial: ${cli} guest${apiSuffix} --json`,
              `Pair this Mac/Windows computer: ${pairCmd}`,
              `Or sign in via browser/phone code: ${cli} login${apiSuffix} --json`,
            ],
          },
          null,
          2,
        ),
      );
      console.error(err.message);
      process.exit(1);
    }
    if (err instanceof OrangePeekError) {
      const d = err.payload || {};
      const shouldEmitJson =
        WANTS_JSON ||
        err.status === 402 ||
        err.status === 410 ||
        err.code === "QUOTA_EXCEEDED" ||
        d.quota !== undefined ||
        d.upgrade_url !== undefined ||
        d.claim_url !== undefined ||
        d.next_command !== undefined;
      if (shouldEmitJson) {
        const structured: Record<string, unknown> = {
          ok: false,
          status: err.status,
          code: err.code,
          error: err.message,
        };
        if (d.quota !== undefined) structured.quota = d.quota;
        if (d.upgrade_url !== undefined) structured.upgrade_url = d.upgrade_url;
        if (d.claim_url !== undefined) structured.claim_url = d.claim_url;
        if (d.next_command !== undefined) structured.next_command = d.next_command;
        if (d.login_command !== undefined) structured.login_command = d.login_command;
        if (d.login_url !== undefined) structured.login_url = d.login_url;
        if (d.command !== undefined) structured.command = d.command;
        console.log(JSON.stringify(structured, null, 2));
      }
      console.error(err.message);
      process.exit(1);
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (WANTS_JSON) {
      console.log(JSON.stringify({ ok: false, code: "CLI_ERROR", error: msg }, null, 2));
    }
    console.error(msg);
    process.exit(1);
  });
}
