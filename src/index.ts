#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { DEFAULT_API_URL, OrangePeekClient, saveLocalConfig, validateApiUrl } from "./client.js";
import { createOrangePeekMcpServer, SERVER_NAME, SERVER_VERSION } from "./server.js";

function parseFlags(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        out[k] = true;
      } else {
        out[k] = next;
        i += 1;
      }
    }
  }
  return out;
}

function printHelp(): void {
  console.log(`${SERVER_NAME} v${SERVER_VERSION}

Usage:
  orange-remote [serve]                        Start MCP server over stdio (default)
  orange-remote setup --email you@co.com       Create a free account & save API key
  orange-remote doctor                         Check gateway health, key, targets & quota
  orange-remote plans                          Show Free / Pro / Team USD pricing
  orange-remote --version                      Print version

Environment:
  ORANGE_REMOTE_API_URL   Gateway base URL (default: ${DEFAULT_API_URL}; legacy ORANGE_PEEK_API_URL supported)
  ORANGE_REMOTE_API_KEY   Bearer API key (falls back to ORANGE_PEEK_API_KEY or ~/.orange-remote/config.json)`);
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
        claude_code_config: {
          mcpServers: {
            "orange-remote": {
              command: "node",
              args: [selfBin],
              env: snippetEnv,
            },
          },
        },
      },
      null,
      2,
    ),
  );
}

async function cmdDoctor(): Promise<void> {
  const client = new OrangePeekClient();
  const health = await client.health();
  const out: Record<string, unknown> = {
    ok: true,
    api_url: client.apiUrl,
    gateway: health,
    has_api_key: Boolean(client.apiKey),
  };
  if (client.apiKey) {
    const account = await client.getAccount();
    const targets = await client.listTargets();
    out.email = account.email;
    out.quota = account.quota;
    out.targets = targets;
  }
  console.log(JSON.stringify(out, null, 2));
}

async function cmdPlans(): Promise<void> {
  const client = new OrangePeekClient();
  const plans = await client.getPlans();
  console.log(JSON.stringify(plans, null, 2));
}

async function cmdServe(): Promise<void> {
  const client = new OrangePeekClient();
  const server = createOrangePeekMcpServer(client);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0] ?? "serve";
  const flags = parseFlags(args.slice(1));

  if (cmd === "--version" || cmd === "-v") {
    console.log(SERVER_VERSION);
    return;
  }
  if (cmd === "--help" || cmd === "-h" || cmd === "help") {
    printHelp();
    return;
  }
  if (cmd === "setup") {
    await cmdSetup(flags);
    return;
  }
  if (cmd === "doctor") {
    await cmdDoctor();
    return;
  }
  if (cmd === "plans") {
    await cmdPlans();
    return;
  }
  if (cmd === "serve") {
    await cmdServe();
    return;
  }
  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(2);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
