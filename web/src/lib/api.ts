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
  status: string;
  paused: boolean;
  revision: number;
  heartbeat_token: string | null;
  heartbeat_url: string | null;
  last_heartbeat_at: string | null;
  last_checked_at: string | null;
  status_since: string;
  created_at: string;
  updated_at: string;
  uptime_24h: number | null;
  avg_latency_24h: number | null;
}

export interface DailyUptimeBar {
  day: string;
  total_checks: number;
  up_checks: number;
  down_checks: number;
  uptime_pct: number;
  avg_latency_ms: number;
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
  channel_ids: string[];
  uptime_24h: number | null;
  uptime_30d: number | null;
  avg_latency_24h: number | null;
  p95_latency_24h: number | null;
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

export interface StatusPageItem {
  id: string;
  org_id: string;
  slug: string;
  title: string;
  description: string | null;
  custom_domain: string | null;
  theme: string;
  accent_color: string | null;
  logo_url: string | null;
  custom_css: string | null;
  footer_text: string | null;
  hide_powered_by: boolean;
  published: boolean;
  created_at: string;
  updated_at: string;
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
}

export interface SubscriberItem {
  id: string;
  email: string;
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

export interface PublicStatusPayload {
  slug: string;
  title: string;
  description: string | null;
  custom_domain: string | null;
  theme: string;
  accent_color: string | null;
  logo_url: string | null;
  custom_css: string | null;
  footer_text: string | null;
  hide_powered_by: boolean;
  overall_status: string;
  updated_at: string;
  components: Array<{
    monitor_id: string;
    name: string;
    monitor_type: string;
    group_name: string;
    status: string;
    uptime_90d: number | null;
    daily_bars: DailyUptimeBar[];
  }>;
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
    try {
      const data = await res.json();
      if (data?.error) msg = data.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}
