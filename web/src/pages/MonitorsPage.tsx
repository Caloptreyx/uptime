import {
  ChevronDown,
  Download,
  ExternalLink,
  FolderPlus,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Upload,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { EmptyState } from "../components/EmptyState";
import { KindBullet } from "../components/KindBullet";
import { Menu, type MenuEntry } from "../components/Menu";
import { Notice } from "../components/Notice";
import { PageHeader } from "../components/PageHeader";
import { RouteLine, slotState } from "../components/RouteLine";
import { StatusBadge, StatusGlyph, StatusText, type UiState, stateLabel, uiState } from "../components/StatusBadge";
import { type MonitorItem, type MonitorTagItem, api } from "../lib/api";
import { formatDateTime, formatPct, plural } from "../lib/format";
import { useMonitorData } from "../lib/monitor-data";
import { groupMonitors } from "../lib/monitor-groups";
import { type MonitorTypeMeta, getMonitorTypeMeta } from "../lib/monitor-types";
import { relativeTime } from "../lib/time";
import { ImportDialog } from "./monitors/ImportDialog";
import { OrganizeDialog, groupPath } from "./monitors/OrganizeDialog";
import "../styles/monitors.css";

const CATEGORIES: Array<[MonitorTypeMeta["category"], string]> = [
  ["Web & Synthetic", "Web and synthetic"],
  ["Network & Protocol", "Network"],
  ["Game Servers", "Game servers"],
  ["Security & Push", "Certificates and push"],
];

const STATES: UiState[] = ["down", "degraded", "maintenance", "pending", "up", "paused"];

interface Filters {
  state: UiState | null;
  category: string | null;
  group: string | null;
  tag: string | null;
}

const NO_FILTERS: Filters = { state: null, category: null, group: null, tag: null };

export function MonitorsPage({ liveTick }: { liveTick: number }) {
  const { monitors: shared, groups, history, error: loadError, reload } = useMonitorData();
  const monitors = useMemo(() => shared ?? [], [shared]);
  const navigate = useNavigate();
  const [tags, setTags] = useState<MonitorTagItem[]>([]);
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<{ text: string; failed?: boolean } | null>(null);
  const noticeTimer = useRef<number | undefined>(undefined);
  const [organizing, setOrganizing] = useState(false);
  const [importing, setImporting] = useState(false);

  const loadTags = () => {
    api<MonitorTagItem[]>("/api/v1/tags").then(setTags).catch(() => {});
  };
  /** Monitors and groups come from the shared store; tags are this page's own. */
  const load = () => {
    reload();
    loadTags();
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: liveTick drives refreshes
  useEffect(loadTags, [liveTick]);
  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);

  const announce = (text: string, failed?: boolean) => {
    setNotice({ text, failed });
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), failed ? 8000 : 4000);
  };

  const act = async (request: () => Promise<unknown>, done: string | null, fallback: string) => {
    try {
      await request();
      if (done) announce(done);
      return true;
    } catch (err) {
      announce(err instanceof Error ? err.message : fallback, true);
      return false;
    }
  };

  const patch = async (m: MonitorItem, body: object, done: string | null) => {
    if (await act(() => api(`/api/v1/monitors/${m.id}`, { method: "PATCH", body: JSON.stringify(body) }), done, "Could not update the monitor."))
      load();
  };

  const exportJson = () =>
    act(
      async () => {
        const doc = await api<Record<string, unknown>>("/api/v1/config/export");
        const url = URL.createObjectURL(new Blob([`${JSON.stringify(doc, null, 2)}\n`], { type: "application/json" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = "uptime-monitors.json";
        a.click();
        URL.revokeObjectURL(url);
      },
      "Exported uptime-monitors.json.",
      "Export failed.",
    );

  const tagColors = useMemo(() => new Map(tags.map((t) => [t.name.toLowerCase(), t.color])), [tags]);

  // How many monitors sit behind each filter value.
  const facets = useMemo(() => {
    const state = new Map<string, number>();
    const category = new Map<string, number>();
    const group = new Map<string, number>();
    const tag = new Map<string, number>();
    const add = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
    for (const m of monitors) {
      add(state, uiState(m.status, m.paused));
      add(category, getMonitorTypeMeta(m.monitor_type).category);
      add(group, m.group_id ?? "");
      for (const t of new Set(m.tags.map((x) => x.toLowerCase()))) add(tag, t);
    }
    return { state, category, group, tag };
  }, [monitors]);

  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filtered = monitors.filter((m) => {
    const meta = getMonitorTypeMeta(m.monitor_type);
    if (filters.state && uiState(m.status, m.paused) !== filters.state) return false;
    if (filters.category && meta.category !== filters.category) return false;
    if (filters.group !== null && (m.group_id ?? "") !== filters.group) return false;
    if (filters.tag && !m.tags.some((t) => t.toLowerCase() === filters.tag)) return false;
    if (words.length === 0) return true;
    const hay = `${m.name} ${meta.label} ${meta.shortCode} ${m.tags.join(" ")}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  const active = Object.values(filters).filter((v) => v !== null).length;
  const clear = () => {
    setFilters(NO_FILTERS);
    setSearch("");
  };
  const toggle = (key: keyof Filters, value: string) =>
    setFilters((f) => ({ ...f, [key]: f[key] === value ? null : value }));

  const rowMenu = (m: MonitorItem): MenuEntry[] => [
    { label: "Open monitor", icon: ExternalLink, to: `/monitors/${m.id}` },
    { label: "Edit monitor", icon: Pencil, to: `/monitors/${m.id}/edit` },
    ...(m.monitor_type !== "heartbeat" && !m.paused
      ? [
          {
            label: "Check now",
            icon: RefreshCw,
            onSelect: () => {
              void act(
                () => api(`/api/v1/monitors/${m.id}/trigger`, { method: "POST" }),
                `Check queued for ${m.name}.`,
                "Could not queue the check.",
              );
            },
          },
        ]
      : []),
    {
      label: m.paused ? "Resume checks" : "Pause checks",
      icon: m.paused ? Play : Pause,
      onSelect: () => patch(m, { paused: !m.paused }, m.paused ? `${m.name} resumed.` : `${m.name} paused.`),
    },
    ...(groups.length > 0
      ? [
          { separator: true } as const,
          { heading: "Move to group" },
          { label: "No group", checked: !m.group_id, onSelect: () => patch(m, { clear_group: true }, null) },
          ...groups.map((g) => ({
            label: groupPath(g, groups),
            checked: m.group_id === g.id,
            onSelect: () => patch(m, { group_id: g.id }, null),
          })),
        ]
      : []),
  ];

  /** The whole row opens the monitor; links, buttons and the row menu keep their own clicks. */
  const openRow = (e: React.MouseEvent<HTMLTableRowElement>, id: string) => {
    const target = e.target as HTMLElement;
    if (!e.currentTarget.contains(target)) return; // clicks inside the portalled menu
    if (target.closest("a, button, [role='menu']")) return;
    if (window.getSelection()?.toString()) return;
    navigate(`/monitors/${id}`);
  };

  const row = (m: MonitorItem) => {
    const state = uiState(m.status, m.paused);
    const pages = m.status_page_count ?? 0;
    const last = m.monitor_type === "heartbeat" ? (m.last_heartbeat_at ?? m.last_checked_at) : m.last_checked_at;
    const tls = m.ssl_days_remaining;
    return (
      <tr key={m.id} onClick={(e) => openRow(e, m.id)}>
        <td className="ml-name">
          <KindBullet type={m.monitor_type} />
          <span className="grid min-w-0">
            <Link to={`/monitors/${m.id}`} className="ml-link">
              {m.name}
            </Link>
            <span className="ml-meta" title={[getMonitorTypeMeta(m.monitor_type).label, ...m.tags].join(", ")}>
              <span>{getMonitorTypeMeta(m.monitor_type).label}</span>
              {m.tags.slice(0, 1).map((t) => (
                <span key={t}>
                  <span
                    className="ml-tag"
                    style={{ backgroundColor: tagColors.get(t.toLowerCase()) ?? "var(--p-muted)" }}
                    aria-hidden="true"
                  />
                  {t}
                </span>
              ))}
              {m.tags.length > 1 && <span className="shrink-0">+{m.tags.length - 1}</span>}
            </span>
          </span>
        </td>
        <td className="ml-state">
          {state === "up" || state === "paused" || state === "pending" ? (
            <StatusText state={state} />
          ) : (
            <StatusBadge state={state} />
          )}
        </td>
        <td className="ml-route">
          <RouteLine states={history.get(m.id)?.map(slotState)} height={18} />
        </td>
        <td className="ml-num" data-short="24h">
          {formatPct(m.uptime_24h)}
        </td>
        <td className="ml-num" data-short="avg">
          {m.avg_latency_24h != null ? `${Math.round(m.avg_latency_24h)} ms` : "n/a"}
        </td>
        <td className="ml-num ml-wide">
          {tls != null && (
            <span
              className={tls <= 14 ? "font-semibold" : undefined}
              style={tls <= 14 ? { color: `var(--st-${tls <= 7 ? "down" : "warn"})` } : undefined}
              title={m.ssl_expires_at ? `Certificate expires ${formatDateTime(m.ssl_expires_at)}` : undefined}
            >
              {plural(tls, "day")}
            </span>
          )}
        </td>
        <td className="ml-num ml-wide">{pages > 0 ? pages : <span className="pg-muted">None</span>}</td>
        <td className="ml-num pg-muted" title={last ? formatDateTime(last) : undefined}>
          {last ? relativeTime(last) : "Never"}
        </td>
        <td className="ml-act">
          <Menu
            label={`Actions for ${m.name}`}
            triggerLabel={`Actions for ${m.name}`}
            triggerClassName="pg-icon-btn"
            align="end"
            items={rowMenu(m)}
          >
            <MoreHorizontal aria-hidden="true" />
          </Menu>
        </td>
      </tr>
    );
  };

  const addMonitor = (
    <Link to="/monitors/new" className="pg-btn pg-btn--primary">
      Add monitor
    </Link>
  );

  let body: ReactNode;
  if (shared === null) {
    body = (
      <div className="pg-panel space-y-5 p-5" role="status" aria-label="Loading monitors">
        {Array.from({ length: 9 }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton rows
          <div key={i} className="pg-skeleton h-6" />
        ))}
      </div>
    );
  } else if (monitors.length === 0) {
    body = (
      <div className="pg-panel">
        {loadError ? (
          <div role="alert">
            <EmptyState
              title="Monitors did not load"
              action={
                <button type="button" onClick={load} className="pg-btn pg-btn--primary">
                  Try again
                </button>
              }
            >
              {loadError}. Check that the server is reachable.
            </EmptyState>
          </div>
        ) : (
          <EmptyState title="No monitors yet" action={addMonitor}>
            Watch a website, API, port, certificate, game server or cron job. To move from Uptime Kuma, use Import
            JSON in the More menu.
          </EmptyState>
        )}
      </div>
    );
  } else if (filtered.length === 0) {
    body = (
      <div className="pg-panel">
        <EmptyState
          title="No monitor matches"
          action={
            <button type="button" onClick={clear} className="pg-btn pg-btn--secondary">
              Clear filters
            </button>
          }
        >
          Try another state, kind, tag or search word.
        </EmptyState>
      </div>
    );
  } else {
    body = (
      <div className="space-y-3">
        {groupMonitors(filtered, groups).map((g) => {
          const key = g.id || "loose";
          const isClosed = closed.has(key);
          const source = groups.find((x) => x.id === g.id);
          return (
            <section key={key} className="pg-panel overflow-hidden" aria-label={g.name}>
              <h2>
                <button
                  type="button"
                  className="ml-group"
                  aria-expanded={!isClosed}
                  onClick={() =>
                    setClosed((prev) => {
                      const next = new Set(prev);
                      if (!next.delete(key)) next.add(key);
                      return next;
                    })
                  }
                >
                  {source ? groupPath(source, groups) : g.name}
                  <span className="pg-muted pg-num font-medium">{g.monitors.length}</span>
                  <ChevronDown aria-hidden="true" />
                </button>
              </h2>
              {!isClosed && (
                <table className="pg-table ml-table">
                  <thead>
                    <tr>
                      <th scope="col">Monitor</th>
                      <th scope="col">State</th>
                      <th scope="col">Last 24 hours</th>
                      <th scope="col">Uptime</th>
                      <th scope="col">Response</th>
                      <th scope="col" className="ml-wide">Certificate</th>
                      <th scope="col" className="ml-wide" title="Status pages that show it">Pages</th>
                      <th scope="col">Checked</th>
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>{g.monitors.map(row)}</tbody>
                </table>
              )}
            </section>
          );
        })}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Monitors"
        actions={
          <>
            <Menu
              label="More monitor actions"
              triggerClassName="pg-btn pg-btn--secondary"
              align="end"
              items={[
                { label: "Groups and tags", icon: FolderPlus, onSelect: () => setOrganizing(true) },
                { label: "Import JSON", icon: Upload, onSelect: () => setImporting(true) },
                { label: "Export JSON", icon: Download, onSelect: () => void exportJson() },
              ]}
            >
              More
              <ChevronDown aria-hidden="true" />
            </Menu>
            {monitors.length > 0 && addMonitor}
          </>
        }
      />

      <div className="ml-toast" aria-live="polite">
        {notice && (
          <Notice tone={notice.failed ? "down" : undefined} onDismiss={() => setNotice(null)}>
            {notice.text}
          </Notice>
        )}
      </div>

      <div className={monitors.length > 0 ? "ml-layout" : undefined}>
        {monitors.length > 0 && (
          <aside className="ml-facets" aria-label="Filter monitors">
            <div className="flex gap-2">
              <div className="relative min-w-0 flex-1">
                <label htmlFor="monitor-search" className="sr-only">
                  Search monitors
                </label>
                <Search className="pointer-events-none absolute left-3 top-1/2 h-[18px] w-[18px] -translate-y-1/2" aria-hidden="true" />
                <input
                  id="monitor-search"
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Name, kind or tag"
                  className="pg-input pl-10"
                />
              </div>
              <button
                type="button"
                className="pg-btn pg-btn--secondary xl:hidden"
                aria-expanded={filtersOpen}
                aria-controls="monitor-facets"
                onClick={() => setFiltersOpen((v) => !v)}
              >
                <SlidersHorizontal aria-hidden="true" />
                Filter{active > 0 ? ` (${active})` : ""}
              </button>
            </div>
            <div id="monitor-facets" className="ml-facets__body" data-open={filtersOpen}>
              <Facet title="State">
                {STATES.filter((s) => facets.state.has(s) || filters.state === s).map((s) => (
                  <FacetRow key={s} on={filters.state === s} n={facets.state.get(s) ?? 0} onClick={() => toggle("state", s)}>
                    <StatusGlyph state={s} />
                    {stateLabel(s)}
                  </FacetRow>
                ))}
              </Facet>
              {groups.length > 0 && (
                <Facet title="Group">
                  {[...groups, null].map((g) => {
                    const id = g?.id ?? "";
                    const n = facets.group.get(id) ?? 0;
                    return n === 0 && filters.group !== id ? null : (
                      <FacetRow key={id} on={filters.group === id} n={n} onClick={() => toggle("group", id)}>
                        {g ? groupPath(g, groups) : "No group"}
                      </FacetRow>
                    );
                  })}
                </Facet>
              )}
              <Facet title="Kind">
                {CATEGORIES.filter(([c]) => facets.category.has(c)).map(([c, label]) => (
                  <FacetRow
                    key={c}
                    on={filters.category === c}
                    n={facets.category.get(c) ?? 0}
                    onClick={() => toggle("category", c)}
                  >
                    {label}
                  </FacetRow>
                ))}
              </Facet>
              {facets.tag.size > 0 && (
                <Facet title="Tag">
                  {[...facets.tag].sort(([a], [b]) => a.localeCompare(b)).map(([t, n]) => (
                    <FacetRow key={t} on={filters.tag === t} n={n} onClick={() => toggle("tag", t)}>
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: tagColors.get(t) ?? "var(--p-muted)" }}
                        aria-hidden="true"
                      />
                      {t}
                    </FacetRow>
                  ))}
                </Facet>
              )}
            </div>
            {(active > 0 || words.length > 0) && (
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1" aria-live="polite">
                <span className="pg-num">
                  {filtered.length} of {plural(monitors.length, "monitor")}
                </span>
                <button type="button" onClick={clear} className="pg-link">
                  Clear filters
                </button>
              </p>
            )}
          </aside>
        )}
        <div className="min-w-0">{body}</div>
      </div>

      <OrganizeDialog open={organizing} onClose={() => setOrganizing(false)} groups={groups} tags={tags} onChanged={load} />
      <ImportDialog open={importing} onClose={() => setImporting(false)} onImported={load} />
    </div>
  );
}

function Facet({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="ml-facet">
      <legend>{title}</legend>
      {children}
    </fieldset>
  );
}

function FacetRow({ on, n, onClick, children }: { on: boolean; n: number; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="ml-facet__row" aria-pressed={on} onClick={onClick}>
      <span className="flex min-w-0 items-center gap-2.5 truncate">{children}</span>
      <span className="pg-num">{n}</span>
    </button>
  );
}
