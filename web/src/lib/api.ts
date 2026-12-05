export interface AuthMeResponse {
  user: {
    id: string;
    email: string;
    name: string;
    role: string;
    banned: boolean;
    twoFactorEnabled?: boolean;
  };
  is_server_admin: boolean;
  active_organization_id: string | null;
  active_organization_role: "owner" | "admin" | "member" | null;
  memberships: Array<{
    organizationId: string;
    role: string;
    name: string;
    slug: string;
  }>;
}

export interface AuthProvidersResponse {
  passwordEnabled: boolean;
  twoFactorEnabled: boolean;
  /** Present on auth services with DISABLE_SIGNUP; true means only invited emails can register. */
  inviteOnly?: boolean;
  /** True when the auth service has SMTP: password accounts confirm their email before signing in. */
  emailVerification?: boolean;
  /** Whether the email/password sign-up form can create an account right now (absent on older services). */
  passwordSignup?: boolean;
  /** "Forgot password?" works: the auth service has SMTP and password sign-in (absent on older services). */
  passwordReset?: boolean;
  passwordSignupClosedReason?:
    | "password_auth_disabled"
    | "invite_only_without_email_verification"
    | null;
  providers: Array<{
    id: string;
    name: string;
    kind: "oidc" | "social";
  }>;
}

export interface OverviewStats {
  total_monitors: number;
  up_monitors: number;
  degraded_monitors: number;
  down_monitors: number;
  paused_monitors: number;
  open_incidents: number;
  online_workers: number;
  total_workers: number;
  overall_uptime_24h: number | null;
  avg_latency_24h: number | null;
}

export interface MonitorItem {
  id: string;
  org_id: string;
  name: string;
  monitor_type: string;
  config: Record<string, unknown>;
  interval_secs: number;
  timeout_ms: number;
  retries: number;
  quorum_min_regions: number;
  confirm_failures: number;
  assigned_regions: string[];
  tags: string[];
  group_id: string | null;
  status: string;
  paused: boolean;
  revision: number;
  heartbeat_token: string | null;
  heartbeat_url: string | null;
  last_heartbeat_at: string | null;
  last_checked_at: string | null;
  status_since: string;
  ssl_expires_at: string | null;
  ssl_issuer: string | null;
  ssl_days_remaining: number | null;
  created_at: string;
  updated_at: string;
  uptime_24h: number | null;
  avg_latency_24h: number | null;
  status_page_count?: number;
}

export interface MonitorGroupItem {
  id: string;
  org_id: string;
  parent_id: string | null;
  name: string;
  sort_order: number;
  created_at: string;
}

export interface MonitorTagItem {
  id: string;
  org_id: string;
  name: string;
  color: string;
  created_at: string;
}

export interface DailyUptimeBar {
  day: string;
  total_checks: number;
  up_checks: number;
  down_checks: number;
  uptime_pct: number;
  avg_latency_ms: number;
}

/** One slot of `GET /api/v1/monitors/history`: check counts by state and the mean latency. */
export interface HistorySlot {
  total: number;
  up: number;
  degraded: number;
  down: number;
  maintenance: number;
  avg_ms: number | null;
}

export interface MonitorHistoryResponse {
  window: "24h" | "90d";
  bucket_secs: number;
  start: string;
  monitors: Array<{ monitor_id: string; slots: Array<HistorySlot | null> }>;
}

export interface RegionPercentileRow {
  region: string;
  checks_24h: number;
  uptime_24h: number | null;
  avg_ms: number | null;
  p50_ms: number | null;
  p90_ms: number | null;
  p95_ms: number | null;
  p99_ms: number | null;
}

export interface LatencyBucketRow {
  bucket: string;
  avg_ms: number | null;
  p50_ms: number | null;
  p90_ms: number | null;
  p99_ms: number | null;
  avg_dns_ms: number | null;
  avg_tcp_ms: number | null;
  avg_tls_ms: number | null;
  avg_ttfb_ms: number | null;
}

