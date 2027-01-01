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
  SessionExpiredError,
  TakeoverSession,
  TargetsResponse,
} from "./protocol.js";

export const DEFAULT_API_URL = "https://orangeremote.com/peek";

export interface LocalConfig {
  api_url?: string;
  api_key?: string;
  email?: string;
  account_id?: string;
}

export function configFilePath(): string {
  const custom = process.env.ORANGE_REMOTE_CONFIG_PATH || process.env.ORANGE_PEEK_CONFIG_PATH;
  if (custom && custom.trim()) return custom.trim();
  return path.join(os.homedir(), ".orange-remote", "config.json");
}

export function loadLocalConfig(): LocalConfig {
  const custom = process.env.ORANGE_REMOTE_CONFIG_PATH || process.env.ORANGE_PEEK_CONFIG_PATH;
  let file = configFilePath();
  if (!fs.existsSync(file) && !(custom && custom.trim())) {
    const legacy = path.join(os.homedir(), ".orange-peek", "config.json");
    if (fs.existsSync(legacy)) file = legacy;
  }
  if (!fs.existsSync(file)) return {};
  try {
    const raw = fs.readFileSync(file, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as LocalConfig) : {};
  } catch {
    return {};
  }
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
  readonly apiKey: string;
  private readonly timeoutMs: number;

  constructor(opts: ClientOptions = {}) {
    const fileCfg = loadLocalConfig();
    const rawUrl =
      opts.apiUrl ||
      process.env.ORANGE_REMOTE_API_URL ||
      process.env.ORANGE_PEEK_API_URL ||
      fileCfg.api_url ||
      DEFAULT_API_URL;
    this.apiUrl = validateApiUrl(rawUrl);
    this.apiKey = (
      opts.apiKey ??
      (process.env.ORANGE_REMOTE_API_KEY?.trim() ||
        process.env.ORANGE_PEEK_API_KEY?.trim() ||
        fileCfg.api_key ||
        "")
    ).trim();
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  private async request<T>(
    route: string,
    init: { method?: string; body?: Record<string, unknown>; auth?: boolean; timeoutMs?: number } = {},
  ): Promise<T> {
    const requireAuth = init.auth !== false;
    if (requireAuth && !this.apiKey) {
      throw new AuthRequiredError();
    }
    const headers: Record<string, string> = {};
    if (requireAuth) {
      headers.Authorization = `Bearer ${this.apiKey}`;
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
          payload = JSON.parse(text) as Record<string, unknown>;
        } catch {
          payload = { raw: text };
        }
      }
      if (!res.ok) {
        const msg = String(payload.error ?? `HTTP ${res.status} from Orange Remote gateway`);
        if (res.status === 401) throw new AuthRequiredError(msg);
        if (res.status === 402 || payload.code === "QUOTA_EXCEEDED") {
          throw new QuotaExceededError(msg, payload);
        }
        if (res.status === 410) throw new SessionExpiredError(msg, payload);
        throw new OrangePeekError(msg, res.status, String(payload.code ?? "API_ERROR"), payload);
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
