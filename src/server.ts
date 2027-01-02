import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { OrangePeekClient } from "./client.js";
import { OrangePeekError, QuotaExceededError, SERVER_NAME, SERVER_VERSION } from "./protocol.js";

export { SERVER_NAME, SERVER_VERSION };
export const SERVER_INSTRUCTIONS = [
  "Orange Remote mints one-time HTTPS phone links (login, 2FA, CAPTCHA, popups) that burn HTTP 410 on Done -> Complete & Hand Back (or Revoke Link). Reply in 2-4 plain lines; never echo internal field names (`online_real_hosts`, `host_setup`, `real_host`, `cloud-sandbox-auth`) to the user.",
  "",
  "1. Call `list_remote_targets` first (read-only) to inspect online hosts and setup state.",
  "2. Never start a connector or share a screen without explicit consent.",
  "3. If no real host is online, branch on `host_setup.status` (never substitute the cloud demo):",
  "   - `hosts_offline`: never run `--login`; resume keeping original scope (`--window-id` if single-window).",
  "   - `hosts_without_targets`: ask user to check the shared target or `host_setup.account_url`.",
  "   - `no_paired_host`: state OS scope in 1 line (macOS: window or desktop, run `host_setup.macos_command`; Windows: full desktop, run `host_setup.windows_command` in a persistent/background PowerShell window; Linux: pair Mac/Win at `host_setup.account_url` or offer the demo). Only use `--guest` for active guest trials; if a guest `claim_url` is already present, prefer it for 1-click sign-in instead of re-running `orange-remote login`. Once confirmed, run it, pausing only for approval or OS permissions.",
  "4. For `request_human_takeover` on a real host, confirm the intended computer and pass `host_id` + `target_id` (real `reason` normally; 300s `First-time phone verification` after pairing). Send only `takeover_url` with its returned expiry (5 min for verification links) and note Done -> Complete & Hand Back (or Revoke Link) burns HTTP 410; closing the tab lets it auto-expire.",
].join("\n");

function formatError(err: unknown) {
  if (err instanceof QuotaExceededError) {
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(
            {
              ok: false,
              code: "QUOTA_EXCEEDED",
              error: err.message,
              quota: err.quota,
              upgrade_url: err.upgradeUrl,
              plans: err.plans,
              next_steps: [
                `Upgrade online at ${err.upgradeUrl}`,
                "Or call redeem_license_key with an OPPRO-... / OPTEAM-... key to unlock quota immediately.",
              ],
            },
            null,
            2,
          ),
        },
      ],
    };
  }
  if (err instanceof OrangePeekError) {
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({ ok: false, status: err.status, code: err.code, error: err.message }, null, 2),
        },
      ],
    };
  }
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }, null, 2),
      },
    ],
  };
}