export interface MonitorDetail {
  monitor: MonitorItem;
  heartbeat_url: string | null;
  regions: Array<{
    region: string;
    status: string;
    consecutive_failures: number;
    last_latency_ms: number | null;
    last_error: string | null;
    last_metadata: Record<string, unknown>;
    last_checked_at: string;
    status_since: string;
  }>;
  recent_checks: Array<{
    id: string;
    checked_at: string;
    region: string;
    status: number;
    latency_ms: number;
    dns_ms: number | null;
    tcp_ms: number | null;
    tls_ms: number | null;
    ttfb_ms: number | null;
    status_code: number | null;
    error: string | null;
    metadata: Record<string, unknown>;
  }>;
  daily_bars: DailyUptimeBar[];
  region_percentiles: RegionPercentileRow[];
  latency_buckets: LatencyBucketRow[];
  channel_ids: string[];
  uptime_24h: number | null;
  uptime_30d: number | null;
  avg_latency_24h: number | null;
  p50_latency_24h: number | null;
  p90_latency_24h: number | null;
  p95_latency_24h: number | null;
  p99_latency_24h: number | null;
}

export interface WorkerItem {
  id: string;
  org_id: string | null;
  name: string;
  region: string;
  token_prefix: string;
  version: string | null;
  hostname: string | null;
  capabilities: string[];
  online: boolean;
  active_monitors: number;
  spooled_results: number;
  last_seen_at: string | null;
  created_at: string;
}

export interface IncidentItem {
  id: string;
  org_id: string;
  monitor_id: string | null;
  title: string;
  status: string;
  severity: string;
  auto_created: boolean;
  cause: string | null;
  started_at: string;
  acknowledged_at: string | null;
  resolved_at: string | null;
  created_by: string | null;
  updated_at: string;
}

export interface IncidentDetail extends IncidentItem {
  updates: Array<{
    id: string;
    incident_id: string;
    status: string;
    message: string;
    created_by: string | null;
    created_at: string;
  }>;
}

export interface ChannelItem {
  id: string;
  org_id: string;
  name: string;
  channel_type: string;
  config: Record<string, unknown>;
  enabled: boolean;
  created_at: string;
}

/** A monitor as `GET /api/v1/channels/{id}/monitors` lists it. */
export interface ChannelMonitorRef {
  id: string;
  name: string;
  monitor_type: string;
  status: string;
  paused: boolean;
}

/** Monitors that alert through a channel: attached ones, and (while enabled) the monitors
 * without a channel of their own, which alert every enabled channel. */
export interface ChannelUsage {
  channel_id: string;
  enabled: boolean;
  attached: ChannelMonitorRef[];
  fallback: ChannelMonitorRef[];
}

export interface AlertManagerIntegrationItem {
  id: string;
  org_id: string;
  name: string;
  integration_type: string;
  token_prefix: string;
  auto_resolve: boolean;
  severity_map: Record<string, string>;
  title_template: string | null;
  default_monitor_id: string | null;
  enabled: boolean;
  created_at: string;
  webhook_url: string;
}

export interface CreateAlertManagerResponse {
  integration: AlertManagerIntegrationItem;
  raw_token: string;
  webhook_url: string;
}

export interface StatusPageItem {
  id: string;
  org_id: string;
  slug: string;
  title: string;
  description: string | null;
  custom_domain: string | null;
  /** Set once the DNS TXT record was confirmed; until then the domain does not serve the page. */
  custom_domain_verified_at: string | null;
  /** TXT record that proves ownership of `custom_domain` (null without a domain). */
  custom_domain_record_name: string | null;
  custom_domain_record_value: string | null;
  theme: string;
  layout_theme: string;
  bar_style: string;
  bar_days: number;
  sections_collapsible_default: boolean;
  sections_collapsed_default: boolean;
  accent_color: string | null;
  logo_url: string | null;
  favicon_url: string | null;
  custom_css: string | null;
  footer_text: string | null;
  hide_powered_by: boolean;
  published: boolean;
  password_protected: boolean;
  uptime_precision: number;
  created_at: string;
  updated_at: string;
}

export interface StatusPageStructureMonitor {
  monitor_id: string;
  monitor_name: string;
  monitor_type: string;
  status: string;
  display_name: string | null;
  sort_order: number;
}

export interface StatusPageStructureSection {
  id: string | null;
  name: string;
  sort_order: number;
  collapsible: boolean;
  collapsed_by_default: boolean;
  monitors: StatusPageStructureMonitor[];
}

export interface StatusPageStructureResponse {
  status_page_id: string;
  sections: StatusPageStructureSection[];
}

