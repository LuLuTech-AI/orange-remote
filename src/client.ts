import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AuthRequiredError,
  BillingPlan,
  HealthResponse,
  OrangePeekError,
  QuotaExceededError,
  QuotaStatus,
  RedeemResult,
  RegisterResponse,
  RemoteTarget,
  SERVER_VERSION,
  SessionExpiredError,
  TakeoverSession,
  TargetsResponse,
} from "./protocol.js";

export const DEFAULT_API_URL = "https://orangeremote.com/peek";

export function normalizedHostOs(platform: string = process.platform): "macos" | "windows" | "linux" | "" {
  if (platform === "darwin") return "macos";
  if (platform === "win32") return "windows";
  if (platform === "linux") return "linux";
  return "";
}

export function clientUserAgent(): string {
  const hostOs = normalizedHostOs() || process.platform;
  return `orange-remote-npm/${SERVER_VERSION} (${hostOs}; node/${process.versions.node})`;
}

export interface LocalConfig {
  api_url?: string;
  api_key?: string;
  email?: string;
  account_id?: string;
}

function normalizeUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function xdgConfigRoot(): string {
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  if (xdg) return xdg;
  return path.join(os.homedir(), ".config");
}

function platformCredentialDirs(): string[] {
  const dirs: string[] = [path.join(xdgConfigRoot(), "orange-remote")];
  if (process.platform === "win32" && process.env.LOCALAPPDATA?.trim()) {
    dirs.push(path.join(process.env.LOCALAPPDATA.trim(), "orange-remote"));
  }
  return dirs;
}

function readJsonObject(file: string): Record<string, unknown> | null {
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function isRestAccountKey(key: string): boolean {
  const k = key.trim();
  // omcp_* grants are scoped strictly to /peek/mcp and rejected by REST /api/v1/* endpoints.
  return Boolean(k) && !k.startsWith("omcp_");
}

function readMatchingKeyFromJson(file: string, targetApiUrl: string): string {
  const parsed = readJsonObject(file);
  if (!parsed) return "";
  const key = typeof parsed.api_key === "string" ? parsed.api_key.trim() : "";
  if (!isRestAccountKey(key)) return "";
  const normTarget = normalizeUrl(targetApiUrl);
  const fileUrl = typeof parsed.api_url === "string" ? normalizeUrl(parsed.api_url) : "";
  const effectiveUrl = fileUrl || normalizeUrl(DEFAULT_API_URL);
  if (effectiveUrl !== normTarget) {
    return "";
  }
  return key;
}

export function configFilePath(): string {
  const custom = process.env.ORANGE_REMOTE_CONFIG_PATH || process.env.ORANGE_PEEK_CONFIG_PATH;
  if (custom && custom.trim()) return custom.trim();
  return path.join(xdgConfigRoot(), "orange-remote", "config.json");
}

export function loadLocalConfig(): LocalConfig {
  const custom = process.env.ORANGE_REMOTE_CONFIG_PATH || process.env.ORANGE_PEEK_CONFIG_PATH;
  const primary = configFilePath();
  if (custom && custom.trim()) {
    const parsed = readJsonObject(primary);
    return parsed ? (parsed as LocalConfig) : {};
  }
  const candidates = [
    primary,
    ...platformCredentialDirs().flatMap((dir) => [
      path.join(dir, "config.json"),
      path.join(dir, "credentials.json"),
    ]),
    path.join(os.homedir(), ".orange-remote", "config.json"),
    path.join(os.homedir(), ".orange-peek", "config.json"),
  ];
  for (const file of candidates) {
    const parsed = readJsonObject(file);
    if (parsed) return parsed as LocalConfig;
  }
  return {};
}

export interface CredentialMeta {
  apiKey: string;
  source: "env" | "config_file" | "guest_token" | "none";
  isGuest: boolean;
  claimUrl: string;
}

export function resolveLocalCredentialMeta(targetApiUrl: string): CredentialMeta {
  const normTarget = normalizeUrl(targetApiUrl);
  const envKey = process.env.ORANGE_REMOTE_API_KEY?.trim() || process.env.ORANGE_PEEK_API_KEY?.trim();
  if (envKey) {
    return {
      apiKey: envKey,
      source: "env",
      isGuest: envKey.startsWith("opk_guest_"),
      claimUrl: "",
    };
  }

  const custom = process.env.ORANGE_REMOTE_CONFIG_PATH?.trim() || process.env.ORANGE_PEEK_CONFIG_PATH?.trim();
  if (custom) {
    const key = readMatchingKeyFromJson(custom, normTarget);
    return key
      ? { apiKey: key, source: "config_file", isGuest: key.startsWith("opk_guest_"), claimUrl: "" }
      : { apiKey: "", source: "none", isGuest: false, claimUrl: "" };
  }

  // 1. Formal REST account credentials take precedence over guest trial credentials.
  // Authoritative destination ($XDG_CONFIG_HOME/orange-remote/config.json) matches native CLIs.
  const formalJsonFiles = [
    configFilePath(),
    ...platformCredentialDirs().flatMap((dir) => [
      path.join(dir, "config.json"),
      path.join(dir, "credentials.json"),
    ]),
    path.join(os.homedir(), ".orange-remote", "config.json"),
    path.join(os.homedir(), ".orange-peek", "config.json"),
  ];
  for (const file of formalJsonFiles) {
    const key = readMatchingKeyFromJson(file, normTarget);
    if (key) {
      return { apiKey: key, source: "config_file", isGuest: key.startsWith("opk_guest_"), claimUrl: "" };
    }
  }

  // 2. Fallback to active 24h guest trial credentials strictly matching this gateway URL.
  for (const dir of platformCredentialDirs()) {
    const guestFile = path.join(dir, "guest-token.json");
    const parsed = readJsonObject(guestFile);
    if (!parsed) continue;
    const savedUrl = typeof parsed.api_url === "string" ? normalizeUrl(parsed.api_url) : "";
    const savedKey = typeof parsed.api_key === "string" ? parsed.api_key.trim() : "";
    if (savedUrl === normTarget && isRestAccountKey(savedKey)) {
      const claimUrl = typeof parsed.claim_url === "string" ? parsed.claim_url.trim() : "";
      return { apiKey: savedKey, source: "guest_token", isGuest: true, claimUrl };
    }
  }

  return { apiKey: "", source: "none", isGuest: false, claimUrl: "" };
}

export function resolveLocalApiKey(targetApiUrl: string): string {
  return resolveLocalCredentialMeta(targetApiUrl).apiKey;
}

export function saveLocalConfig(cfg: LocalConfig): string {
  const file = configFilePath();
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${JSON.stringify(cfg, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Ignore on filesystems that do not enforce POSIX mode bits.
  }
  return file;
}

export function validateApiUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new OrangePeekError(`Invalid ORANGE_REMOTE_API_URL: ${raw}`, 400, "INVALID_URL");
  }
  const isLocal =
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "localhost" ||
    parsed.hostname === "::1" ||
    parsed.hostname === "[::1]";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocal)) {
    throw new OrangePeekError(
      "ORANGE_REMOTE_API_URL must use https:// (plain http:// is only allowed for localhost).",
      400,
      "INSECURE_URL",
    );
  }
  return trimmed;
}

