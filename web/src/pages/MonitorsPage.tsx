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
  RotateCw,
  Search,
  SearchX,
  ShieldCheck,
  Activity,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowGlyph } from "../components/BrandMark";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { Menu, type MenuEntry } from "../components/Menu";
import { groupMonitors } from "../components/MonitorListPane";
import { PageHeader } from "../components/PageHeader";
import {
  STATE_RANK,
  StatusGlyph,
  StatusText,
  type UiState,
  stateLabel,
  uiState,
} from "../components/StatusBadge";
import { TickStrip } from "../components/TickStrip";
import {
  type ImportMonitorsResponse,
  type MonitorGroupItem,
  type MonitorItem,
  type MonitorTagItem,
  api,
} from "../lib/api";
import { formatPct } from "../lib/format";
import { useMonitorData } from "../lib/monitor-data";
import { getMonitorTypeMeta } from "../lib/monitor-types";
import { relativeTime } from "../lib/time";
import "../styles/overview.css";

/** Category value (matches MonitorTypeMeta.category) and its sentence-case label. */
const CATEGORIES = [
  ["All", "All kinds"],
  ["Web & Synthetic", "Web & synthetic"],
  ["Network & Protocol", "Network"],
  ["Game Servers", "Game servers"],
  ["Security & Push", "Security & push"],
] as const;

/** State filter chips; states without monitors are hidden (except All). */
const STATE_FILTERS: Array<UiState | "all"> = [
  "all",
  "down",
  "degraded",
  "maintenance",
  "pending",
  "up",
  "paused",
];

/** Friendly names for the importer's `format_detected` ids. */
const IMPORT_FORMAT_NAMES: Record<string, string> = {
  uptime_kuma: "Uptime Kuma",
  uptimekit: "UptimeKit",
  uptime: "Uptime JSON",
};

/** Tag colors are stored with the tag, so they stay literal values. */
const TAG_SWATCHES = [
  ["#c6f19d", "Lime"],
  ["#7ec8e3", "Sky"],
  ["#f3c969", "Amber"],
  ["#f2726f", "Coral"],
  ["#9aa39a", "Gray"],
] as const;

