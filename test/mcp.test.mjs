import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  buildPairPlan,
  cliInvocationPrefix,
  extractSavedWindowScope,
  formatOfflineResumeCommand,
  matchPairedTarget,
  parseMacSetupReadiness,
  parseSavedConnectorScope,
  psQuoteArg,
  shellQuoteArg,
} from "../dist/index.js";
import { OrangePeekClient, loadLocalConfig, resolveLocalApiKey, saveLocalConfig, validateApiUrl } from "../dist/client.js";

const execFileAsync = promisify(execFile);

const DIST_BIN = path.resolve("dist/index.js");
const CHECK_LEAKS_BIN = path.resolve("scripts/check-leaks.mjs");

test("validateApiUrl enforces HTTPS except localhost (including IPv6 ::1)", () => {
  assert.equal(validateApiUrl("https://orangeremote.com/peek/"), "https://orangeremote.com/peek");
  assert.equal(validateApiUrl("http://127.0.0.1:18770"), "http://127.0.0.1:18770");
  assert.equal(validateApiUrl("http://localhost:8080/"), "http://localhost:8080");
  assert.equal(validateApiUrl("http://[::1]:8080"), "http://[::1]:8080");
  assert.throws(() => validateApiUrl("http://example.com/peek"), (err) => err.code === "INSECURE_URL");
  assert.throws(() => validateApiUrl("not-a-url"), (err) => err.code === "INVALID_URL");
});