export interface ClientOptions {
  apiUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
}

export class OrangePeekClient {
  readonly apiUrl: string;
  private readonly explicitApiKey: string | undefined;
  private readonly timeoutMs: number;

  constructor(opts: ClientOptions = {}) {
    const hasExplicitKey =
      opts.apiKey !== undefined ||
      Boolean(process.env.ORANGE_REMOTE_API_KEY?.trim() || process.env.ORANGE_PEEK_API_KEY?.trim());
    const fileCfg = hasExplicitKey ? {} : loadLocalConfig();
    const rawUrl =
      opts.apiUrl ||
      process.env.ORANGE_REMOTE_API_URL ||
      process.env.ORANGE_PEEK_API_URL ||
      fileCfg.api_url ||
      DEFAULT_API_URL;
    this.apiUrl = validateApiUrl(rawUrl);
    this.explicitApiKey = opts.apiKey !== undefined ? opts.apiKey.trim() : undefined;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  /**
   * Resolve credentials dynamically on every access so transitions between
   * unauthenticated -> guest trial -> signed-in/claimed account take effect
   * immediately without restarting the AI host.
   */
  get apiKey(): string {
    if (this.explicitApiKey !== undefined) {
      return this.explicitApiKey;
    }
    return resolveLocalApiKey(this.apiUrl);
  }

  get credentialMeta(): CredentialMeta {
    if (this.explicitApiKey !== undefined) {
      return this.explicitApiKey
        ? {
            apiKey: this.explicitApiKey,
            source: "env",
            isGuest: this.explicitApiKey.startsWith("opk_guest_"),
            claimUrl: "",
          }
        : { apiKey: "", source: "none", isGuest: false, claimUrl: "" };
    }
    return resolveLocalCredentialMeta(this.apiUrl);
  }

  private async request<T>(
    route: string,
    init: { method?: string; body?: Record<string, unknown>; auth?: boolean; timeoutMs?: number } = {},
  ): Promise<T> {
    const requireAuth = init.auth !== false;
    const activeKey = requireAuth ? this.apiKey : "";
    if (requireAuth && !activeKey) {
      throw new AuthRequiredError(undefined, this.apiUrl);
    }
    const headers: Record<string, string> = {
      "User-Agent": clientUserAgent(),
    };
    if (requireAuth) {
      headers.Authorization = `Bearer ${activeKey}`;
    }
    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), init.timeoutMs ?? this.timeoutMs);
    try {
      const res = await fetch(`${this.apiUrl}${route}`, {
        method: init.method ?? "GET",
        headers,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: ctrl.signal,
      });
      const text = await res.text();
      let payload: Record<string, unknown> = {};
      if (text) {
        try {
          const parsed: unknown = JSON.parse(text);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            payload = parsed as Record<string, unknown>;
          } else if (res.ok) {
            throw new OrangePeekError(
              `Gateway returned unexpected non-object JSON on HTTP ${res.status}`,
              res.status,
              "INVALID_JSON",
            );
          }
        } catch (parseErr) {
          if (parseErr instanceof OrangePeekError) throw parseErr;
          if (res.ok) {
            throw new OrangePeekError(
              `Gateway returned invalid JSON on HTTP ${res.status} (check ORANGE_REMOTE_API_URL or proxy)`,
              res.status,
              "INVALID_JSON",
            );
          }
          payload = { raw: text };
        }
      }
      if (!res.ok) {
        const msg = String(payload.error ?? `HTTP ${res.status} from Orange Remote gateway`);
        const code = typeof payload.code === "string" && payload.code.trim() ? payload.code.trim() : "";
        if (res.status === 401) throw new AuthRequiredError(msg, this.apiUrl);
        if (res.status === 402 || code === "QUOTA_EXCEEDED") {
          throw new QuotaExceededError(msg, payload);
        }
        if (
          res.status === 410 &&
          (!code || code === "SESSION_CLOSED" || code === "SESSION_EXPIRED" || code === "SESSION_REVOKED")
        ) {
          throw new SessionExpiredError(msg, payload);
        }
        throw new OrangePeekError(msg, res.status, code || "API_ERROR", payload);
      }
      return payload as T;
    } finally {
      clearTimeout(timer);
    }
  }

  health(): Promise<HealthResponse> {
    return this.request<HealthResponse>("/health", { auth: false, timeoutMs: 10_000 });
  }

  registerAccount(email: string, name?: string): Promise<RegisterResponse> {
    return this.request<RegisterResponse>("/api/v1/accounts/register", {
      method: "POST",
      auth: false,
      body: { email, name },
    });
  }

  async getPlans(): Promise<{ plans: BillingPlan[]; upgrade_url: string; currency: string }> {
    return this.request("/api/v1/billing/plans", { auth: false });
  }

  async getAccount(): Promise<{ account_id: string; email: string; name: string; quota: QuotaStatus; hosts: unknown[] }> {
    return this.request("/api/v1/account");
  }

  async listTargetsResponse(): Promise<TargetsResponse> {
    const res = await this.request<TargetsResponse>("/api/v1/targets");
    return {
      ok: res.ok !== false,
      targets: Array.isArray(res.targets) ? res.targets : [],
      ...(typeof res.online_real_hosts === "number" ? { online_real_hosts: res.online_real_hosts } : {}),
      ...(typeof res.paired_real_hosts === "number" ? { paired_real_hosts: res.paired_real_hosts } : {}),
      ...(res.host_setup ? { host_setup: res.host_setup } : {}),
    };
  }

  async listTargets(): Promise<RemoteTarget[]> {
    const res = await this.listTargetsResponse();
    return res.targets;
  }

  createTakeoverSession(input: {
    host_id?: string;
    target_id?: string;
    window_title?: string;
    reason: string;
    ttl_seconds?: number;
  }): Promise<TakeoverSession> {
    return this.request<TakeoverSession>("/api/v1/sessions", {
      method: "POST",
      body: input,
    });
  }

  async getTakeoverStatus(token: string, waitSeconds = 0): Promise<TakeoverSession> {
    const wait = Math.max(0, Math.min(60, Math.floor(waitSeconds)));
    const q = wait > 0 ? `?wait=${wait}` : "";
    const res = await this.request<{ ok: boolean; session: TakeoverSession }>(
      `/api/v1/sessions/${encodeURIComponent(token)}${q}`,
      { timeoutMs: Math.max(this.timeoutMs, (wait + 10) * 1000) },
    );
    return res.session;
  }

  async cancelTakeover(token: string): Promise<TakeoverSession> {
    const res = await this.request<{ ok: boolean; session: TakeoverSession }>(
      `/api/v1/sessions/${encodeURIComponent(token)}/cancel`,
      { method: "POST" },
    );
    return res.session;
  }

  redeemLicenseKey(code: string): Promise<RedeemResult> {
    return this.request<RedeemResult>("/api/v1/billing/redeem", {
      method: "POST",
      body: { code },
    });
  }
}