export function MonitorsPage({ liveTick }: { liveTick: number }) {
  const { monitors: shared, groups, history, error: loadError, reload } = useMonitorData();
  const monitors = shared ?? [];
  const loaded = shared !== null;
  const navigate = useNavigate();
  const [tags, setTags] = useState<MonitorTagItem[]>([]);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<string>("All");
  const [stateFilter, setStateFilter] = useState<UiState | "all">("all");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<number | undefined>(undefined);
  const searchRef = useRef<HTMLInputElement>(null);

  // Groups & tags manager
  const [showOrganize, setShowOrganize] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupParent, setNewGroupParent] = useState("");
  const [newTagName, setNewTagName] = useState("");
  const [newTagColor, setNewTagColor] = useState<string>(TAG_SWATCHES[0][0]);
  const [groupToDelete, setGroupToDelete] = useState<MonitorGroupItem | null>(null);

  // Import panel
  const [showImport, setShowImport] = useState(false);
  const [importFormat, setImportFormat] = useState("auto");
  const [importJson, setImportJson] = useState("");
  const [importPreview, setImportPreview] = useState<ImportMonitorsResponse | null>(null);
  const [importErr, setImportErr] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);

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
  const announce = (msg: string) => {
    setNotice(msg);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 4000);
  };

  const togglePause = async (m: MonitorItem) => {
    try {
      await api(`/api/v1/monitors/${m.id}`, {
        method: "PATCH",
        body: JSON.stringify({ paused: !m.paused }),
      });
      announce(m.paused ? `${m.name} resumed.` : `${m.name} paused.`);
      load();
    } catch (err) {
      announce(err instanceof Error ? err.message : "Could not update the monitor.");
    }
  };

  const triggerNow = async (m: MonitorItem) => {
    try {
      await api(`/api/v1/monitors/${m.id}/trigger`, { method: "POST" });
      announce(`Check queued for ${m.name}.`);
    } catch (err) {
      announce(err instanceof Error ? err.message : "Could not queue the check.");
    }
  };

  const assignGroup = async (monitorId: string, groupId: string) => {
    try {
      await api(`/api/v1/monitors/${monitorId}`, {
        method: "PATCH",
        body: JSON.stringify(groupId ? { group_id: groupId } : { clear_group: true }),
      });
      load();
    } catch (err) {
      announce(err instanceof Error ? err.message : "Could not move the monitor.");
    }
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGroupName.trim()) return;
    try {
      await api("/api/v1/groups", {
        method: "POST",
        body: JSON.stringify({ name: newGroupName.trim(), parent_id: newGroupParent || null }),
      });
      setNewGroupName("");
      setNewGroupParent("");
      load();
    } catch (err) {
      announce(err instanceof Error ? err.message : "Could not create the group.");
    }
  };

  const confirmDeleteGroup = async () => {
    if (!groupToDelete) return;
    try {
      await api(`/api/v1/groups/${groupToDelete.id}`, { method: "DELETE" });
      load();
    } catch (err) {
      announce(err instanceof Error ? err.message : "Could not delete the group.");
    } finally {
      setGroupToDelete(null);
    }
  };

  const handleCreateTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTagName.trim()) return;
    try {
      await api("/api/v1/tags", {
        method: "POST",
        body: JSON.stringify({ name: newTagName.trim().toLowerCase(), color: newTagColor }),
      });
      setNewTagName("");
      load();
    } catch (err) {
      announce(err instanceof Error ? err.message : "Could not create the tag.");
    }
  };

  const handleDeleteTag = async (id: string) => {
    try {
      await api(`/api/v1/tags/${id}`, { method: "DELETE" });
      load();
    } catch (err) {
      announce(err instanceof Error ? err.message : "Could not delete the tag.");
    }
  };

  const handleExportJson = async () => {
    try {
      const doc = await api<Record<string, unknown>>("/api/v1/config/export");
      const blob = new Blob([`${JSON.stringify(doc, null, 2)}\n`], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "uptime-monitors.json";
      a.click();
      URL.revokeObjectURL(url);
      announce("Exported uptime-monitors.json.");
    } catch (err) {
      announce(err instanceof Error ? err.message : "Export failed.");
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setImportJson(String(reader.result ?? ""));
      setImportPreview(null);
      setImportErr(null);
    };
    reader.readAsText(file);
  };

  const runImport = async (dryRun: boolean) => {
    setImportErr(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(importJson);
    } catch {
      setImportErr("Paste or upload valid JSON first.");
      return;
    }
    setImportBusy(true);
    try {
      const res = await api<ImportMonitorsResponse>("/api/v1/monitors/import", {
        method: "POST",
        body: JSON.stringify({ format: importFormat, payload: parsed, dry_run: dryRun }),
      });
      setImportPreview(res);
      if (!dryRun) load();
    } catch (err) {
      setImportErr(err instanceof Error ? err.message : "Import failed");
    } finally {
      setImportBusy(false);
    }
  };

  const tagColorMap = new Map(tags.map((t) => [t.name.toLowerCase(), t.color]));
  const allTagNames = Array.from(
    new Set([
      ...tags.map((t) => t.name.toLowerCase()),
      ...monitors.flatMap((m) => m.tags.map((t) => t.toLowerCase())),
    ]),
  ).sort();

  const stateCounts = useMemo(() => {
    const c: Record<UiState | "all", number> = {
      all: 0,
      down: 0,
      degraded: 0,
      maintenance: 0,
      pending: 0,
      up: 0,
      paused: 0,
    };
    for (const m of shared ?? []) {
      c.all += 1;
      c[uiState(m.status, m.paused)] += 1;
    }
    return c;
  }, [shared]);

  const query = search.trim().toLowerCase();
  const filtered = monitors.filter((m) => {
    const meta = getMonitorTypeMeta(m.monitor_type);
    if (category !== "All" && meta.category !== category) return false;
    if (stateFilter !== "all" && uiState(m.status, m.paused) !== stateFilter) return false;
    if (activeTag && !m.tags.some((t) => t.toLowerCase() === activeTag.toLowerCase())) {
      return false;
    }
    if (
      query &&
      !m.name.toLowerCase().includes(query) &&
      !meta.label.toLowerCase().includes(query) &&
      !meta.shortCode.toLowerCase().includes(query) &&
      !m.tags.some((t) => t.toLowerCase().includes(query))
    ) {
      return false;
    }
    return true;
  });
  const filtersActive =
    category !== "All" || stateFilter !== "all" || activeTag !== null || query !== "";
  const clearFilters = () => {
    setCategory("All");
    setStateFilter("all");
    setActiveTag(null);
    setSearch("");
  };

  const groupPath = (g: MonitorGroupItem): string => {
    if (!g.parent_id) return g.name;
    const parent = groups.find((p) => p.id === g.parent_id);
    return parent ? `${parent.name} / ${g.name}` : g.name;
  };

  const rowMenu = (m: MonitorItem): MenuEntry[] => {
    const items: MenuEntry[] = [
      { label: "Open details", icon: ExternalLink, to: `/monitors/${m.id}` },
      { label: "Edit monitor", icon: Pencil, to: `/monitors/${m.id}/edit` },
    ];
    if (m.monitor_type !== "heartbeat" && !m.paused) {
      items.push({ label: "Check now", icon: RefreshCw, onSelect: () => triggerNow(m) });
    }
    items.push({
      label: m.paused ? "Resume monitoring" : "Pause monitoring",
      icon: m.paused ? Play : Pause,
      onSelect: () => togglePause(m),
    });
    if (groups.length > 0) {
      items.push(
        { separator: true },
        { heading: "Move to group" },
        {
          label: "Ungrouped",
          checked: !m.group_id,
          onSelect: () => assignGroup(m.id, ""),
        },
        ...groups.map((g) => ({
          label: groupPath(g),
          checked: m.group_id === g.id,
          onSelect: () => assignGroup(m.id, g.id),
        })),
      );
    }
    return items;
  };

  /** The whole row opens the monitor; links, buttons and the row menu keep their own clicks. */
  const openRow = (e: React.MouseEvent<HTMLTableRowElement>, id: string) => {
    const target = e.target as HTMLElement;
    if (!e.currentTarget.contains(target)) return; // clicks inside the portalled menu
    if (target.closest("a, button, input, select, textarea, [role='menu']")) return;
    if (window.getSelection()?.toString()) return;
    navigate(`/monitors/${id}`);
  };

  const renderMonitorRow = (m: MonitorItem) => {
    const state = uiState(m.status, m.paused);
    const meta = getMonitorTypeMeta(m.monitor_type);
    const sslTone =
      m.ssl_days_remaining == null
        ? null
        : m.ssl_days_remaining <= 7
          ? "var(--st-down)"
          : m.ssl_days_remaining <= 14
            ? "var(--st-warn)"
            : "var(--p-muted)";
    const pages = m.status_page_count ?? 0;
    const lastAt = m.monitor_type === "heartbeat" ? (m.last_heartbeat_at ?? m.last_checked_at) : m.last_checked_at;
    const uptime = m.uptime_24h != null ? formatPct(m.uptime_24h) : "n/a";
    const latency = m.avg_latency_24h != null ? `${Math.round(m.avg_latency_24h)}` : null;
    const tls =
      m.ssl_days_remaining != null && sslTone ? (
        <span
          className="mt-figure inline-flex items-center gap-1"
          style={{ color: sslTone }}
          title={
            m.ssl_expires_at
              ? `TLS certificate expires ${new Date(m.ssl_expires_at).toLocaleDateString()}`
              : undefined
          }
        >
          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
          {m.ssl_days_remaining}d
          <span className="sr-only"> until the TLS certificate expires</span>
        </span>
      ) : null;

    return (
      <tr
        key={m.id}
        className="mt-row"
        data-link=""
        data-paused={m.paused ? "" : undefined}
        onClick={(e) => openRow(e, m.id)}
      >
        <td className="mt-cell-state">
          <StatusText state={state} />
        </td>
        <td className="mt-cell-name">
          <span className="mt-name">
            <Link to={`/monitors/${m.id}`} title={m.name}>
              {m.name}
            </Link>
            {m.tags.length > 0 && (
              <span className="mt-tags" title={`Tags: ${m.tags.join(", ")}`}>
                {m.tags.map((t) => (
                  <span key={t} className="pg-chip">
                    <span
                      className="mt-tag-dot"
                      style={{
                        backgroundColor: tagColorMap.get(t.toLowerCase()) ?? "var(--p-accent)",
                      }}
                      aria-hidden="true"
                    />
                    {t}
                  </span>
                ))}
              </span>
            )}
          </span>
        </td>
        <td className="mt-cell-kind">
          <span className="mt-kind" title={meta.label}>
            {meta.shortCode}
          </span>
        </td>
        <td className="mt-cell-hist">
          <TickStrip slots={history.get(m.id)} latency height={16} />
        </td>
        <td className="mt-cell-up mt-r mt-figure">
          {uptime}
          <span className="sr-only"> uptime in 24 hours</span>
        </td>
        <td className="mt-cell-lat mt-r mt-figure">
          {latency ? (
            <>
              {latency}
              <span className="pg-unit">ms</span>
            </>
          ) : (
            <span className="pg-muted">n/a</span>
          )}
          <span className="sr-only"> average latency</span>
        </td>
        <td className="mt-cell-tls mt-r">{tls}</td>
        <td className="mt-cell-pages mt-r text-[12.5px]">
          {pages > 0 ? (
            <span title={`Shown on ${pages} status page${pages === 1 ? "" : "s"}`}>
              On {pages} page{pages === 1 ? "" : "s"}
            </span>
          ) : (
            <span className="pg-muted">None</span>
          )}
        </td>
        <td className="mt-cell-last mt-r mt-figure pg-muted" title={lastAt ? new Date(lastAt).toLocaleString() : undefined}>
          {lastAt ? relativeTime(lastAt) : "never"}
        </td>
        <td className="mt-cell-figs mt-figure">
          <span>
            {uptime}
            <span className="sr-only"> uptime in 24 hours</span>
            <span aria-hidden="true"> 24h</span>
          </span>
          {latency && (
            <span>
              {latency}
              <span className="pg-unit">ms</span>
            </span>
          )}
          <span title={meta.label}>{meta.shortCode}</span>
          {tls}
          <span>{lastAt ? relativeTime(lastAt) : "never checked"}</span>
        </td>
        <td className="mt-cell-act mt-r">
          <Menu
            label={`Actions for ${m.name}`}
            triggerLabel={`Actions for ${m.name}`}
            triggerClassName="pg-icon-btn"
            align="end"
            items={rowMenu(m)}
          >
            <MoreHorizontal className="h-4 w-4" />
          </Menu>
        </td>
      </tr>
    );
  };

  // Group monitors when groups exist (loudest state first inside each group)
  const groupedSections = groups.length > 0
    ? groupMonitors(filtered, groups).map((sec) => {
        const g = groups.find((x) => x.id === sec.id);
        return { key: sec.id || "ungrouped", label: g ? groupPath(g) : "Ungrouped", items: sec.monitors };
      })
    : [];
  const flatRows = groups.length > 0
    ? []
    : [...filtered].sort(
        (a, b) =>
          STATE_RANK[uiState(a.status, a.paused)] - STATE_RANK[uiState(b.status, b.paused)] ||
          a.name.localeCompare(b.name),
      );

  const groupSummary = (items: MonitorItem[]) => {
    const tally = new Map<UiState, number>();
    const ups: number[] = [];
    for (const m of items) {
      const s = uiState(m.status, m.paused);
      tally.set(s, (tally.get(s) ?? 0) + 1);
      if (!m.paused && m.uptime_24h != null) ups.push(m.uptime_24h);
    }
    return {
      tally: (["down", "degraded", "maintenance", "pending", "up", "paused"] as UiState[])
        .filter((s) => tally.get(s))
        .map((s) => [s, tally.get(s) ?? 0] as const),
      uptime: ups.length ? ups.reduce((a, b) => a + b, 0) / ups.length : null,
    };
  };

  const tableHead = (
    <thead>
      <tr>
        <th scope="col" className="mt-col-state">State</th>
        <th scope="col">Name</th>
        <th scope="col" className="mt-col-kind">Kind</th>
        <th scope="col" className="mt-col-hist">Last 24 hours</th>
        <th scope="col" className="mt-col-up mt-r">Uptime</th>
        <th scope="col" className="mt-col-lat mt-r">Avg latency</th>
        <th scope="col" className="mt-col-tls mt-r">TLS left</th>
        <th scope="col" className="mt-col-pages mt-r">Status pages</th>
        <th scope="col" className="mt-col-last mt-r">Last check</th>
        <th scope="col" className="mt-col-act">
          <span className="sr-only">Actions</span>
        </th>
      </tr>
    </thead>
  );

  const toggleGroup = (key: string) =>
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }));

  return (
    <div className="pg-enter mt-root space-y-4">
      <PageHeader
        title="Monitors"
        description="Every check in this workspace with its last 24 hours. Filter, group, pause or import them here."
        actions={
          <>
            <Menu
              label="More monitor actions"
              triggerClassName="pg-btn pg-btn--secondary"
              align="end"
              items={[
                {
                  label: "Groups and tags",
                  icon: FolderPlus,
                  onSelect: () => setShowOrganize((v) => !v),
                },
                {
                  label: "Import JSON",
                  icon: Upload,
                  onSelect: () => {
                    setShowImport((v) => !v);
                    setImportErr(null);
                  },
                },
                { label: "Export JSON", icon: Download, onSelect: handleExportJson },
              ]}
            >
              <span>More</span>
              <ChevronDown className="h-4 w-4" />
            </Menu>
            <Link to="/monitors/new" className="pg-btn pg-btn--primary">
              <span>Add monitor</span>
              <ArrowGlyph />
            </Link>
          </>
        }
      />

      <div
        role="status"
        aria-live="polite"
        className="pointer-events-none fixed inset-x-4 bottom-[calc(var(--tabbar-h)+16px)] z-[var(--z-menu)] flex justify-center md:bottom-4"
      >
        {notice && (
          <div
            className="pg-panel pointer-events-auto flex items-center gap-3 py-1.5 pl-4 pr-2 text-[13.5px]"
            style={{ backgroundColor: "var(--p-surface-2)", borderColor: "var(--p-line-strong)" }}
          >
            <span>{notice}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Dismiss message"
              className="pg-icon-btn -mr-2"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>

      {showOrganize && (
        <section
          aria-labelledby="organize-heading"
          className="pg-panel grid grid-cols-1 gap-x-8 gap-y-6 p-5 sm:p-6 lg:grid-cols-2"
        >
          <div className="flex items-start justify-between gap-3 lg:col-span-2">
            <div>
              <h2 id="organize-heading" className="pg-section-title">
                Groups and tags
              </h2>
              <p className="mt-1 text-[14px]" style={{ color: "var(--p-muted)" }}>
                Groups split the list into sections. Tags filter it. Move a monitor from its row
                menu.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowOrganize(false)}
              aria-label="Close groups and tags"
              className="pg-icon-btn -mr-2 shrink-0"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="space-y-4">
            <h3 className="text-[15px] font-medium">Monitor groups</h3>
            <form
              onSubmit={handleCreateGroup}
              className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_160px_auto]"
            >
              <div>
                <label htmlFor="new-group-name" className="pg-label">
                  Group name
                </label>
                <input
                  id="new-group-name"
                  type="text"
                  required
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  placeholder="Production APIs"
                  className="pg-input"
                />
              </div>
              <div>
                <label htmlFor="new-group-parent" className="pg-label">
                  Parent
                </label>
                <select
                  id="new-group-parent"
                  value={newGroupParent}
                  onChange={(e) => setNewGroupParent(e.target.value)}
                  className="pg-select"
                >
                  <option value="">Top level</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      Inside {g.name}
                    </option>
                  ))}
                </select>
              </div>
              <button type="submit" className="pg-btn pg-btn--secondary">
                Add group
              </button>
            </form>
            {groups.length > 0 ? (
              <ul className="flex flex-wrap gap-2">
                {groups.map((g) => (
                  <li key={g.id} className="pg-chip gap-1 py-0 pr-0 text-[13px]">
                    <span>{groupPath(g)}</span>
                    <button
                      type="button"
                      onClick={() => setGroupToDelete(g)}
                      aria-label={`Delete group ${g.name}`}
                      title="Delete group"
                      className="pg-icon-btn h-8 w-8"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[14px]" style={{ color: "var(--p-muted)" }}>
                No groups yet.
              </p>
            )}
          </div>

          <div className="space-y-4">
            <h3 className="text-[15px] font-medium">Colored tags</h3>
            <form onSubmit={handleCreateTag} className="space-y-3">
              <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_auto]">
                <div>
                  <label htmlFor="new-tag-name" className="pg-label">
                    Tag name
                  </label>
                  <input
                    id="new-tag-name"
                    type="text"
                    required
                    value={newTagName}
                    onChange={(e) => setNewTagName(e.target.value)}
                    placeholder="tier-1"
                    className="pg-input font-mono"
                  />
                </div>
                <button type="submit" className="pg-btn pg-btn--secondary">
                  Save tag
                </button>
              </div>
              <fieldset>
                <legend className="pg-label">Color</legend>
                <div className="flex flex-wrap items-center gap-2">
                  {TAG_SWATCHES.map(([swatch, swatchName]) => {
                    const active = newTagColor === swatch;
                    return (
                      <button
                        key={swatch}
                        type="button"
                        aria-label={swatchName}
                        aria-pressed={active}
                        title={swatchName}
                        onClick={() => setNewTagColor(swatch)}
                        className="flex h-9 w-9 items-center justify-center rounded-[var(--r-sm)] border"
                        style={{ borderColor: active ? "var(--p-ink)" : "var(--p-line)" }}
                      >
                        <span
                          className="h-5 w-5 rounded-[3px]"
                          style={{ backgroundColor: swatch }}
                        />
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            </form>
            {tags.length > 0 && (
              <ul className="flex flex-wrap gap-2">
                {tags.map((t) => (
                  <li key={t.id} className="pg-chip gap-1.5 py-0 pr-0 text-[13px]">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: t.color }}
                      aria-hidden="true"
                    />
                    <span>{t.name}</span>
                    <button
                      type="button"
                      onClick={() => handleDeleteTag(t.id)}
                      aria-label={`Delete tag ${t.name}`}
                      title="Delete tag"
                      className="pg-icon-btn h-8 w-8"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}

      {showImport && (
        <section aria-labelledby="import-heading" className="pg-panel space-y-5 p-5 sm:p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 id="import-heading" className="pg-section-title">
                Import monitors from JSON
              </h2>
              <p className="mt-1 text-[14px]" style={{ color: "var(--p-muted)" }}>
                Uptime Kuma backups, UptimeKit JSON and Uptime declarative config files. Preview
                first; nothing is created until you import.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowImport(false)}
              aria-label="Close import"
              className="pg-icon-btn -mr-2 shrink-0"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="imp-format" className="pg-label">
                Source format
              </label>
              <select
                id="imp-format"
                value={importFormat}
                onChange={(e) => setImportFormat(e.target.value)}
                className="pg-select"
              >
                <option value="auto">Detect automatically</option>
                <option value="uptime_kuma">Uptime Kuma backup JSON</option>
                <option value="uptimekit">UptimeKit JSON</option>
                <option value="uptime">Uptime declarative JSON</option>
              </select>
            </div>
            <div>
              <label htmlFor="imp-file" className="pg-label">
                Upload a .json file (optional)
              </label>
              <input
                id="imp-file"
                type="file"
                accept=".json,application/json"
                onChange={handleFileUpload}
                className="pg-input py-2 text-[14px]"
              />
            </div>
          </div>

          <div>
            <label htmlFor="imp-json" className="pg-label">
              JSON payload
            </label>
            <textarea
              id="imp-json"
              rows={6}
              value={importJson}
              onChange={(e) => {
                setImportJson(e.target.value);
                setImportPreview(null);
              }}
              aria-describedby={importErr ? "imp-json-error" : undefined}
              aria-invalid={importErr ? true : undefined}
              placeholder='{"monitorList": [{"name": "API", "type": "http", "url": "https://api.example.com", "interval": 60}]}'
              className="pg-textarea min-h-[140px] font-mono text-[13px]"
            />
            {importErr && (
              <p
                id="imp-json-error"
                role="alert"
                className="mt-1.5 text-[13px]"
                style={{ color: "var(--st-down)" }}
              >
                {importErr}
              </p>
            )}
          </div>

          {importPreview && (
            <div
              className="space-y-3 rounded-[var(--r-md)] border p-4"
              style={{ borderColor: "var(--st-up-line)", backgroundColor: "var(--p-bg)" }}
              role="status"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-[14px]">
                <span style={{ color: "var(--p-accent)" }}>
                  {importPreview.dry_run
                    ? `Preview (${IMPORT_FORMAT_NAMES[importPreview.format_detected] ?? importPreview.format_detected}): ${importPreview.monitors.length} ready to import`
                    : `Imported ${importPreview.imported_count} monitors (${IMPORT_FORMAT_NAMES[importPreview.format_detected] ?? importPreview.format_detected})`}
                </span>
                {importPreview.skipped.length > 0 && (
                  <span className="font-mono text-[13px]" style={{ color: "var(--st-warn)" }}>
                    {importPreview.skipped.length} skipped
                  </span>
                )}
              </div>
              {importPreview.monitors.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {importPreview.monitors.slice(0, 12).map((m) => (
                    <span key={m.name} className="pg-chip">
                      {m.name} ({m.config.type})
                    </span>
                  ))}
                  {importPreview.monitors.length > 12 && (
                    <span className="pg-chip">+{importPreview.monitors.length - 12} more</span>
                  )}
                </div>
              )}
              {importPreview.skipped.length > 0 && (
                <ul className="space-y-1 text-[13px]" style={{ color: "var(--st-warn)" }}>
                  {importPreview.skipped.map((s, idx) => (
                    <li key={`${s.name}-${idx}`}>
                      {s.name}: {s.reason}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={importBusy || !importJson.trim()}
              onClick={() => runImport(true)}
              className="pg-btn pg-btn--secondary"
            >
              {importBusy ? "Checking..." : "Preview import"}
            </button>
            <button
              type="button"
              disabled={importBusy || !importJson.trim()}
              onClick={() => runImport(false)}
              className="pg-btn pg-btn--primary"
            >
              <span>{importBusy ? "Importing..." : "Import monitors"}</span>
              {!importBusy && <ArrowGlyph />}
            </button>
          </div>
        </section>
      )}

      {/* Filters */}
      {(monitors.length > 0 || !loaded) && (
        <div className="space-y-2.5">
          <div className="mt-toolbar">
            <div className="mt-search">
              <label htmlFor="monitor-search" className="sr-only">
                Search monitors
              </label>
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2"
                style={{ color: "var(--p-muted)" }}
                aria-hidden="true"
              />
              <input
                ref={searchRef}
                id="monitor-search"
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setSearch("");
                }}
                placeholder="Search name, kind or tag"
                className="pg-input pl-8 pr-9 text-[13.5px]"
                style={{ minHeight: 34 }}
              />
              {search && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch("");
                    searchRef.current?.focus();
                  }}
                  aria-label="Clear search"
                  title="Clear search"
                  className="pg-icon-btn absolute right-0.5 top-1/2 h-8 w-8 -translate-y-1/2"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            <div
              className="pg-segmented max-w-full"
              role="group"
              aria-label="Filter by category"
            >
              {CATEGORIES.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={category === value}
                  onClick={() => setCategory(value)}
                  className="pg-segmented__item"
                >
                  {label}
                  {loaded && (
                    <span className="pg-num text-[11.5px]" style={{ color: "var(--p-muted)" }}>
                      {value === "All"
                        ? monitors.length
                        : monitors.filter(
                            (m) => getMonitorTypeMeta(m.monitor_type).category === value,
                          ).length}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-toolbar">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by state">
              {STATE_FILTERS.filter((s) => s === "all" || stateCounts[s] > 0 || stateFilter === s).map(
                (s) => (
                  <button
                    key={s}
                    type="button"
                    className="pg-filter"
                    aria-pressed={stateFilter === s}
                    onClick={() => setStateFilter(stateFilter === s && s !== "all" ? "all" : s)}
                  >
                    {s !== "all" && <StatusGlyph state={s} size={8} />}
                    {s === "all" ? "All" : stateLabel(s)}
                    {loaded && (
                      <span className="pg-num" style={{ opacity: 0.8 }}>
                        {stateCounts[s]}
                      </span>
                    )}
                  </button>
                ),
              )}
            </div>

          {allTagNames.length > 0 && (
            <div
              className="flex flex-wrap items-center gap-1.5 md:border-l md:pl-3"
              style={{ borderColor: "var(--p-line)" }}
              role="group"
              aria-label="Filter by tag"
            >
              <span className="mr-1 text-[12.5px] font-medium" style={{ color: "var(--p-muted)" }}>
                Tags
              </span>
              {allTagNames.map((t) => {
                const active = activeTag === t;
                return (
                  <button
                    key={t}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setActiveTag(active ? null : t)}
                    className="pg-filter font-mono"
                  >
                    <span
                      className="mt-tag-dot"
                      style={{ backgroundColor: tagColorMap.get(t) ?? "var(--p-accent)" }}
                      aria-hidden="true"
                    />
                    {t}
                    {active && <X className="h-3 w-3" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          )}
          </div>

          {loaded && filtersActive && filtered.length > 0 && (
            <p className="text-[13px]" style={{ color: "var(--p-muted)" }} aria-live="polite">
              Showing <span className="pg-num">{filtered.length}</span> of{" "}
              <span className="pg-num">{monitors.length}</span> monitors.{" "}
              <button type="button" onClick={clearFilters} className="pg-link font-medium">
                Clear filters
              </button>
            </p>
          )}
        </div>
      )}

      {/* Monitor table */}
      {!loaded ? (
        <section className="pg-panel overflow-hidden" aria-busy="true" aria-label="Loading monitors">
          <table className="pg-table mt-table">
            {tableHead}
            <tbody>
              {Array.from({ length: 8 }, (_, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton rows
                <tr key={i} className="mt-row">
                  <td className="mt-cell-state">
                    <span className="pg-skeleton block h-3.5 w-14" />
                  </td>
                  <td className="mt-cell-name">
                    <span className="pg-skeleton block h-3.5 w-40 max-w-full" />
                  </td>
                  <td className="mt-cell-kind">
                    <span className="pg-skeleton block h-4 w-12" />
                  </td>
                  <td className="mt-cell-hist">
                    <span className="pg-skeleton block h-4 w-full" />
                  </td>
                  <td className="mt-cell-up">
                    <span className="pg-skeleton ml-auto block h-3.5 w-12" />
                  </td>
                  <td className="mt-cell-lat">
                    <span className="pg-skeleton ml-auto block h-3.5 w-10" />
                  </td>
                  <td className="mt-cell-tls" />
                  <td className="mt-cell-pages">
                    <span className="pg-skeleton ml-auto block h-3.5 w-14" />
                  </td>
                  <td className="mt-cell-last">
                    <span className="pg-skeleton ml-auto block h-3.5 w-12" />
                  </td>
                  <td className="mt-cell-act" />
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : loadError && monitors.length === 0 ? (
        <section role="alert" className="pg-panel">
          <EmptyState
            icon={RotateCw}
            title="We could not load your monitors"
            action={
              <button type="button" onClick={load} className="pg-btn pg-btn--secondary">
                <RotateCw className="h-4 w-4" />
                <span>Try again</span>
              </button>
            }
          >
            {loadError}. Check that the server is reachable.
          </EmptyState>
        </section>
      ) : monitors.length === 0 ? (
        <section className="pg-panel">
          <EmptyState
            icon={Activity}
            title="No monitors yet"
            action={
              <Link to="/monitors/new" className="pg-btn pg-btn--secondary">
                <span>Create your first monitor</span>
                <ArrowGlyph />
              </Link>
            }
          >
            Add an HTTP, synthetic, network, game server, certificate or heartbeat check, or bring
            existing ones in with Import JSON from the More menu.
          </EmptyState>
        </section>
      ) : filtered.length === 0 ? (
        <section className="pg-panel">
          <EmptyState
            icon={SearchX}
            title="No monitors match these filters"
            action={
              <button type="button" onClick={clearFilters} className="pg-btn pg-btn--secondary">
                Clear filters
              </button>
            }
          >
            Try another state, kind, tag or search term.
          </EmptyState>
        </section>
      ) : (
        <section className="pg-panel overflow-hidden" aria-label="Monitor list">
          <table className="pg-table mt-table">
            {tableHead}
            {groupedSections.length > 0 ? (
              groupedSections.map((sec) => {
                const collapsed = !!collapsedGroups[sec.key];
                const listId = `group-${sec.key}`;
                const summary = groupSummary(sec.items);
                return (
                  <GroupBody
                    key={sec.key}
                    label={sec.label}
                    count={sec.items.length}
                    tally={summary.tally}
                    uptime={summary.uptime}
                    collapsed={collapsed}
                    listId={listId}
                    onToggle={() => toggleGroup(sec.key)}
                  >
                    {sec.items.map(renderMonitorRow)}
                  </GroupBody>
                );
              })
            ) : (
              <tbody>{flatRows.map(renderMonitorRow)}</tbody>
            )}
          </table>
        </section>
      )}

      <Dialog
        open={groupToDelete !== null}
        onClose={() => setGroupToDelete(null)}
        title={`Delete group ${groupToDelete?.name ?? ""}?`}
        description="Monitors inside it become ungrouped. The monitors themselves are kept."
      >
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={() => setGroupToDelete(null)}
            className="pg-btn pg-btn--secondary"
          >
            Cancel
          </button>
          <button type="button" onClick={confirmDeleteGroup} className="pg-btn pg-btn--danger">
            <Trash2 className="h-4 w-4" />
            <span>Delete group</span>
          </button>
        </div>
      </Dialog>
    </div>
  );
}

/** One group: a header row with a toggle and its summary, then its rows (when open). */
function GroupBody({
  label,
  count,
  tally,
  uptime,
  collapsed,
  listId,
  onToggle,
  children,
}: {
  label: string;
  count: number;
  tally: ReadonlyArray<readonly [UiState, number]>;
  uptime: number | null;
  collapsed: boolean;
  listId: string;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <>
      <tbody>
        <tr className="mt-group-row">
          <th colSpan={10} scope="rowgroup">
            <button
              type="button"
              aria-expanded={!collapsed}
              aria-controls={listId}
              onClick={onToggle}
              className="mt-group-btn"
            >
              <span className="flex min-w-0 items-center gap-2">
                <ChevronDown
                  className="h-4 w-4 shrink-0 transition-transform"
                  style={{
                    transform: collapsed ? "rotate(-90deg)" : undefined,
                    color: "var(--p-muted)",
                  }}
                  aria-hidden="true"
                />
                <span className="truncate text-[13.5px] font-medium">{label}</span>
                <span className="pg-num text-[12px]" style={{ color: "var(--p-muted)" }}>
                  {count}
                </span>
              </span>
              <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                {tally.map(([s, n]) => (
                  <StatusText key={s} state={s} label={`${n} ${s === "maintenance" ? "in maintenance" : s}`} />
                ))}
              </span>
              {uptime != null && (
                <span className="pg-num ml-auto text-[12.5px] font-normal" style={{ color: "var(--p-muted)" }}>
                  {formatPct(uptime)} 24h
                </span>
              )}
            </button>
          </th>
        </tr>
      </tbody>
      {!collapsed && <tbody id={listId}>{children}</tbody>}
    </>
  );
}
