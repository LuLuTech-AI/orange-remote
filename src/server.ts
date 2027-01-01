import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { OrangePeekClient } from "./client.js";
import { OrangePeekError, QuotaExceededError } from "./protocol.js";

export const SERVER_NAME = "orange-remote";
export const SERVER_VERSION = "0.1.4";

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
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  server.tool(
    "list_remote_targets",
    "List online remote hosts/windows bound to your account plus the built-in interactive Cloud Sandbox target. When online_real_hosts is 0, also returns a platform-agnostic host_setup guide (no_paired_host / hosts_offline / hosts_without_targets); ask for explicit user consent before running a host connector, and once a computer is online offer an immediate live phone verification URL via request_human_takeover.",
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
    "Mint a short-lived one-time HTTPS remote takeover URL for any MCP-compatible AI agent blocked on login, 2FA, CAPTCHA, or desktop popups — or to give the user an immediate live phone verification link (e.g., ttl_seconds: 300) right after pairing a computer. Links permanently burn to HTTP 410 Gone once the user clicks Complete & Hand Back to AI.",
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