test("saveLocalConfig honors ORANGE_REMOTE_CONFIG_PATH and 0600 permissions", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orange-remote-cfg-"));
  const cfgPath = path.join(dir, "custom.json");
  const prev = process.env.ORANGE_REMOTE_CONFIG_PATH;
  process.env.ORANGE_REMOTE_CONFIG_PATH = cfgPath;
  try {
    const saved = saveLocalConfig({ api_url: "https://orangeremote.com/peek", api_key: "placeholder_key" });
    assert.equal(saved, cfgPath);
    const loaded = loadLocalConfig();
    assert.equal(loaded.api_key, "placeholder_key");
    const mode = fs.statSync(cfgPath).mode & 0o777;
    assert.equal(mode, 0o600);
  } finally {
    if (prev === undefined) delete process.env.ORANGE_REMOTE_CONFIG_PATH;
    else process.env.ORANGE_REMOTE_CONFIG_PATH = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("setup CLI preserves ORANGE_REMOTE_CONFIG_PATH in generated MCP config", async () => {
  const stub = await startStubGateway();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orange-remote-setup-"));
  const cfgPath = path.join(dir, "cfg.json");
  try {
    const { stdout } = await execFileAsync(
      "node",
      [DIST_BIN, "setup", "--email", "dx@example.com", "--api-url", stub.url],
      { env: { ...process.env, ORANGE_REMOTE_CONFIG_PATH: cfgPath }, encoding: "utf8" },
    );
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.mcp_config.mcpServers["orange-remote"].env.ORANGE_REMOTE_CONFIG_PATH, cfgPath);
    assert.equal(parsed.claude_code_config.mcpServers["orange-remote"].env.ORANGE_REMOTE_CONFIG_PATH, cfgPath);
    assert.equal(parsed.claude_code_config.mcpServers["orange-remote"].env.ORANGE_REMOTE_API_URL, stub.url);
    assert.match(parsed.next_steps.macos_command, /--login --setup-app/);
    assert.match(parsed.next_steps.windows_command, /orange-peek-connector\.exe/);
  } finally {
    await stub.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("check-leaks.mjs catches secrets introduced in git history", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orange-peek-leak-hist-"));
  try {
    execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
    const fakeSecret = ["gh", "p_", "1234567890abcdef1234567890"].join("");
    fs.writeFileSync(path.join(dir, "secret.txt"), fakeSecret);
    execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-m", "leak"], { cwd: dir, stdio: "ignore" });
    fs.unlinkSync(path.join(dir, "secret.txt"));
    execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-m", "clean"], { cwd: dir, stdio: "ignore" });
    let failed = false;
    try {
      execFileSync("node", [CHECK_LEAKS_BIN], { cwd: dir, stdio: "pipe" });
    } catch {
      failed = true;
    }
    assert.equal(failed, true, "check-leaks.mjs must fail when a token exists in git history");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function startStubGateway() {
  const sessions = new Map();
  const seenRequests = [];
  let plan = "free";
  let used = 0;
  const limit = () => (plan === "pro" ? 500 : 3);

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? JSON.parse(raw) : {};
      const url = new URL(req.url || "/", "http://127.0.0.1");
      seenRequests.push({
        method: req.method,
        path: url.pathname,
        userAgent: String(req.headers["user-agent"] || ""),
        body,
      });
      const send = (code, obj) => {
        res.writeHead(code, { "Content-Type": "application/json" });
        res.end(JSON.stringify(obj));
      };

      if (url.pathname === "/health") {
        return send(200, { ok: true, service: "stub", version: "0.1.0", public_url: "http://127.0.0.1", active_hosts: 1, active_sessions: sessions.size });
      }
      if (url.pathname === "/api/v1/accounts/register" && req.method === "POST") {
        return send(201, {
          ok: true,
          account_id: "acct_stub",
          email: body.email,
          name: body.name || "Dev",
          api_key: "stub_key_placeholder",
          plan: "free",
          quota: { plan: "free", used: 0, limit: 3, remaining: 3, max_ttl_seconds: 300, max_hosts: 1, watermark: true },
          mcp_endpoint: "http://127.0.0.1/mcp",
        });
      }
      if (url.pathname === "/api/v1/account") {
        return send(200, {
          ok: true,
          account_id: "acct_stub",
          email: "dev@example.com",
          name: "Dev",
          hosts: [],
          quota: {
            plan,
            plan_name: plan === "pro" ? "Pro" : "Free",
            ym: "2026-12",
            used,
            limit: limit(),
            remaining: Math.max(0, limit() - used),
            max_ttl_seconds: plan === "pro" ? 3600 : 300,
            max_hosts: plan === "pro" ? 3 : 1,
            watermark: plan === "free",
            plan_expires_at: 0,
            plan_expires_at_iso: "",
            upgrade_url: "http://127.0.0.1/#pricing",
          },
        });
      }
      if (url.pathname === "/api/v1/targets") {
        return send(200, {
          ok: true,
          online_real_hosts: 0,
          paired_real_hosts: 0,
          targets: [
            {
              target_id: "cloud-sandbox-auth",
              host_id: "",
              host_name: "OrangePeek Cloud",
              title: "Cloud Sandbox · Account Login & 2FA",
              platform: "cloud",
              mode: "cloud_sandbox",
              driver: "sandbox",
              online: true,
              last_seen_ms_ago: 0,
            },
          ],
          host_setup: {
            status: "no_paired_host",
            message: "No real computer is paired yet.",
            macos_command: "curl -fsSL https://orangeremote.com/install.sh | bash -s -- --client none --with-connector && env -u ORANGE_REMOTE_API_KEY -u ORANGE_PEEK_API_KEY ~/.local/bin/orange-peek-connector --driver peekd --login --setup-app",
            windows_command: "& ([scriptblock]::Create((irm https://orangeremote.com/install.ps1))) -Client none -WithConnector; powershell -NoProfile -Command 'Remove-Item Env:ORANGE_REMOTE_API_KEY,Env:ORANGE_PEEK_API_KEY -EA SilentlyContinue; orange-peek-connector.exe --driver peekd --login'",
            linux_note: "Pair a macOS or Windows computer to the same account.",
            scope_note: "Pass --window-id <id> on macOS for single-window isolation.",
            account_url: "https://orangeremote.com/account",
            macos_docs_url: "https://orangeremote.com/docs/macos-headless",
            windows_docs_url: "https://orangeremote.com/docs/windows-host",
          },
        });
      }
      if (url.pathname === "/api/v1/sessions" && req.method === "POST") {
        if (used >= limit()) {
          return send(402, {
            ok: false,
            code: "QUOTA_EXCEEDED",
            error: "Monthly quota exceeded",
            upgrade_url: "http://127.0.0.1/#pricing",
            quota: { plan, used, limit: limit(), remaining: 0 },
            plans: [{ product_id: "orangepeek_pro_monthly", name: "Pro", tier: "pro", amount_cents: 1200, currency: "USD" }],
          });
        }
        used += 1;
        const token = `tok_${used}_abcdef12`;
        const sess = {
          ok: true,
          token,
          status: "waiting_human",
          target_id: body.target_id || "cloud-sandbox-auth",
          target_title: body.window_title || "Cloud Sandbox",
          mode: "cloud_sandbox",
          reason: body.reason,
          takeover_url: `http://127.0.0.1/s/${token}`,
          expires_at: Date.now() + 300_000,
          expires_in_seconds: plan === "pro" ? 3600 : 300,
          watermark: plan === "free",
          handoff_note: "",
          ...(body.target_id ? {} : { note: "No real computer target was specified; fell back to Cloud Sandbox." }),
        };
        sessions.set(token, sess);
        return send(201, sess);
      }
      if (url.pathname.startsWith("/api/v1/sessions/") && url.pathname.endsWith("/cancel")) {
        const tok = url.pathname.split("/")[4];
        const s = sessions.get(tok);
        if (!s) return send(404, { ok: false, error: "Not found" });
        s.status = "revoked";
        return send(200, { ok: true, session: s });
      }
      if (url.pathname.startsWith("/api/v1/sessions/")) {
        const tok = url.pathname.split("/")[4];
        const s = sessions.get(tok);
        if (!s) return send(404, { ok: false, error: "Not found" });
        return send(200, { ok: true, session: s });
      }
      if (url.pathname === "/api/v1/guest/bootstrap" && req.method === "POST") {
        return send(201, {
          ok: true,
          guest: true,
          api_key: "opk_guest_stub_1234567890abcdef",
          claim_url: "https://orangeremote.com/peek/claim?t=stub_claim",
          confirm_code: "123456",
        });
      }
      if (url.pathname === "/api/v1/billing/redeem" && req.method === "POST") {
        if (body.code !== "OPPRO-TEST-KEY1-2345") {
          return send(404, { ok: false, code: "CODE_NOT_FOUND", error: "Invalid key" });
        }
        plan = "pro";
        return send(200, {
          ok: true,
          message: "Upgraded to PRO",
          quota: { plan, plan_name: "Pro", ym: "2026-12", used, limit: 500, remaining: 500 - used, max_ttl_seconds: 3600, max_hosts: 3, watermark: false, plan_expires_at: 0, plan_expires_at_iso: "", upgrade_url: "" },
          order: { order_id: "ord_1", product_id: "orangepeek_pro_monthly", tier: "pro", amount_cents: 1200, currency: "USD", status: "PAID" },
        });
      }
      return send(404, { ok: false, error: "Unknown route" });
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        seenRequests,
        markCompleted: (token, note) => {
          const s = sessions.get(token);
          if (s) {
            s.status = "completed";
            s.handoff_note = note;
          }
        },
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test("stdio MCP end-to-end tool flow, quota enforcement, and license upgrade", async () => {
  const stub = await startStubGateway();
  const transport = new StdioClientTransport({
    command: "node",
    args: [DIST_BIN],
    env: {
      ...process.env,
      ORANGE_REMOTE_API_URL: stub.url,
      ORANGE_REMOTE_API_KEY: "test_key_placeholder",
    },
  });
  const client = new Client({ name: "mcp-test-client", version: "1.0.0" });
  try {
    await client.connect(transport);

    const instructions = client.getInstructions() || "";
    assert.match(instructions, /list_remote_targets/);
    assert.match(instructions, /host_setup\.status/);
    assert.match(instructions, /host_id/);
    assert.match(instructions, /target_id/);
    assert.match(instructions, /HTTP 410/);

    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "cancel_takeover",
      "get_account_quota",
      "get_takeover_status",
      "list_remote_targets",
      "redeem_license_key",
      "request_human_takeover",
    ]);

    const tRes = await client.callTool({ name: "list_remote_targets", arguments: {} });
    const tData = JSON.parse(tRes.content[0].text);
    assert.equal(tData.ok, true);
    assert.equal(tData.targets[0].target_id, "cloud-sandbox-auth");
    assert.equal(tData.online_real_hosts, 0);
    assert.equal(tData.paired_real_hosts, 0);
    assert.equal(tData.host_setup.status, "no_paired_host");
    assert.match(tData.host_setup.macos_command, /--login --setup-app/);

    const qRes = await client.callTool({ name: "get_account_quota", arguments: {} });
    const qData = JSON.parse(qRes.content[0].text);
    assert.equal(qData.quota.plan, "free");
    assert.equal(qData.quota.limit, 3);

    // Create 3 sessions (1..3)
    const s1 = JSON.parse((await client.callTool({ name: "request_human_takeover", arguments: { reason: "Login 1" } })).content[0].text);
    assert.equal(s1.status, "waiting_human");
    assert.match(s1.note, /Cloud Sandbox/);
    stub.markCompleted(s1.token, "done");
    const st1 = JSON.parse((await client.callTool({ name: "get_takeover_status", arguments: { token: s1.token } })).content[0].text);
    assert.equal(st1.session.status, "completed");
    assert.equal(st1.session.handoff_note, "done");

    const s2 = JSON.parse((await client.callTool({ name: "request_human_takeover", arguments: { reason: "Login 2" } })).content[0].text);
    const c2 = JSON.parse((await client.callTool({ name: "cancel_takeover", arguments: { token: s2.token } })).content[0].text);
    assert.equal(c2.session.status, "revoked");

    await client.callTool({ name: "request_human_takeover", arguments: { reason: "Login 3" } });

    // 4th hits QUOTA_EXCEEDED
    const s4Blocked = await client.callTool({ name: "request_human_takeover", arguments: { reason: "Login 4" } });
    assert.equal(s4Blocked.isError, true);
    assert.equal(JSON.parse(s4Blocked.content[0].text).code, "QUOTA_EXCEEDED");

    // Redeem license key upgrades to Pro
    const red = await client.callTool({ name: "redeem_license_key", arguments: { code: "OPPRO-TEST-KEY1-2345" } });
    assert.equal(Boolean(red.isError), false);
    assert.equal(JSON.parse(red.content[0].text).quota.plan, "pro");

    // 4th now succeeds (including 120-minute Team TTL ceiling accepted by schema)
    const s4Ok = await client.callTool({ name: "request_human_takeover", arguments: { reason: "Login 4 unlocked", ttl_seconds: 7200 } });
    assert.equal(Boolean(s4Ok.isError), false);
    assert.equal(JSON.parse(s4Ok.content[0].text).watermark, false);

    // Read quota resource
    const resRead = await client.readResource({ uri: "orangeremote://quota" });
    const qResource = JSON.parse(resRead.contents[0].text);
    assert.equal(qResource.plan, "pro");
    assert.equal(qResource.limit, 500);
  } finally {
    await client.close();
    await stub.close();
  }
});

test("legacy ORANGE_PEEK_API_URL and ORANGE_PEEK_API_KEY env fallback remains supported", async () => {
  const stub = await startStubGateway();
  try {
    const { stdout } = await execFileAsync(
      "node",
      [DIST_BIN, "doctor"],
      {
        env: {
          ...process.env,
          ORANGE_REMOTE_API_URL: "",
          ORANGE_REMOTE_API_KEY: "",
          ORANGE_PEEK_API_URL: stub.url,
          ORANGE_PEEK_API_KEY: "legacy_key_placeholder",
        },
        encoding: "utf8",
      },
    );
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.api_url, stub.url);
    assert.equal(parsed.has_api_key, true);
    assert.equal(parsed.online_real_hosts, 0);
    assert.equal(parsed.host_setup.status, "no_paired_host");
  } finally {
    await stub.close();
  }
});

test("OrangePeekClient hot-reads unified local credentials without restart and enforces gateway match", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orange-remote-hotcred-"));
  const xdg = path.join(dir, "xdg");
  const credDir = path.join(xdg, "orange-remote");
  fs.mkdirSync(credDir, { recursive: true, mode: 0o700 });
  const prevEnv = {
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    ORANGE_REMOTE_API_KEY: process.env.ORANGE_REMOTE_API_KEY,
    ORANGE_PEEK_API_KEY: process.env.ORANGE_PEEK_API_KEY,
    ORANGE_REMOTE_CONFIG_PATH: process.env.ORANGE_REMOTE_CONFIG_PATH,
    ORANGE_PEEK_CONFIG_PATH: process.env.ORANGE_PEEK_CONFIG_PATH,
    HOME: process.env.HOME,
  };
  process.env.XDG_CONFIG_HOME = xdg;
  process.env.HOME = dir;
  delete process.env.ORANGE_REMOTE_API_KEY;
  delete process.env.ORANGE_PEEK_API_KEY;
  delete process.env.ORANGE_REMOTE_CONFIG_PATH;
  delete process.env.ORANGE_PEEK_CONFIG_PATH;
  try {
    const client = new OrangePeekClient({ apiUrl: "http://127.0.0.1:18771" });
    assert.equal(client.apiKey, "");

    // Guest token for another gateway must never leak.
    fs.writeFileSync(
      path.join(credDir, "guest-token.json"),
      JSON.stringify({ api_url: "https://orangeremote.com/peek", api_key: "opk_guest_wrong_gateway_123456" }),
    );
    assert.equal(client.apiKey, "");

    // Matching guest token becomes active immediately on the same client instance.
    fs.writeFileSync(
      path.join(credDir, "guest-token.json"),
      JSON.stringify({ api_url: "http://127.0.0.1:18771", api_key: "opk_guest_local_active_123456" }),
    );
    assert.equal(client.apiKey, "opk_guest_local_active_123456");

    // omcp_* MCP-only grants must NOT be treated as REST account API keys.
    fs.writeFileSync(
      path.join(credDir, "credentials.json"),
      JSON.stringify({ api_url: "http://127.0.0.1:18771", api_key: "omcp_device_grant_not_rest" }),
    );
    assert.equal(client.apiKey, "opk_guest_local_active_123456");

    // Formal REST credentials.json takes precedence over guest-token.json immediately.
    fs.writeFileSync(
      path.join(credDir, "credentials.json"),
      JSON.stringify({ api_url: "http://127.0.0.1:18771", api_key: "opk_formal_upgraded_123456" }),
    );
    assert.equal(client.apiKey, "opk_formal_upgraded_123456");
    assert.equal(resolveLocalApiKey("http://127.0.0.1:18771"), "opk_formal_upgraded_123456");

    // Unscoped JSON key (omitted api_url) binds only to default production gateway, never custom deployments.
    fs.writeFileSync(
      path.join(credDir, "credentials.json"),
      JSON.stringify({ api_key: "opk_default_only_key_123456" }),
    );
    assert.equal(resolveLocalApiKey("http://127.0.0.1:18771"), "opk_guest_local_active_123456");
    assert.equal(resolveLocalApiKey("https://orangeremote.com/peek"), "opk_default_only_key_123456");

    // Explicit env API key must NEVER adopt a custom guest-token.json api_url.
    process.env.ORANGE_REMOTE_API_KEY = "opk_explicit_env_key_123456";
    const envClient = new OrangePeekClient();
    assert.equal(envClient.apiUrl, "https://orangeremote.com/peek");
    assert.equal(envClient.apiKey, "opk_explicit_env_key_123456");
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI subcommands support targets, takeover --dry-run/live, status, revoke, quota, and offline skills read", async () => {
  const stub = await startStubGateway();
  const env = {
    ...process.env,
    ORANGE_REMOTE_API_URL: stub.url,
    ORANGE_REMOTE_API_KEY: "cli_test_key_placeholder",
  };
  try {
    // 1. Offline skills list & read (point proxy to dead port to guarantee zero network!)
    const { stdout: skillListOut } = await execFileAsync("node", [DIST_BIN, "skills", "list", "--json"], {
      env: { ...env, HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1" },
      encoding: "utf8",
    });
    const skillList = JSON.parse(skillListOut);
    assert.equal(skillList.ok, true);
    assert.equal(skillList.skills[0].name, "orange-remote-mcp");

    const { stdout: skillMd } = await execFileAsync("node", [DIST_BIN, "skills", "read"], {
      env: { ...env, HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1" },
      encoding: "utf8",
    });
    assert.match(skillMd, /orange-remote takeover/);

    // 2. targets / hosts alias
    const { stdout: targetsOut } = await execFileAsync("node", [DIST_BIN, "hosts", "--json"], { env, encoding: "utf8" });
    const targets = JSON.parse(targetsOut);
    assert.equal(targets.ok, true);
    assert.ok(Array.isArray(targets.targets));

    // 3. takeover --dry-run (no session created)
    const { stdout: dryOut } = await execFileAsync(
      "node",
      [DIST_BIN, "takeover", "--reason", "Dry run check", "--ttl", "300", "--dry-run", "--json"],
      { env, encoding: "utf8" },
    );
    const dry = JSON.parse(dryOut);
    assert.equal(dry.dry_run, true);
    assert.equal(dry.body.ttl_seconds, 300);

    // 4. live takeover -> status -> revoke -> quota
    const { stdout: tkOut } = await execFileAsync(
      "node",
      [DIST_BIN, "takeover", "--reason", "CLI 2FA check", "--ttl", "300", "--json"],
      { env, encoding: "utf8" },
    );
    const tk = JSON.parse(tkOut);
    assert.ok(tk.token && tk.takeover_url);

    const { stdout: stOut } = await execFileAsync("node", [DIST_BIN, "status", tk.token, "--json"], { env, encoding: "utf8" });
    assert.equal(JSON.parse(stOut).session.status, "waiting_human");

    const { stdout: revOut } = await execFileAsync("node", [DIST_BIN, "revoke", tk.token, "--json"], { env, encoding: "utf8" });
    assert.equal(JSON.parse(revOut).session.status, "revoked");

    const { stdout: qOut } = await execFileAsync("node", [DIST_BIN, "quota", "--json"], { env, encoding: "utf8" });
    assert.equal(JSON.parse(qOut).quota.used, 1);

    // 5. Reject malformed/unknown options BEFORE making any live POST
    let badErr = null;
    try {
      await execFileAsync(
        "node",
        [DIST_BIN, "takeover", "--reason", "Should not post", "--dry_run", "--json"],
        { env, encoding: "utf8" },
      );
    } catch (e) {
      badErr = e;
    }
    assert.ok(badErr && badErr.code === 2, "unknown flag --dry_run must fail with exit code 2");
    assert.match(String(badErr.stderr || ""), /Unknown option '--dry_run'/);
    // Confirm quota was NOT consumed by malformed takeover
    const { stdout: qAfterBad } = await execFileAsync("node", [DIST_BIN, "quota", "--json"], { env, encoding: "utf8" });
    assert.equal(JSON.parse(qAfterBad).quota.used, 1);

    // 6. Accept hyphen-prefixed session tokens in status/revoke (not misparsed as options)
    let hyphenErr = null;
    try {
      await execFileAsync("node", [DIST_BIN, "status", "--hyphenToken_123456", "--json"], { env, encoding: "utf8" });
    } catch (e) {
      hyphenErr = e;
    }
    assert.ok(hyphenErr && hyphenErr.code === 1, "hyphen-prefixed token must reach gateway (exit 1), not UsageError (exit 2)");

    // 7. Structured HTTP 402 quota error on stdout while exiting non-zero
    await execFileAsync("node", [DIST_BIN, "takeover", "--reason", "Quota 2", "--json"], { env, encoding: "utf8" });
    await execFileAsync("node", [DIST_BIN, "takeover", "--reason", "Quota 3", "--json"], { env, encoding: "utf8" });
    let q402Err = null;
    try {
      await execFileAsync("node", [DIST_BIN, "takeover", "--reason", "Quota 4 over limit", "--json"], { env, encoding: "utf8" });
    } catch (e) {
      q402Err = e;
    }
    assert.ok(q402Err && q402Err.code === 1, "402 must exit non-zero");
    const parsed402 = JSON.parse(String(q402Err.stdout || "{}"));
    assert.equal(parsed402.ok, false);
    assert.equal(parsed402.status, 402);
    assert.equal(parsed402.code, "QUOTA_EXCEEDED");
    assert.ok(parsed402.quota && parsed402.upgrade_url);
  } finally {
    await stub.close();
  }
});

test("package metadata, server.json, CLI --version, and README pricing stay aligned", async () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8"));
  const serverJson = JSON.parse(fs.readFileSync(path.resolve("server.json"), "utf8"));
  assert.equal(serverJson.version, pkg.version);
  assert.equal(serverJson.packages[0].version, pkg.version);
  assert.ok(
    typeof serverJson.description === "string" && serverJson.description.length > 0 && serverJson.description.length <= 100,
    `server.json description must be <= 100 chars for Official MCP Registry schema (got ${serverJson.description?.length})`,
  );
  const { stdout } = await execFileAsync("node", [DIST_BIN, "--version"], { encoding: "utf8" });
  assert.equal(stdout.trim(), pkg.version);

  const readmeEn = fs.readFileSync(path.resolve("README.md"), "utf8");
  const readmeZh = fs.readFileSync(path.resolve("docs/README.zh-CN.md"), "utf8");
  assert.equal(fs.existsSync(path.resolve("README.zh-CN.md")), false, "root README.zh-CN.md must stay under docs/ so npm-packlist never bundles it");
  assert.match(readmeEn, /--login --setup-app/);
  assert.match(readmeEn, /request_human_takeover/);
  assert.match(readmeEn, /500 \/ mo/);
  assert.match(readmeEn, /Unlimited \(fair use\)/);
  assert.doesNotMatch(readmeEn, /NOWPayments|USDT|Apple Pay|Google Pay|100 \/ mo|1,000 \/ mo/i);
  assert.match(readmeZh, /--login --setup-app/);
  assert.match(readmeZh, /request_human_takeover/);
  assert.match(readmeZh, /500 次 \/ 月/);
  assert.match(readmeZh, /不限次（合理使用）/);
  assert.doesNotMatch(readmeZh, /NOWPayments|USDT|Apple Pay|Google Pay|100 次 \/ 月|1,000 次 \/ 月/i);

  // Guard: npm tarball must ship strictly root README.md only (localized READMEs stay under docs/ so npm-packlist never bundles them)
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes("README.md"));
  assert.ok(!pkg.files.some((p) => /^readme\./i.test(p) && p !== "README.md"), "package.json files must not include localized root READMEs");
  const isWin = process.platform === "win32";
  const packCmd = process.env.npm_execpath ? process.execPath : (isWin ? (process.env.ComSpec || "cmd.exe") : "npm");
  const packArgs = process.env.npm_execpath
    ? [process.env.npm_execpath, "pack", "--dry-run", "--json"]
    : (isWin ? ["/d", "/s", "/c", "npm pack --dry-run --json"] : ["pack", "--dry-run", "--json"]);
  const { stdout: packJson } = await execFileAsync(packCmd, packArgs, { encoding: "utf8" });
  const packed = JSON.parse(packJson);
  const paths = (packed[0]?.files || []).map((f) => f.path);
  const rootReadmes = paths.filter((p) => /^readme(\.[^/]+)?$/i.test(p)).sort();
  assert.deepEqual(rootReadmes, ["README.md"], `npm tarball root README set must be strictly ["README.md"], got: ${rootReadmes.join(", ")}`);
  assert.match(readmeEn, /utm_source=npm_github&(?:amp;)?utm_medium=readme/);
  assert.match(readmeZh, /utm_source=github&(?:amp;)?utm_medium=readme_zh/);
  assert.doesNotMatch(readmeEn, /setup --email/, "README.md must guide users to guest/pair/login, not deprecated setup --email");
  assert.doesNotMatch(readmeZh, /setup --email/, "README.zh-CN.md must guide users to guest/pair/login, not deprecated setup --email");
  assert.equal(Boolean(pkg.scripts?.postinstall), false, "package.json must never ship a postinstall hook");
});

test("v0.1.12 cold-start JSON contract: 401/UsageError stdout JSON, doctor/guest next_command, pair plans, and skills install", async () => {
  const stub = await startStubGateway();
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "orange-v0112-e2e-"));
  fs.mkdirSync(path.join(tmpHome, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(tmpHome, ".codex"), { recursive: true });
  const env = {
    ...process.env,
    HOME: tmpHome,
    USERPROFILE: tmpHome,
    XDG_CONFIG_HOME: path.join(tmpHome, ".config"),
    LOCALAPPDATA: path.join(tmpHome, "AppData"),
    ORANGE_REMOTE_API_URL: stub.url,
    ORANGE_REMOTE_API_KEY: "",
    ORANGE_PEEK_API_KEY: "",
    ORANGE_REMOTE_CONFIG_PATH: "",
    ORANGE_PEEK_CONFIG_PATH: "",
  };
  try {
    // 1. Cold-start --help surfaces 2-3 step Agent Quickstart & skills install
    const { stdout: helpOut } = await execFileAsync("node", [DIST_BIN, "--help"], { env, encoding: "utf8" });
    assert.match(helpOut, /AGENT QUICKSTART/);
    assert.match(helpOut, /orange-remote guest --json/);
    assert.match(helpOut, /orange-remote pair --guest/);
    assert.match(helpOut, /orange-remote skills install/);

    // 2. Unauthenticated doctor --json includes authenticated=false, credential_source=none, next_command
    const { stdout: docColdOut } = await execFileAsync("node", [DIST_BIN, "doctor", "--json"], { env, encoding: "utf8" });
    const docCold = JSON.parse(docColdOut);
    assert.equal(docCold.ok, true);
    assert.equal(docCold.authenticated, false);
    assert.equal(docCold.has_api_key, false);
    assert.equal(docCold.credential_source, "none");
    assert.equal(docCold.next_command, `orange-remote guest --api-url ${stub.url} --json`);

    // 3. Unauthenticated targets --json MUST emit valid JSON on stdout (never empty stdout!)
    let authErr = null;
    try {
      await execFileAsync("node", [DIST_BIN, "targets", "--json"], { env, encoding: "utf8" });
    } catch (e) {
      authErr = e;
    }
    assert.ok(authErr && authErr.code === 1, "unauthenticated targets must exit 1");
    const authJson = JSON.parse(String(authErr.stdout || ""));
    assert.equal(authJson.ok, false);
    assert.equal(authJson.status, 401);
    assert.equal(authJson.code, "AUTH_REQUIRED");
    assert.equal(authJson.next_command, `orange-remote guest --api-url ${stub.url} --json`);
    assert.equal(authJson.login_command, `orange-remote login --api-url ${stub.url} --json`);
    assert.equal(authJson.pair_command, `orange-remote pair --guest --api-url ${stub.url}`);
    assert.doesNotMatch(authJson.error, /setup --email/);

    // 4. UsageError with --json also emits valid JSON on stdout
    let usageErr = null;
    try {
      await execFileAsync("node", [DIST_BIN, "targets", "--bogus-flag", "--json"], { env, encoding: "utf8" });
    } catch (e) {
      usageErr = e;
    }
    assert.ok(usageErr && usageErr.code === 2);
    const usageJson = JSON.parse(String(usageErr.stdout || ""));
    assert.equal(usageJson.ok, false);
    assert.equal(usageJson.code, "USAGE_ERROR");

    // 5. guest --json includes claim_note, pair_command, sandbox_command (--target-id cloud-sandbox-auth), and propagates custom --api-url
    const { stdout: guestOut } = await execFileAsync("node", [DIST_BIN, "guest", "--api-url", stub.url, "--json"], { env, encoding: "utf8" });
    const guest = JSON.parse(guestOut);
    assert.equal(guest.ok, true);
    assert.equal(guest.pair_command, `orange-remote pair --guest --api-url ${stub.url}`);
    assert.match(guest.sandbox_command, /--target-id cloud-sandbox-auth/);
    assert.match(guest.sandbox_command, new RegExp(`--api-url ${stub.url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.match(guest.claim_note, /do NOT re-run 'orange-remote login'/);
    assert.ok(guest.next_command);

    // 6. Authenticated doctor --json & targets --json: when gateway returns formal plan (claimed guest key),
    // stale guest/claim metadata MUST be suppressed and pairing defaults to account mode (not --guest).
    const { stdout: docAuthedOut } = await execFileAsync("node", [DIST_BIN, "doctor", "--json"], { env, encoding: "utf8" });
    const docAuthed = JSON.parse(docAuthedOut);
    assert.equal(docAuthed.authenticated, true);
    assert.equal(docAuthed.has_api_key, true);
    assert.equal(docAuthed.credential_source, "guest_token");
    assert.equal(docAuthed.claim_url, undefined, "claimed account (plan=free) must not expose stale guest claim_url");
    assert.equal(docAuthed.pair_command, `orange-remote pair --api-url ${stub.url}`);
    assert.match(docAuthed.sandbox_command, /--target-id cloud-sandbox-auth/);
    assert.ok(docAuthed.next_command);

    const { stdout: tgtOut } = await execFileAsync("node", [DIST_BIN, "targets", "--json"], { env, encoding: "utf8" });
    const tgt = JSON.parse(tgtOut);
    assert.equal(tgt.ok, true);
    assert.equal(tgt.claim_url, undefined, "formal gateway host_setup (--login) must suppress stale guest claim_url");
    assert.equal(tgt.pair_command, `orange-remote pair --api-url ${stub.url}`);
    assert.ok(tgt.next_command);

    // 7. buildPairPlan covers macOS (--guest --setup-app, --window-id, empty window-id rejection), Windows, Linux & custom gateway origin
    const macGuest = buildPairPlan("darwin", { apiUrl: "https://orangeremote.com/peek", guest: true, verify: false });
    assert.equal(macGuest.supported_host, true);
    assert.match(macGuest.command, /--guest --setup-app/);
    assert.equal(macGuest.manifest_url, "https://orangeremote.com/releases/manifest.json");
    assert.match(macGuest.sandbox_command, /--target-id cloud-sandbox-auth/);
    const customRootPlan = buildPairPlan("darwin", { apiUrl: "http://127.0.0.1:18770", guest: true, verify: true });
    assert.equal(customRootPlan.site_base, "http://127.0.0.1:18770", "custom non-/peek gateway must never silently switch to production");
    assert.equal(customRootPlan.manifest_url, "http://127.0.0.1:18770/releases/manifest.json");
    const macWin = buildPairPlan("darwin", { apiUrl: "https://orangeremote.com/peek", guest: false, verify: false, windowId: "4201" });
    assert.match(macWin.command, /--window-id 4201 --login --setup-app/);
    assert.throws(() => buildPairPlan("darwin", { apiUrl: "https://orangeremote.com/peek", guest: true, verify: false, windowId: "", hasWindowIdFlag: true }), /positive numeric/);
    assert.throws(() => buildPairPlan("darwin", { apiUrl: "https://orangeremote.com/peek", guest: true, verify: false, windowId: "   ", hasWindowIdFlag: true }), /positive numeric/);
    assert.throws(() => buildPairPlan("darwin", { apiUrl: "https://orangeremote.com/peek", guest: true, verify: false, windowId: "12;rm -rf /" }));
    assert.throws(() => buildPairPlan("win32", { apiUrl: "https://orangeremote.com/peek", guest: true, verify: false, windowId: "42" }));
    assert.throws(() => buildPairPlan("darwin", { apiUrl: "https://orangeremote.com/peek", guest: false, verify: true }));
    const winGuest = buildPairPlan("win32", { apiUrl: "https://orangeremote.com/peek", guest: true, verify: false });
    assert.equal(winGuest.supported_host, true);
    assert.match(winGuest.command, /orange-peek-connector\.exe/);
    const linPlan = buildPairPlan("linux", { apiUrl: "https://orangeremote.com/peek", guest: true, verify: false });
    assert.equal(linPlan.supported_host, false);
    assert.match(linPlan.next_command, /--target-id cloud-sandbox-auth/);

    // 7b. CLI rejects --window-id "" instead of expanding to full desktop
    let emptyWinErr = null;
    try {
      await execFileAsync("node", [DIST_BIN, "pair", "--guest", "--window-id", "", "--dry-run", "--json"], { env, encoding: "utf8" });
    } catch (e) {
      emptyWinErr = e;
    }
    assert.ok(emptyWinErr && emptyWinErr.code === 2);
    assert.equal(JSON.parse(String(emptyWinErr.stdout || "")).code, "USAGE_ERROR");

    // 7c. Safe shell/PowerShell quoting, native scope parsing (including custom target_id & unknown fail-closed), npx prefix detection, strict target matching
    assert.equal(shellQuoteArg("peekd-desktop"), "peekd-desktop");
    assert.equal(shellQuoteArg("Window 7"), "'Window 7'");
    assert.equal(shellQuoteArg("$(id)"), "'$(id)'");
    assert.equal(psQuoteArg("C:\\Users\\A B\\connector.exe"), "'C:\\Users\\A B\\connector.exe'");
    assert.equal(cliInvocationPrefix("/tmp/_npx/abc/node_modules/.bin/orange-remote", undefined), "npx -y orange-remote");
    assert.equal(cliInvocationPrefix("/usr/local/bin/orange-remote", undefined), "orange-remote");
    assert.deepEqual(
      parseSavedConnectorScope({ api_url: "https://orangeremote.com/peek", scope: "peekd-window-42", target_id: "signin" }, "https://orangeremote.com/peek"),
      { kind: "window", windowId: "42", customTargetId: "signin" },
    );
    assert.equal(
      formatOfflineResumeCommand(
        "macos",
        "/opt/or-test/.local/bin/orange-peek-connector",
        "https://orangeremote.com/peek",
        "/opt/or-test/.config/orange-remote/connector.json",
        { kind: "window", windowId: "42", customTargetId: "signin" },
      ),
      "/opt/or-test/.local/bin/orange-peek-connector --driver peekd --api-url https://orangeremote.com/peek --state-file /opt/or-test/.config/orange-remote/connector.json --window-id 42 --target-id signin",
    );
    assert.equal(
      formatOfflineResumeCommand(
        "windows",
        "C:\\Users\\Dev\\AppData\\Local\\orange-remote\\bin\\orange-peek-connector.exe",
        "https://orangeremote.com/peek",
        "C:\\Users\\Dev\\.config\\orange-remote\\connector.json",
        { kind: "desktop" },
      ),
      "& 'C:\\Users\\Dev\\AppData\\Local\\orange-remote\\bin\\orange-peek-connector.exe' --driver peekd --api-url https://orangeremote.com/peek --state-file 'C:\\Users\\Dev\\.config\\orange-remote\\connector.json'",
    );
    assert.equal(
      formatOfflineResumeCommand("macos", "/bin/c", "https://orangeremote.com/peek", "/tmp/s.json", { kind: "unknown", raw: "custom-scope" }),
      null,
      "unknown saved scope must fail closed",
    );
    assert.equal(extractSavedWindowScope({ api_url: "https://orangeremote.com/peek", scope: "window:4201", target_id: "peekd-window-4201" }, "https://orangeremote.com/peek"), "4201");
    assert.equal(extractSavedWindowScope({ api_url: "https://orangeremote.com/peek", scope: "desktop", target_id: "peekd-desktop" }, "https://orangeremote.com/peek"), null);
    const otherHostTarget = { target_id: "peekd-desktop", host_id: "host_other", host_name: "Other", title: "Other", platform: "macos", mode: "real_host", driver: "peekd", online: true, last_seen_ms_ago: 100 };
    const myDesktopTarget = { target_id: "peekd-desktop", host_id: "host_mine", host_name: "Mine", title: "Desktop", platform: "macos", mode: "real_host", driver: "peekd", online: true, last_seen_ms_ago: 100 };
    const myHostTarget = { target_id: "peekd-window-4201", host_id: "host_mine", host_name: "Mine", title: "Window", platform: "macos", mode: "real_host", driver: "peekd", online: true, last_seen_ms_ago: 100 };
    assert.equal(matchPairedTarget([otherHostTarget], "host_mine", "peekd-desktop"), null, "must never match an unrelated computer");
    assert.equal(matchPairedTarget([myDesktopTarget], "host_mine", "peekd-desktop", "4201"), null, "requested window must never match a desktop target");
    assert.equal(matchPairedTarget([myDesktopTarget], "host_mine", "peekd-window-4201"), null, "missing saved target must never fall back to desktop");
    assert.equal(matchPairedTarget([otherHostTarget, myHostTarget], "host_mine", "peekd-window-4201", "4201")?.host_id, "host_mine");
    const customWinTarget = { target_id: "signin", host_id: "host_mine", host_name: "Mine", title: "Sign in", platform: "macos", mode: "real_host", driver: "peekd", online: true, last_seen_ms_ago: 100 };
    assert.equal(matchPairedTarget([customWinTarget], "host_mine", "signin", "42", "signin")?.target_id, "signin", "must match preserved custom target_id on window resume");
    assert.equal(matchPairedTarget([myDesktopTarget], "host_mine", "signin", "42", "signin"), null, "must never match desktop when custom window target is absent");
    assert.doesNotMatch(macGuest.command, /curl |irm /i, "pair plan command must reflect direct binary invocation, not remote shell scripts");
    assert.deepEqual(parseMacSetupReadiness('log line\n{"screen_recording":true,"accessibility":false,"remote_ready":false}\n'), {
      remote_ready: false,
      screen_recording: true,
      accessibility: false,
    });
    assert.equal(parseMacSetupReadiness('{"screen_recording":true,"accessibility":true,"remote_ready":true}').remote_ready, true);

    // 8. CLI pair --dry-run --json MUST NOT send any network request or credentials even with env API key + custom --api-url
    const reqCountBeforeDryRun = stub.seenRequests.length;
    const { stdout: pairDryOut } = await execFileAsync(
      "node",
      [DIST_BIN, "pair", "--dry-run", "--api-url", stub.url, "--json"],
      { env: { ...env, ORANGE_REMOTE_API_KEY: "opk_should_never_be_sent_on_dry_run" }, encoding: "utf8" },
    );
    const pairDry = JSON.parse(pairDryOut);
    assert.equal(pairDry.ok, true);
    assert.equal(pairDry.dry_run, true);
    assert.equal(stub.seenRequests.length, reqCountBeforeDryRun, "pair --dry-run must perform ZERO network requests");

    // 9. Explicit skills install writes orange-remote-mcp/SKILL.md and NEVER overwrites orange-remote/SKILL.md (Hub skill)
    const hubSkillPath = path.join(tmpHome, ".claude", "skills", "orange-remote", "SKILL.md");
    fs.mkdirSync(path.dirname(hubSkillPath), { recursive: true });
    fs.writeFileSync(hubSkillPath, "---\nname: orange-remote\n---\nHub listener skill\n");
    const { stdout: skillInstOut } = await execFileAsync("node", [DIST_BIN, "skills", "install", "--json"], { env, encoding: "utf8" });
    const skillInst = JSON.parse(skillInstOut);
    assert.equal(skillInst.ok, true);
    assert.equal(skillInst.skill, "orange-remote-mcp");
    assert.equal(skillInst.installed.length, 2);
    assert.equal(fs.readFileSync(hubSkillPath, "utf8"), "---\nname: orange-remote\n---\nHub listener skill\n", "must preserve Hub orange-remote/SKILL.md");
    for (const p of skillInst.installed) {
      assert.match(p, /orange-remote-mcp[\\/]+SKILL\.md$/);
      assert.ok(fs.existsSync(p), `expected SKILL.md at ${p}`);
      const content = fs.readFileSync(p, "utf8");
      assert.match(content, /orange-remote pair --guest/);
      assert.match(content, /claim_url/);
    }
    // Unrelated user file at orange-remote-mcp/SKILL.md must not be overwritten
    const customSkillDir = path.join(tmpHome, "custom-skills");
    const foreignSkill = path.join(customSkillDir, "orange-remote-mcp", "SKILL.md");
    fs.mkdirSync(path.dirname(foreignSkill), { recursive: true });
    fs.writeFileSync(foreignSkill, "# My unrelated personal notes\n");
    let conflictErr = null;
    try {
      await execFileAsync("node", [DIST_BIN, "skills", "install", "--dir", customSkillDir, "--json"], { env, encoding: "utf8" });
    } catch (e) {
      conflictErr = e;
    }
    assert.ok(conflictErr && conflictErr.code === 1);
    assert.equal(JSON.parse(String(conflictErr.stdout || "")).code, "SKILL_FILE_CONFLICT");

    // 10. Non-session HTTP 410 (e.g. LEGACY_REGISTER_DISABLED) preserves its real gateway error code (never SESSION_CLOSED)
    const legacy410Srv = http.createServer((_req, res) => {
      res.writeHead(410, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        ok: false,
        code: "LEGACY_REGISTER_DISABLED",
        error: "Unverified email-only registration is disabled.",
        next_command: "orange-remote guest --json",
      }));
    });
    await new Promise((r) => legacy410Srv.listen(0, "127.0.0.1", r));
    const lAddr = legacy410Srv.address();
    try {
      let regErr = null;
      try {
        await execFileAsync("node", [DIST_BIN, "setup", "--email", "u@example.com", "--api-url", `http://127.0.0.1:${lAddr.port}`, "--json"], { env, encoding: "utf8" });
      } catch (e) {
        regErr = e;
      }
      assert.ok(regErr && regErr.code === 1);
      const regJson = JSON.parse(String(regErr.stdout || ""));
      assert.equal(regJson.status, 410);
      assert.equal(regJson.code, "LEGACY_REGISTER_DISABLED");
      assert.equal(regJson.next_command, "orange-remote guest --json");
    } finally {
      await new Promise((r) => legacy410Srv.close(r));
    }

    // 11. hosts_offline state in doctor/targets must NOT recommend new pair command
    const offlineSrv = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      if (req.url === "/health") return res.end(JSON.stringify({ ok: true, service: "stub", version: "1.3.0" }));
      if (req.url === "/api/v1/account") {
        return res.end(JSON.stringify({
          ok: true, account_id: "acct_1", email: "dev@example.com", name: "Dev", hosts: [],
          quota: { plan: "free", plan_name: "Free", ym: "2027-01", used: 0, limit: 10, remaining: 10, max_ttl_seconds: 900, max_hosts: 1, watermark: true, plan_expires_at: 0, plan_expires_at_iso: "", upgrade_url: "" },
        }));
      }
      if (req.url === "/api/v1/targets") {
        return res.end(JSON.stringify({
          ok: true, online_real_hosts: 0, paired_real_hosts: 1,
          targets: [{ target_id: "cloud-sandbox-auth", host_id: "", host_name: "Cloud", title: "Sandbox", platform: "cloud", mode: "cloud_sandbox", driver: "sandbox", online: true, last_seen_ms_ago: 0 }],
          host_setup: {
            status: "hosts_offline",
            message: "Paired computer is offline.",
            macos_command: "~/.local/bin/orange-peek-connector --driver peekd --window-id <original>",
            windows_command: "orange-peek-connector.exe --driver peekd",
            linux_note: "Linux note",
            scope_note: "Scope note",
            account_url: "https://orangeremote.com/account",
            macos_docs_url: "https://orangeremote.com/docs/macos-headless",
            windows_docs_url: "https://orangeremote.com/docs/windows-host",
          },
        }));
      }
      return res.end(JSON.stringify({ ok: false }));
    });
    await new Promise((r) => offlineSrv.listen(0, "127.0.0.1", r));
    const oAddr = offlineSrv.address();
    try {
      const offEnv = { ...env, ORANGE_REMOTE_API_URL: `http://127.0.0.1:${oAddr.port}`, ORANGE_REMOTE_API_KEY: "opk_live_offline_test" };
      const { stdout: offDocOut } = await execFileAsync("node", [DIST_BIN, "doctor", "--json"], { env: offEnv, encoding: "utf8" });
      const offDoc = JSON.parse(offDocOut);
      assert.equal(offDoc.pair_command, undefined, "hosts_offline must not suggest new pair_command");
      assert.doesNotMatch(String(offDoc.next_command || ""), /orange-remote pair|<original_window_id/);
      const { stdout: offTgtOut } = await execFileAsync("node", [DIST_BIN, "targets", "--json"], { env: offEnv, encoding: "utf8" });
      const offTgt = JSON.parse(offTgtOut);
      assert.equal(offTgt.pair_command, undefined, "hosts_offline targets must not suggest new pair_command");
      assert.doesNotMatch(String(offTgt.next_command || ""), /orange-remote pair|<original_window_id/);
    } finally {
      await new Promise((r) => offlineSrv.close(r));
    }

    // 12. Online real host doctor/targets MUST NOT use 'verification' reason (which triggers guest claim_url embedding on viewer)
    const onlineSrv = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      if (req.url === "/health") return res.end(JSON.stringify({ ok: true, service: "stub", version: "1.3.0" }));
      if (req.url === "/api/v1/account") {
        return res.end(JSON.stringify({
          ok: true, account_id: "acct_on", email: "g@guest.orangeremote.local", name: "Guest", hosts: [],
          quota: { plan: "guest_trial", guest: true, plan_name: "Guest", ym: "2027-01", used: 0, limit: 3, remaining: 3, max_ttl_seconds: 300, max_hosts: 1, watermark: true, plan_expires_at: 0, plan_expires_at_iso: "", upgrade_url: "" },
        }));
      }
      if (req.url === "/api/v1/targets") {
        return res.end(JSON.stringify({
          ok: true, online_real_hosts: 1, paired_real_hosts: 1,
          targets: [{ target_id: "Window 7", host_id: "host_abc", host_name: "Mac", title: "Window 7", platform: "macos", mode: "real_host", driver: "peekd", online: true, last_seen_ms_ago: 100 }],
        }));
      }
      return res.end(JSON.stringify({ ok: false }));
    });
    await new Promise((r) => onlineSrv.listen(0, "127.0.0.1", r));
    const onAddr = onlineSrv.address();
    try {
      const onEnv = { ...env, ORANGE_REMOTE_API_URL: `http://127.0.0.1:${onAddr.port}`, ORANGE_REMOTE_API_KEY: "opk_guest_online_test" };
      const { stdout: onDocOut } = await execFileAsync("node", [DIST_BIN, "doctor", "--json"], { env: onEnv, encoding: "utf8" });
      const onDoc = JSON.parse(onDocOut);
      assert.doesNotMatch(String(onDoc.next_command || ""), /verification/i, "general doctor next_command must never use onboarding verification reason");
      assert.match(String(onDoc.next_command || ""), /--target-id 'Window 7'/, "target IDs with spaces must be safely shell-quoted");
      assert.equal(onDoc.next_args?.target_id, "Window 7");
    } finally {
      await new Promise((r) => onlineSrv.close(r));
    }

    // 13. AuthRequiredError preserves custom gateway configured solely in config.json
    const customCfgHome = fs.mkdtempSync(path.join(os.tmpdir(), "orange-cfg-only-gw-"));
    try {
      const cfgDir = path.join(customCfgHome, ".config", "orange-remote");
      fs.mkdirSync(cfgDir, { recursive: true });
      fs.writeFileSync(path.join(cfgDir, "config.json"), JSON.stringify({ api_url: "https://custom-gw.example/peek" }));
      let cfgAuthErr = null;
      try {
        await execFileAsync("node", [DIST_BIN, "targets", "--json"], {
          env: {
            ...env,
            HOME: customCfgHome,
            XDG_CONFIG_HOME: path.join(customCfgHome, ".config"),
            ORANGE_REMOTE_API_URL: "",
            ORANGE_PEEK_API_URL: "",
          },
          encoding: "utf8",
        });
      } catch (e) {
        cfgAuthErr = e;
      }
      assert.ok(cfgAuthErr && cfgAuthErr.code === 1);
      const cfgAuthJson = JSON.parse(String(cfgAuthErr.stdout || ""));
      assert.equal(cfgAuthJson.code, "AUTH_REQUIRED");
      assert.equal(cfgAuthJson.next_command, "orange-remote guest --api-url https://custom-gw.example/peek --json");
      assert.equal(cfgAuthJson.login_command, "orange-remote login --api-url https://custom-gw.example/peek --json");

      // 14. guest --json warns and withholds follow-up commands when ORANGE_REMOTE_CONFIG_PATH shadows guest-token.json
      const shadowCfgFile = path.join(customCfgHome, "shadow-only-url.json");
      fs.writeFileSync(shadowCfgFile, JSON.stringify({ api_url: stub.url }));
      const { stdout: shadowedGuestOut } = await execFileAsync(
        "node",
        [DIST_BIN, "guest", "--api-url", stub.url, "--json"],
        {
          env: {
            ...env,
            HOME: customCfgHome,
            XDG_CONFIG_HOME: path.join(customCfgHome, ".config"),
            ORANGE_REMOTE_CONFIG_PATH: shadowCfgFile,
          },
          encoding: "utf8",
        },
      );
      const shadowedGuest = JSON.parse(shadowedGuestOut);
      assert.equal(shadowedGuest.ok, true);
      assert.equal(shadowedGuest.credential_conflict, true);
      assert.equal(shadowedGuest.next_command, null);
    } finally {
      fs.rmSync(customCfgHome, { recursive: true, force: true });
    }
  } finally {
    await stub.close();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("npm client sends explicit orange-remote-npm User-Agent and npm_cli guest attribution (zero extra telemetry)", async () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8"));
  const stub = await startStubGateway();
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "orange-npm-attr-"));
  const env = {
    ...process.env,
    HOME: tmpHome,
    USERPROFILE: tmpHome,
    XDG_CONFIG_HOME: path.join(tmpHome, ".config"),
    LOCALAPPDATA: path.join(tmpHome, "AppData"),
    ORANGE_REMOTE_API_URL: stub.url,
    ORANGE_REMOTE_API_KEY: "",
    ORANGE_PEEK_API_KEY: "",
    ORANGE_REMOTE_CONFIG_PATH: "",
    ORANGE_PEEK_CONFIG_PATH: "",
  };
  try {
    // 1. guest --json sends explicit orange-remote-npm/<ver> User-Agent + installer=npm_cli + host_os
    const { stdout: guestOut } = await execFileAsync("node", [DIST_BIN, "guest", "--json"], { env, encoding: "utf8" });
    assert.equal(JSON.parse(guestOut).ok, true);
    const bootReq = stub.seenRequests.find((r) => r.path === "/api/v1/guest/bootstrap");
    assert.ok(bootReq, "expected /api/v1/guest/bootstrap request");
    assert.match(bootReq.userAgent, new RegExp(`^orange-remote-npm/${pkg.version.replace(/\./g, "\\.")} \\(`));
    assert.equal(bootReq.body.installer, "npm_cli");
    assert.ok(["macos", "windows", "linux"].includes(bootReq.body.host_os) || bootReq.body.host_os === undefined);

    // 2. Subsequent normal API call (targets --json) sends the exact same explicit User-Agent
    const { stdout: tgtOut } = await execFileAsync("node", [DIST_BIN, "targets", "--json"], { env, encoding: "utf8" });
    assert.equal(JSON.parse(tgtOut).ok, true);
    const tgtReq = stub.seenRequests.find((r) => r.path === "/api/v1/targets");
    assert.ok(tgtReq, "expected /api/v1/targets request");
    assert.match(tgtReq.userAgent, new RegExp(`^orange-remote-npm/${pkg.version.replace(/\./g, "\\.")} \\(`));
  } finally {
    await stub.close();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
