import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { OrangePeekClient } from "./client.js";
import { OrangePeekError, QuotaExceededError } from "./protocol.js";

export const SERVER_NAME = "orange-remote";
export const SERVER_VERSION = "0.1.5";
export const SERVER_INSTRUCTIONS = [
  "Orange Remote lets any MCP-compatible AI agent send the user a one-time HTTPS phone takeover link for login, 2FA, CAPTCHA, or desktop popups. Links permanently burn to HTTP 410 Gone once completed.",
  "",
  "Onboarding & computer-pairing flow (when setting up or before requesting a real-computer takeover):",
  "1. Always call `list_remote_targets` first (read-only) to inspect `online_real_hosts` and `host_setup`.",
  "2. Never start a host connector or share the user's screen without their explicit confirmation.",
  "3. If `online_real_hosts` is 0, branch strictly on `host_setup.status` (do not silently fall back to `cloud-sandbox-auth` when the user expects their own computer):",
  "   - `hosts_offline`: Do NOT run `--login` (saved host credentials reject it). Help resume the existing connector with its original sharing scope (keep `--window-id` on macOS if it was paired for a single window).",
  "   - `hosts_without_targets`: Do NOT register a duplicate host; ask the user to inspect target selection or `host_setup.account_url`.",
  "   - `no_paired_host`: Do not make the user manually open a terminal or copy shell commands if you can run them locally. Briefly explain what will be shared on their OS and ask for explicit confirmation first:",
  "     * macOS: user chooses single window (`--window-id <id>` before `--login`) or full desktop (background auto-start + Screen Recording & Accessibility permissions). After confirmation, run `host_setup.macos_command` yourself, pausing only for the user to approve the 8-character `/device` code in their browser and grant macOS permissions.",
  "     * Windows: shares the FULL desktop (ask the user to close private apps and explicitly confirm full-desktop sharing first; `Ctrl+C` stops anytime). Use `host_setup.windows_command` with its environment cleanup and installer flags intact, launching `orange-peek-connector.exe` in a persistent, user-stoppable PowerShell window or background process (never block your only synchronous shell call) so you can continue verifying.",
  "     * Linux: Linux GUI desktop hosting is not supported yet; explain they can pair any Mac or Windows computer to this same account (`host_setup.account_url`) or try the built-in `cloud-sandbox-auth` demo (10 free demos/day, does not consume monthly real-host quota).",
  "4. Target confirmation & optional first-time verification: Before calling `request_human_takeover` for a real computer, verify the `mode: \"real_host\"` (`online: true`) target matches the intended computer and sharing scope (if multiple hosts are online or ambiguous, ask the user which computer to use) and pass its `host_id` and `target_id`. For routine login/2FA/CAPTCHA handoffs, use the actual task `reason` directly. Only after first-time pairing — and only when the user asks to test or confirms they are ready with no sensitive windows exposed — offer one optional verification link (`ttl_seconds: 300`, `wait_for_completion: false`, `reason: \"First-time phone verification\"`; note it uses 1 monthly real-host handoff, or offer `target_id: \"cloud-sandbox-auth\"` demo first). Send the clickable `takeover_url` right away (never print raw session tokens or API keys) and tell the user to tap Done -> Complete & Hand Back to AI (or Revoke Link) to permanently burn it to HTTP 410 Gone.",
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