export interface MaintenanceItem {
  id: string;
  status_page_id: string | null;
  title: string;
  description: string | null;
  starts_at: string;
  ends_at: string;
  monitor_ids: string[];
  created_at: string;
  /** Subscribers get the scheduled, started and completed notices (1.0.7 and later). */
  notify_subscribers: boolean;
}

export interface SubscriberItem {
  id: string;
  subscriber_type: "email" | "webhook";
  email: string | null;
  webhook_url: string | null;
  verified: boolean;
  created_at: string;
}

export interface ApiTokenItem {
  id: string;
  name: string;
  token_prefix: string;
  role: string;
  last_used_at: string | null;
  expires_at: string | null;
  created_at: string;
}

export interface CreateApiTokenResponse {
  token: ApiTokenItem;
  raw_token: string;
}

export interface ImportMonitorsResponse {
  format_detected: string;
  dry_run: boolean;
  imported_count: number;
  monitors: Array<{
    name: string;
    interval_secs: number;
    config: { type: string; [key: string]: unknown };
    tags: string[];
    paused: boolean;
  }>;
  skipped: Array<{
    name: string;
    reason: string;
  }>;
}

export interface PublicStatusLockedPayload {
  password_required: true;
  slug: string;
  title: string;
  description: string | null;
  theme: string;
  accent_color: string | null;
  logo_url: string | null;
  footer_text: string | null;
  hide_powered_by: boolean;
}

export interface PublicComponentItem {
  monitor_id: string;
  name: string;
  monitor_type: string;
  group_name: string;
  status: string;
  uptime_90d: number | null;
  daily_bars: DailyUptimeBar[];
}

export interface PublicSectionItem {
  id: string | null;
  name: string;
  sort_order: number;
  collapsible: boolean;
  collapsed_by_default: boolean;
  overall_status: string;
  uptime_pct: number | null;
  components: PublicComponentItem[];
}

export interface PublicStatusPayload {
  slug: string;
  title: string;
  /** Set by the members-only preview endpoint for unpublished pages. */
  preview?: boolean;
  published?: boolean;
  description: string | null;
  custom_domain: string | null;
  theme: string;
  layout_theme: string;
  bar_style: string;
  bar_days: number;
  sections_collapsible_default: boolean;
  sections_collapsed_default: boolean;
  accent_color: string | null;
  logo_url: string | null;
  favicon_url: string | null;
  custom_css: string | null;
  footer_text: string | null;
  hide_powered_by: boolean;
  password_protected: boolean;
  uptime_precision: number;
  overall_status: string;
  updated_at: string;
  sections: PublicSectionItem[];
  components: PublicComponentItem[];
  active_incidents: Array<{
    id: string;
    title: string;
    status: string;
    severity: string;
    cause: string | null;
    started_at: string;
    resolved_at: string | null;
  }>;
  recent_incidents: Array<{
    id: string;
    title: string;
    status: string;
    severity: string;
    cause: string | null;
    started_at: string;
    resolved_at: string | null;
  }>;
  maintenances: Array<{
    id: string;
    title: string;
    description: string | null;
    starts_at: string;
    ends_at: string;
  }>;
}

export interface AdminStats {
  total_users: number;
  total_organizations: number;
  total_monitors: number;
  total_workers: number;
  online_workers: number;
  checks_last_24h: number;
}

export interface AdminUser {
  id: string;
  name: string;
  email: string;
  role: string | null;
  banned: boolean | null;
  created_at: string;
  org_count: number;
}

export interface AdminOrg {
  id: string;
  name: string;
  slug: string | null;
  created_at: string;
  member_count: number;
  monitor_count: number;
}

let selectedOrgId: string | null = null;
export function setApiOrganizationId(orgId: string | null) {
  selectedOrgId = orgId;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers || {});
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (selectedOrgId) {
    headers.set("X-Organization-Id", selectedOrgId);
  }
  const res = await fetch(path, {
    ...init,
    headers,
    credentials: "include",
  });
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    // JSON `{ error }` from the API; plain text from body rejections (e.g. axum's 422).
    const text = await res.text().catch(() => "");
    try {
      const data = JSON.parse(text);
      if (data?.error) msg = data.error;
    } catch {
      if (text.trim() && text.length < 300) msg = text.trim();
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}
