import {
  ChevronDown,
  Download,
  ExternalLink,
  FolderPlus,
  Globe,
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
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowGlyph } from "../components/BrandMark";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { Menu, type MenuEntry } from "../components/Menu";
import { PageHeader } from "../components/PageHeader";
import { StatusBadge } from "../components/StatusBadge";
import {
  type ImportMonitorsResponse,
  type MonitorGroupItem,
  type MonitorItem,
  type MonitorTagItem,
  api,
} from "../lib/api";
import { getMonitorTypeMeta } from "../lib/monitor-types";

/** Category value (matches MonitorTypeMeta.category) and its sentence-case label. */
const CATEGORIES = [
  ["All", "All"],
  ["Web & Synthetic", "Web & synthetic"],
  ["Network & Protocol", "Network"],
  ["Game Servers", "Game servers"],
  ["Security & Push", "Security & push"],
] as const;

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

const ROW_GRID = "md:grid-cols-[minmax(0,1fr)_92px_92px_128px_44px]";

export function MonitorsPage({ liveTick }: { liveTick: number }) {
  const [monitors, setMonitors] = useState<MonitorItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [groups, setGroups] = useState<MonitorGroupItem[]>([]);
  const [tags, setTags] = useState<MonitorTagItem[]>([]);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<string>("All");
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

  const load = () => {
    api<MonitorItem[]>("/api/v1/monitors")
      .then((m) => {
        setMonitors(m);
        setLoadError(null);
      })
      .catch((err: unknown) =>
        setLoadError(err instanceof Error ? err.message : "Could not load monitors"),
      )
      .finally(() => setLoaded(true));
    api<MonitorGroupItem[]>("/api/v1/groups").then(setGroups).catch(() => {});
    api<MonitorTagItem[]>("/api/v1/tags").then(setTags).catch(() => {});
  };

  useEffect(load, [liveTick]);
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

  const query = search.trim().toLowerCase();
  const filtered = monitors.filter((m) => {
    const meta = getMonitorTypeMeta(m.monitor_type);
    if (category !== "All" && meta.category !== category) return false;
    if (activeTag && !m.tags.some((t) => t.toLowerCase() === activeTag.toLowerCase())) {
      return false;
    }
    if (
      query &&
      !m.name.toLowerCase().includes(query) &&
      !meta.label.toLowerCase().includes(query) &&
      !m.tags.some((t) => t.toLowerCase().includes(query))
    ) {
      return false;
    }
    return true;
  });
  const filtersActive = category !== "All" || activeTag !== null || query !== "";
  const clearFilters = () => {
    setCategory("All");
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

  const renderMonitorRow = (m: MonitorItem) => {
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

    return (
      <li
        key={m.id}
        className={`pg-row-link relative grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-3 px-5 py-4 md:items-center md:gap-4 ${ROW_GRID}`}
        style={{ borderColor: "var(--p-line)" }}
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to={`/monitors/${m.id}`}
              className="min-w-0 truncate text-[15px] font-medium no-underline after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:rounded-[var(--r-sm)] focus-visible:after:outline-2 focus-visible:after:outline-offset-[-2px] focus-visible:after:outline-[var(--p-action)]"
              style={{ color: "var(--p-ink)" }}
            >
              {m.name}
            </Link>
            <span className="pg-chip" title={meta.label}>
              {meta.shortCode}
            </span>
          </div>
          <div
            className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 font-mono text-[12px]"
            style={{ color: "var(--p-muted)" }}
          >
            <span>Every {m.interval_secs}s</span>
            <span>
              {m.assigned_regions.length > 0 ? m.assigned_regions.join(", ") : "All regions"}
            </span>
            {m.ssl_days_remaining != null && sslTone && (
              <span
                className="inline-flex items-center gap-1"
                style={{ color: sslTone }}
                title={
                  m.ssl_expires_at
                    ? `TLS certificate expires ${new Date(m.ssl_expires_at).toLocaleDateString()}`
                    : undefined
                }
              >
                <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                TLS {m.ssl_days_remaining}d left
              </span>
            )}
            {pages > 0 && (
              <span
                className="inline-flex items-center gap-1"
                title={`Shown on ${pages} status page${pages === 1 ? "" : "s"}`}
              >
                <Globe className="h-3 w-3" aria-hidden="true" />
                On {pages} status page{pages === 1 ? "" : "s"}
              </span>
            )}
            {m.tags.map((t) => (
              <span
                key={t}
                className="inline-flex items-center gap-1.5 rounded-[var(--r-sm)] border px-1.5 py-0.5"
                style={{ borderColor: "var(--p-line)", color: "var(--p-ink)" }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: tagColorMap.get(t.toLowerCase()) ?? "var(--p-accent)" }}
                  aria-hidden="true"
                />
                {t}
              </span>
            ))}
          </div>
        </div>

        <div className="relative z-10 row-span-1 md:order-last md:flex md:justify-end">
          <Menu
            label={`Actions for ${m.name}`}
            triggerLabel={`Actions for ${m.name}`}
            triggerClassName="pg-icon-btn"
            align="end"
            items={rowMenu(m)}
          >
            <MoreHorizontal className="h-4 w-4" />
          </Menu>
        </div>

        <div className="col-span-2 flex flex-wrap items-center gap-x-5 gap-y-2 md:contents">
          <div className="font-mono text-[14px] tabular-nums md:text-right">
            <span className="mr-1.5 text-[12px] md:hidden" style={{ color: "var(--p-muted)" }}>
              24h
            </span>
            {m.uptime_24h != null ? `${m.uptime_24h.toFixed(2)}%` : "n/a"}
            <span className="sr-only"> uptime</span>
          </div>
          <div className="font-mono text-[14px] tabular-nums md:text-right">
            <span className="mr-1.5 text-[12px] md:hidden" style={{ color: "var(--p-muted)" }}>
              avg
            </span>
            {m.avg_latency_24h != null ? `${Math.round(m.avg_latency_24h)} ms` : "n/a"}
            <span className="sr-only"> average latency</span>
          </div>
          <div className="ml-auto md:ml-0 md:flex md:justify-end">
            <StatusBadge status={m.status} paused={m.paused} />
          </div>
        </div>
      </li>
    );
  };

  // Group monitors when groups exist
  const groupedSections: Array<{ key: string; label: string; items: MonitorItem[] }> = [];
  if (groups.length > 0) {
    for (const g of groups) {
      const items = filtered.filter((m) => m.group_id === g.id);
      if (items.length > 0) groupedSections.push({ key: g.id, label: groupPath(g), items });
    }
    const ungrouped = filtered.filter(
      (m) => !m.group_id || !groups.some((g) => g.id === m.group_id),
    );
    if (ungrouped.length > 0) {
      groupedSections.push({ key: "ungrouped", label: "Ungrouped", items: ungrouped });
    }
  }

  return (
    <div className="pg-enter space-y-6">
      <PageHeader
        title="Monitors"
        description="Every check in this workspace with its 24h uptime, average latency and current state."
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
        className="pointer-events-none fixed inset-x-4 bottom-4 z-[var(--z-menu)] flex justify-center"
      >
        {notice && (
          <div
            className="pg-panel pointer-events-auto flex items-center gap-3 py-1.5 pl-4 pr-2 text-[14px]"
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
        <div className="space-y-3">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div
              className="pg-segmented max-w-full flex-nowrap overflow-x-auto"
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
                    <span
                      className="font-mono text-[12px] tabular-nums"
                      style={{ color: "var(--p-muted)" }}
                    >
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

            <div className="relative w-full lg:w-72">
              <label htmlFor="monitor-search" className="sr-only">
                Search monitors
              </label>
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2"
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
                placeholder="Search name, type or tag"
                className="pg-input pl-9 pr-10 text-[14px]"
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
                  className="pg-icon-btn absolute right-1 top-1/2 h-9 w-9 -translate-y-1/2"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>

          {allTagNames.length > 0 && (
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by tag">
              <span className="text-[13px] font-medium" style={{ color: "var(--p-muted)" }}>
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
                    className="inline-flex min-h-[32px] items-center gap-1.5 rounded-[var(--r-sm)] border px-2.5 font-mono text-[13px] transition-colors"
                    style={{
                      borderColor: active ? "var(--p-line-strong)" : "var(--p-line)",
                      backgroundColor: active ? "var(--p-surface-2)" : "transparent",
                      color: active ? "var(--p-ink)" : "var(--p-muted)",
                    }}
                  >
                    <span
                      className="h-2 w-2 rounded-full"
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

          {loaded && filtersActive && filtered.length > 0 && (
            <p className="text-[13px]" style={{ color: "var(--p-muted)" }} aria-live="polite">
              Showing {filtered.length} of {monitors.length} monitors.{" "}
              <button
                type="button"
                onClick={clearFilters}
                className="font-medium underline underline-offset-2"
                style={{ color: "var(--p-accent)" }}
              >
                Clear filters
              </button>
            </p>
          )}
        </div>
      )}

      {/* Monitor list */}
      {!loaded ? (
        <section className="pg-panel overflow-hidden" aria-busy="true" aria-label="Loading monitors">
          <ul className="divide-y" style={{ borderColor: "var(--p-line)" }}>
            {Array.from({ length: 6 }, (_, i) => (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton rows
                key={i}
                className="flex items-center justify-between gap-4 px-5 py-5"
                style={{ borderColor: "var(--p-line)" }}
              >
                <div className="space-y-2">
                  <div className="pg-skeleton h-4 w-44" />
                  <div className="pg-skeleton h-3 w-64 max-w-[60vw]" />
                </div>
                <div className="pg-skeleton h-6 w-24" />
              </li>
            ))}
          </ul>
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
            Try another category, tag or search term.
          </EmptyState>
        </section>
      ) : (
        <section className="pg-panel overflow-hidden" aria-label="Monitor list">
          <div
            className={`hidden items-center gap-4 border-b px-5 py-2.5 text-[13px] font-medium md:grid ${ROW_GRID}`}
            style={{ borderColor: "var(--p-line)", color: "var(--p-muted)" }}
            aria-hidden="true"
          >
            <span>Monitor</span>
            <span className="text-right">24h uptime</span>
            <span className="text-right">Avg latency</span>
            <span className="text-right">Status</span>
            <span />
          </div>

          {groupedSections.length > 0 ? (
            <div className="divide-y" style={{ borderColor: "var(--p-line)" }}>
              {groupedSections.map((sec) => {
                const collapsed = !!collapsedGroups[sec.key];
                const listId = `group-${sec.key}`;
                return (
                  <section
                    key={sec.key}
                    aria-label={sec.label}
                    style={{ borderColor: "var(--p-line)" }}
                  >
                    <h2>
                      <button
                        type="button"
                        aria-expanded={!collapsed}
                        aria-controls={listId}
                        onClick={() =>
                          setCollapsedGroups((prev) => ({ ...prev, [sec.key]: !prev[sec.key] }))
                        }
                        className="flex min-h-[44px] w-full items-center justify-between gap-3 border-b px-5 text-left text-[14px] font-medium"
                        style={{
                          backgroundColor: "var(--p-bg)",
                          borderColor: "var(--p-line)",
                          color: "var(--p-ink)",
                        }}
                      >
                        <span className="flex items-center gap-2">
                          <ChevronDown
                            className="h-4 w-4 transition-transform"
                            style={{
                              transform: collapsed ? "rotate(-90deg)" : undefined,
                              color: "var(--p-muted)",
                            }}
                            aria-hidden="true"
                          />
                          {sec.label}
                        </span>
                        <span
                          className="font-mono text-[12px] tabular-nums"
                          style={{ color: "var(--p-muted)" }}
                        >
                          {sec.items.length}
                        </span>
                      </button>
                    </h2>
                    {!collapsed && (
                      <ul id={listId} className="divide-y" style={{ borderColor: "var(--p-line)" }}>
                        {sec.items.map(renderMonitorRow)}
                      </ul>
                    )}
                  </section>
                );
              })}
            </div>
          ) : (
            <ul className="divide-y" style={{ borderColor: "var(--p-line)" }}>
              {filtered.map(renderMonitorRow)}
            </ul>
          )}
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
