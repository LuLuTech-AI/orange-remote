/**
 * Public protocol types & typed errors for Orange Remote MCP.
 *
 * This open-source package contains NO screen-capture, encoding, relay,
 * or OS input-injection logic. It communicates strictly over HTTPS JSON
 * with the Orange Remote Cloud API.
 */

export const SERVER_NAME = "orange-remote";
export const SERVER_VERSION = "0.1.12";

export interface RemoteTarget {
  target_id: string;
  host_id: string;
  host_name: string;
  title: string;
  platform: string;
  mode: "real_host" | "cloud_sandbox";
  driver: string;
  online: boolean;
  last_seen_ms_ago: number;
}

export interface HostSetupHint {
  status: "no_paired_host" | "hosts_offline" | "hosts_without_targets" | string;
  message: string;
  pair_command?: string;
  macos_command: string;
  windows_command: string;
  linux_note: string;
  scope_note: string;
  account_url: string;
  macos_docs_url: string;
  windows_docs_url: string;
}

export interface TargetsResponse {
  ok: boolean;
  targets: RemoteTarget[];
  online_real_hosts?: number;
  paired_real_hosts?: number;
  host_setup?: HostSetupHint;
}

export interface QuotaStatus {
  plan: "free" | "pro" | "team" | string;
  plan_name: string;
  ym: string;
  used: number;
  limit: number;
  remaining: number;
  fair_use_unlimited?: boolean;
  max_ttl_seconds: number;
  max_hosts: number;
  watermark: boolean;
  plan_expires_at: number;
  plan_expires_at_iso: string;
  upgrade_url: string;
}

export interface BillingPlan {
  product_id: string;
  name: string;
  tier: string;
  amount_cents: number;
  currency: string;
  duration_days: number;
  monthly_sessions: number;
  fair_use_unlimited?: boolean;
  max_ttl_seconds: number;
  max_hosts: number;
  watermark: boolean;
  features: string[];
}

export interface TakeoverSession {
  ok?: boolean;
  token: string;
  status: "waiting_human" | "active" | "completed" | "revoked" | "expired" | string;
  target_id: string;
  target_title: string;
  mode: "real_host" | "cloud_sandbox" | string;
  reason: string;
  takeover_url: string;
  og_image_url?: string;
  expires_at: number;
  expires_at_iso?: string;
  expires_in_seconds?: number;
  remaining_seconds?: number;
  watermark: boolean;
  actions_count?: number;
  handoff_note?: string;
  completed_at?: number | null;
  completed_at_iso?: string;
  quota?: QuotaStatus;
  note?: string;
  plain_text?: string;
  og?: {
    title: string;
    description: string;
    image: string;
    url: string;
  };
  mcp_app_resource_uri?: string;
}

export interface RedeemResult {
  ok: boolean;
  message: string;
  quota: QuotaStatus;
  order: {
    order_id: string;
    product_id: string;
    tier: string;
    amount_cents: number;
    currency: string;
    status: string;
  };
}

export interface HealthResponse {
  ok: boolean;
  service: string;
  version: string;
  public_url: string;
  active_hosts: number;
  active_sessions: number;
}

export interface RegisterResponse {
  ok: boolean;
  account_id: string;
  email: string;
  name: string;
  api_key: string;
  plan: string;
  quota: QuotaStatus;
  mcp_endpoint: string;
}

export class OrangePeekError extends Error {
  readonly status: number;
  readonly code: string;
  readonly payload: Record<string, unknown>;

  constructor(message: string, status = 500, code = "API_ERROR", payload: Record<string, unknown> = {}) {
    super(message);
    this.name = "OrangePeekError";
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

export class AuthRequiredError extends OrangePeekError {
  readonly apiUrl?: string;

  constructor(
    message = "Orange Remote credentials are missing or invalid. Start a zero-login 24h Guest Trial with `orange-remote guest --json` (then `orange-remote pair --guest` to connect this computer), or sign in via `orange-remote login --json`.",
    apiUrl?: string,
  ) {
    super(message, 401, "AUTH_REQUIRED");
    this.name = "AuthRequiredError";
    this.apiUrl = apiUrl;
  }
}

export class QuotaExceededError extends OrangePeekError {
  readonly upgradeUrl: string;
  readonly quota?: QuotaStatus;
  readonly plans: BillingPlan[];

  constructor(message: string, payload: Record<string, unknown>) {
    super(message, 402, "QUOTA_EXCEEDED", payload);
    this.name = "QuotaExceededError";
    this.upgradeUrl = String(payload.upgrade_url ?? "");
    this.quota = payload.quota as QuotaStatus | undefined;
    this.plans = Array.isArray(payload.plans) ? (payload.plans as BillingPlan[]) : [];
  }
}

export class SessionExpiredError extends OrangePeekError {
  constructor(message: string, payload: Record<string, unknown> = {}) {
    super(message, 410, "SESSION_CLOSED", payload);
    this.name = "SessionExpiredError";
  }
}
