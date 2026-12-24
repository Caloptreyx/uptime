import { type UiState, uiState } from "../../components/StatusBadge";
import type {
  DailyUptimeBar,
  MonitorHistoryResponse,
  MonitorItem,
  PublicSectionItem,
  PublicStatusPayload,
  StatusPageItem,
  StatusPageStructureResponse,
} from "../../lib/api";
import type { BarStyleId, LayoutId } from "./pickers";

interface DraftMonitor {
  monitor_id: string;
  display_name: string;
}

export interface DraftSection {
  /** Local identity; not sent. */
  key: string;
  name: string;
  collapsible: boolean;
  collapsed_by_default: boolean;
  monitors: DraftMonitor[];
}

/** Everything about a page except its sections, named as the API names it. */
export interface PageDraft {
  title: string;
  description: string;
  custom_domain: string;
  theme: string;
  layout_theme: LayoutId;
  bar_style: BarStyleId;
  bar_days: number;
  sections_collapsible_default: boolean;
  sections_collapsed_default: boolean;
  accent_color: string;
  logo_url: string;
  favicon_url: string;
  footer_text: string;
  custom_css: string;
  hide_powered_by: boolean;
  published: boolean;
  uptime_precision: number;
}

export const NEW_PAGE: PageDraft = {
  title: "",
  description: "",
  custom_domain: "",
  theme: "forest",
  layout_theme: "classic",
  bar_style: "bars",
  bar_days: 90,
  sections_collapsible_default: true,
  sections_collapsed_default: false,
  accent_color: "",
  logo_url: "",
  favicon_url: "",
  footer_text: "",
  custom_css: "",
  hide_powered_by: false,
  published: true,
  uptime_precision: 2,
};

export function draftFrom(p: StatusPageItem): PageDraft {
  return {
    title: p.title,
    description: p.description ?? "",
    custom_domain: p.custom_domain ?? "",
    theme: p.theme || NEW_PAGE.theme,
    layout_theme: (p.layout_theme as LayoutId) || NEW_PAGE.layout_theme,
    bar_style: (p.bar_style as BarStyleId) || NEW_PAGE.bar_style,
    bar_days: p.bar_days ?? NEW_PAGE.bar_days,
    sections_collapsible_default: p.sections_collapsible_default ?? true,
    sections_collapsed_default: p.sections_collapsed_default ?? false,
    accent_color: p.accent_color ?? "",
    logo_url: p.logo_url ?? "",
    favicon_url: p.favicon_url ?? "",
    footer_text: p.footer_text ?? "",
    custom_css: p.custom_css ?? "",
    hide_powered_by: p.hide_powered_by,
    published: p.published,
    uptime_precision: p.uptime_precision ?? 2,
  };
}

let nextKey = 0;

export function newSection(name: string, defaults: PageDraft): DraftSection {
  nextKey += 1;
  return {
    key: `new-${nextKey}`,
    name,
    collapsible: defaults.sections_collapsible_default,
    collapsed_by_default: defaults.sections_collapsed_default,
    monitors: [],
  };
}

export function sectionsFrom(res: StatusPageStructureResponse): DraftSection[] {
  return res.sections.map((s, i) => ({
    key: s.id ?? `saved-${i}`,
    name: s.name,
    collapsible: s.collapsible,
    collapsed_by_default: s.collapsed_by_default,
    monitors: s.monitors.map((m) => ({ monitor_id: m.monitor_id, display_name: m.display_name ?? "" })),
  }));
}

/** The body the structure endpoint and page creation take. */
export function sectionsBody(sections: DraftSection[]) {
  return sections.map((s, i) => ({
    name: s.name.trim() || "Services",
    sort_order: i,
    collapsible: s.collapsible,
    collapsed_by_default: s.collapsed_by_default,
    monitors: s.monitors.map((m, j) => ({
      monitor_id: m.monitor_id,
      display_name: m.display_name.trim() || null,
      sort_order: j,
    })),
  }));
}

/** URL slug from a page title: lowercase ASCII words joined by single hyphens. */
export function slugify(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
}

/** Daily bars per monitor, computed like the public page does: up and degraded checks count as up. */
export function barsByMonitor(history: MonitorHistoryResponse | null): Map<string, DailyUptimeBar[]> {
  const out = new Map<string, DailyUptimeBar[]>();
  if (!history) return out;
  const start = new Date(history.start).getTime();
  for (const m of history.monitors) {
    out.set(
      m.monitor_id,
      m.slots.map((s, i) => {
        const up = s ? s.up + s.degraded : 0;
        return {
          day: new Date(start + i * history.bucket_secs * 1000).toISOString(),
          total_checks: s?.total ?? 0,
          up_checks: up,
          down_checks: s?.down ?? 0,
          uptime_pct: s?.total ? (up / s.total) * 100 : 0,
          avg_latency_ms: s?.avg_ms ?? 0,
        };
      }),
    );
  }
  return out;
}

const OVERALL: Partial<Record<UiState, string>> = {
  down: "partial_outage",
  degraded: "degraded_performance",
  maintenance: "under_maintenance",
};

function overall(statuses: UiState[]): string {
  const worst = (["down", "degraded", "maintenance"] as const).find((s) => statuses.includes(s));
  return (worst && OVERALL[worst]) || "operational";
}

const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

/** The public payload an unsaved draft would produce, for the editor's preview. */
export function previewPayload(
  slug: string,
  draft: PageDraft,
  sections: DraftSection[],
  monitors: MonitorItem[],
  bars: Map<string, DailyUptimeBar[]>,
  saved: PublicStatusPayload | null,
): PublicStatusPayload {
  const byId = new Map(monitors.map((m) => [m.id, m]));
  const states: UiState[] = [];
  const built = sections.map((s, i): PublicSectionItem => {
    const components = s.monitors.flatMap((entry) => {
      const m = byId.get(entry.monitor_id);
      if (!m) return [];
      const days = (bars.get(m.id) ?? []).slice(-draft.bar_days);
      const total = days.reduce((sum, d) => sum + d.total_checks, 0);
      return [
        {
          monitor_id: m.id,
          name: entry.display_name.trim() || m.name,
          monitor_type: m.monitor_type,
          group_name: s.name,
          status: uiState(m.status, m.paused),
          uptime_90d: total ? (days.reduce((sum, d) => sum + d.up_checks, 0) / total) * 100 : null,
          daily_bars: days,
        },
      ];
    });
    const own = components.map((c) => uiState(c.status));
    states.push(...own);
    return {
      id: s.key,
      name: s.name.trim() || "Services",
      sort_order: i,
      collapsible: s.collapsible,
      collapsed_by_default: s.collapsed_by_default,
      overall_status: overall(own),
      uptime_pct: mean(components.map((c) => c.uptime_90d).filter((v): v is number => v != null)),
      components,
    };
  });
  return {
    ...draft,
    slug,
    title: draft.title.trim() || "Your status page",
    description: draft.description.trim() || null,
    custom_domain: draft.custom_domain || null,
    accent_color: /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(draft.accent_color.trim()) ? draft.accent_color.trim() : null,
    logo_url: draft.logo_url.trim() || null,
    favicon_url: null,
    custom_css: draft.custom_css.trim() || null,
    footer_text: draft.footer_text.trim() || null,
    password_protected: false,
    overall_status: overall(states),
    updated_at: saved?.updated_at ?? new Date().toISOString(),
    sections: built,
    components: built.flatMap((s) => s.components),
    active_incidents: saved?.active_incidents ?? [],
    recent_incidents: saved?.recent_incidents ?? [],
    maintenances: saved?.maintenances ?? [],
  };
}