export function createOrangePeekMcpServer(client: OrangePeekClient): McpServer {
  const server = new McpServer(
    {
      name: SERVER_NAME,
      version: SERVER_VERSION,
    },
    {
      instructions: SERVER_INSTRUCTIONS,
    },
  );

  server.tool(
    "list_remote_targets",
    "List online remote hosts/windows bound to your account plus the built-in interactive Cloud Sandbox target. When online_real_hosts is 0, also returns a platform-agnostic host_setup guide (no_paired_host / hosts_offline / hosts_without_targets); ask for explicit user consent before starting a host connector, and once a computer is online offer an immediate live phone verification URL via request_human_takeover.",
    {},
    async () => {
      try {
        const res = await client.listTargetsResponse();
        return {
          content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
        };
      } catch (err) {
        return formatError(err);
      }
    },
  );

  server.tool(
    "request_human_takeover",
    "Mint a short-lived one-time HTTPS remote takeover URL for any MCP-compatible AI agent blocked on login, 2FA, CAPTCHA, or desktop popups — or for an opt-in live phone verification link (e.g., ttl_seconds: 300, wait_for_completion: false) after first-time pairing. For a real computer, pass its confirmed real_host host_id and target_id from list_remote_targets; for the built-in Cloud Sandbox demo (mode: cloud_sandbox), pass target_id: 'cloud-sandbox-auth' and omit host_id. Links permanently burn to HTTP 410 Gone once the user taps Done -> Complete & Hand Back to AI (or Revoke Link).",
    {
      reason: z.string().min(1).max(280).describe("Why human takeover is needed (shown to the user)."),
      host_id: z.string().optional().describe("Host from list_remote_targets. Required when target IDs match on several computers."),
      target_id: z.string().optional().describe("Optional target_id from list_remote_targets."),
      window_title: z.string().max(120).optional().describe("Optional display title for the takeover card."),
      ttl_seconds: z.number().int().min(30).max(7200).optional().describe("Requested TTL (clamped to plan max)."),
      wait_for_completion: z
        .boolean()
        .optional()
        .describe("If true, long-poll until the human completes or cancels the takeover."),
      wait_timeout_seconds: z
        .number()
        .int()
        .min(1)
        .max(120)
        .optional()
        .describe("Max seconds to wait when wait_for_completion is true."),
    },
    async (args) => {
      try {
        const session = await client.createTakeoverSession({
          host_id: args.host_id,
          target_id: args.target_id,
          window_title: args.window_title,
          reason: args.reason,
          ttl_seconds: args.ttl_seconds,
        });

        let finalSession = session;
        if (args.wait_for_completion) {
          const timeoutSec = args.wait_timeout_seconds ?? 60;
          const deadline = Date.now() + timeoutSec * 1000;
          while (Date.now() < deadline) {
            const left = Math.max(1, Math.min(30, Math.ceil((deadline - Date.now()) / 1000)));
            const polled = await client.getTakeoverStatus(session.token, left);
            finalSession = { ...session, ...polled };
            if (!["waiting_human", "active"].includes(polled.status)) {
              break;
            }
          }
        }

        return {
          content: [{ type: "text", text: JSON.stringify(finalSession, null, 2) }],
        };
      } catch (err) {
        return formatError(err);
      }
    },
  );

  server.tool(
    "get_takeover_status",
    "Check the status, handoff note, action count, and remaining TTL of a takeover session (supports long-poll wait).",
    {
      token: z.string().min(4).describe("Session token returned by request_human_takeover."),
      wait_seconds: z.number().int().min(0).max(60).optional().describe("Optional long-poll timeout in seconds."),
    },
    async ({ token, wait_seconds }) => {
      try {
        const session = await client.getTakeoverStatus(token, wait_seconds ?? 0);
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true, session }, null, 2) }],
        };
      } catch (err) {
        return formatError(err);
      }
    },
  );

  server.tool(
    "cancel_takeover",
    "Immediately revoke and burn an active one-time takeover URL so it returns HTTP 410.",
    {
      token: z.string().min(4).describe("Session token to revoke."),
    },
    async ({ token }) => {
      try {
        const session = await client.cancelTakeover(token);
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true, session }, null, 2) }],
        };
      } catch (err) {
        return formatError(err);
      }
    },
  );

  server.tool(
    "get_account_quota",
    "Inspect your current plan tier, monthly sessions used/remaining, TTL cap, host limit, watermark setting, and upgrade URL.",
    {},
    async () => {
      try {
        const account = await client.getAccount();
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true, ...account }, null, 2) }],
        };
      } catch (err) {
        return formatError(err);
      }
    },
  );

  server.tool(
    "redeem_license_key",
    "Redeem a single-use Pro or Team license key (OPPRO-... / OPTEAM-...) to upgrade account quota immediately.",
    {
      code: z.string().min(8).describe("License key string."),
    },
    async ({ code }) => {
      try {
        const res = await client.redeemLicenseKey(code);
        return {
          content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
        };
      } catch (err) {
        return formatError(err);
      }
    },
  );

  server.resource("quota", "orangeremote://quota", { mimeType: "application/json" }, async (uri) => {
    const account = await client.getAccount();
    return {
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(account.quota, null, 2),
        },
      ],
    };
  });

  return server;
}
