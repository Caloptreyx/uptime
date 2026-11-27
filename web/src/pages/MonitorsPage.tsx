import {
  ChevronDown,
  ChevronRight,
  Download,
  FolderPlus,
  Globe,
  Pause,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Tag,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowGlyph } from "../components/BrandMark";
import { StatusBadge } from "../components/StatusBadge";
import {
  type ImportMonitorsResponse,
  type MonitorGroupItem,
  type MonitorItem,
  type MonitorTagItem,
  api,
} from "../lib/api";
import { getMonitorTypeMeta } from "../lib/monitor-types";

const CATEGORIES = [
  "All",
  "Web & Synthetic",
  "Network & Protocol",
  "Game Servers",
  "Security & Push",
] as const;

const TAG_SWATCHES = ["#c6f19d", "#7ec8e3", "#f3c969", "#f2726f", "#9aa39a"];

export function MonitorsPage({ liveTick }: { liveTick: number }) {
  const [monitors, setMonitors] = useState<MonitorItem[]>([]);
  const [groups, setGroups] = useState<MonitorGroupItem[]>([]);
  const [tags, setTags] = useState<MonitorTagItem[]>([]);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<string>("All");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(
    {},
  );

  // Organize (groups & colored tags) drawer
  const [showOrganize, setShowOrganize] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupParent, setNewGroupParent] = useState("");
  const [newTagName, setNewTagName] = useState("");
  const [newTagColor, setNewTagColor] = useState("#c6f19d");

  // Import panel state
  const [showImport, setShowImport] = useState(false);
  const [importFormat, setImportFormat] = useState("auto");
  const [importJson, setImportJson] = useState("");
  const [importPreview, setImportPreview] =
    useState<ImportMonitorsResponse | null>(null);
  const [importErr, setImportErr] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);

  const load = () => {
    api<MonitorItem[]>("/api/v1/monitors").then(setMonitors).catch(() => {});
    api<MonitorGroupItem[]>("/api/v1/groups").then(setGroups).catch(() => {});
    api<MonitorTagItem[]>("/api/v1/tags").then(setTags).catch(() => {});
  };

  useEffect(load, [liveTick]);

  const togglePause = async (e: React.MouseEvent, m: MonitorItem) => {
    e.preventDefault();
    await api(`/api/v1/monitors/${m.id}`, {
      method: "PATCH",
      body: JSON.stringify({ paused: !m.paused }),
    });
    load();
  };

  const triggerNow = async (e: React.MouseEvent, m: MonitorItem) => {
    e.preventDefault();
    await api(`/api/v1/monitors/${m.id}/trigger`, { method: "POST" });
  };

  const assignGroup = async (monitorId: string, groupId: string) => {
    await api(`/api/v1/monitors/${monitorId}`, {
      method: "PATCH",
      body: JSON.stringify(
        groupId ? { group_id: groupId } : { clear_group: true },
      ),
    });
    load();
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGroupName.trim()) return;
    await api("/api/v1/groups", {
      method: "POST",
      body: JSON.stringify({
        name: newGroupName.trim(),
        parent_id: newGroupParent || null,
      }),
    });
    setNewGroupName("");
    setNewGroupParent("");
    load();
  };

  const handleDeleteGroup = async (id: string) => {
    if (!confirm("Delete this group? Monitors inside will become ungrouped.")) {
      return;
    }
    await api(`/api/v1/groups/${id}`, { method: "DELETE" });
    load();
  };

  const handleCreateTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTagName.trim()) return;
    await api("/api/v1/tags", {
      method: "POST",
      body: JSON.stringify({
        name: newTagName.trim().toLowerCase(),
        color: newTagColor,
      }),
    });
    setNewTagName("");
    load();
  };

  const handleDeleteTag = async (id: string) => {
    await api(`/api/v1/tags/${id}`, { method: "DELETE" });
    load();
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
      a.download = "pulsegrid-monitors.json";
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      // ignore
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
        body: JSON.stringify({
          format: importFormat,
          payload: parsed,
          dry_run: dryRun,
        }),
      });
      setImportPreview(res);
      if (!dryRun) {
        load();
      }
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

  const filtered = monitors.filter((m) => {
    const meta = getMonitorTypeMeta(m.monitor_type);
    if (category !== "All" && meta.category !== category) return false;
    if (
      activeTag &&
      !m.tags.some((t) => t.toLowerCase() === activeTag.toLowerCase())
    ) {
      return false;
    }
    if (
      search.trim() &&
      !m.name.toLowerCase().includes(search.toLowerCase()) &&
      !meta.label.toLowerCase().includes(search.toLowerCase()) &&
      !m.tags.some((t) => t.toLowerCase().includes(search.toLowerCase()))
    ) {
      return false;
    }
    return true;
  });

  const groupPath = (g: MonitorGroupItem): string => {
    if (!g.parent_id) return g.name;
    const parent = groups.find((p) => p.id === g.parent_id);
    return parent ? `${parent.name} / ${g.name}` : g.name;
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
            : "var(--st-up)";

    return (
      <div
        key={m.id}
        className="pg-row-link flex-col gap-3 px-5 py-4 md:grid md:grid-cols-[minmax(0,1fr)_96px_90px_130px_84px] md:items-center md:gap-4"
        style={{ borderColor: "var(--p-line)" }}
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to={`/monitors/${m.id}`}
              className="truncate text-[15px] font-medium no-underline hover:underline"
              style={{ color: "var(--p-ink)" }}
            >
              {m.name}
            </Link>
            <span className="pg-chip">{meta.shortCode}</span>
            {m.ssl_days_remaining != null && sslTone && (
              <span
                className="pg-chip inline-flex items-center gap-1 font-mono"
                style={{ color: sslTone }}
                title={
                  m.ssl_expires_at
                    ? `TLS expires ${new Date(m.ssl_expires_at).toLocaleDateString()}`
                    : undefined
                }
              >
                <ShieldCheck className="h-3 w-3" />
                {m.ssl_days_remaining}d TLS
              </span>
            )}
            {(m.status_page_count ?? 0) > 0 && (
              <span
                className="pg-chip inline-flex items-center gap-1 font-mono"
                title={`Shown on ${m.status_page_count} status page(s)`}
              >
                <Globe className="h-3 w-3" />
                {m.status_page_count}
              </span>
            )}
          </div>
          <div
            className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[12px]"
            style={{ color: "var(--p-muted)" }}
          >
            <span>Every {m.interval_secs}s</span>
            <span>
              {m.assigned_regions.length > 0
                ? m.assigned_regions.join(", ")
                : "All regions"}
            </span>
            {m.tags.map((t) => {
              const c = tagColorMap.get(t.toLowerCase()) ?? "#c6f19d";
              return (
                <span
                  key={t}
                  className="inline-flex items-center gap-1 rounded-[4px] border px-1.5 py-0.5 text-[11px]"
                  style={{ borderColor: "var(--p-line)", color: "var(--p-ink)" }}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: c }}
                  />
                  {t}
                </span>
              );
            })}
            {groups.length > 0 && (
              <select
                aria-label={`Assign group for ${m.name}`}
                value={m.group_id ?? ""}
                onChange={(e) => assignGroup(m.id, e.target.value)}
                className="rounded-[4px] border bg-transparent px-1.5 py-0.5 font-mono text-[11px]"
                style={{
                  borderColor: "var(--p-line)",
                  color: "var(--p-muted)",
                }}
              >
                <option value="">Ungrouped</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {groupPath(g)}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 md:contents">
          <div className="font-mono text-[14px] tabular-nums md:text-right">
            <span style={{ color: "var(--p-ink)" }}>
              {m.uptime_24h != null ? `${m.uptime_24h.toFixed(2)}%` : "—"}
            </span>
          </div>
          <div className="font-mono text-[14px] tabular-nums md:text-right">
            <span style={{ color: "var(--p-ink)" }}>
              {m.avg_latency_24h != null
                ? `${Math.round(m.avg_latency_24h)} ms`
                : "—"}
            </span>
          </div>
          <div className="md:flex md:justify-end">
            <StatusBadge status={m.status} paused={m.paused} />
          </div>
          <div className="flex items-center justify-end gap-1">
            {m.monitor_type !== "heartbeat" && (
              <button
                type="button"
                onClick={(e) => triggerNow(e, m)}
                aria-label={`Run check now for ${m.name}`}
                title="Run check now"
                className="pg-icon-btn"
              >
                <RefreshCw className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={(e) => togglePause(e, m)}
              aria-label={m.paused ? `Resume ${m.name}` : `Pause ${m.name}`}
              title={m.paused ? "Resume" : "Pause"}
              className="pg-icon-btn"
            >
              {m.paused ? (
                <Play className="h-4 w-4" />
              ) : (
                <Pause className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>
      </div>
    );
  };

  // Group monitors when groups exist
  const groupedSections: Array<{
    key: string;
    label: string;
    items: MonitorItem[];
  }> = [];

  if (groups.length > 0) {
    for (const g of groups) {
      const items = filtered.filter((m) => m.group_id === g.id);
      if (items.length > 0) {
        groupedSections.push({ key: g.id, label: groupPath(g), items });
      }
    }
    const ungrouped = filtered.filter(
      (m) => !m.group_id || !groups.some((g) => g.id === m.group_id),
    );
    if (ungrouped.length > 0) {
      groupedSections.push({
        key: "ungrouped",
        label: "Ungrouped",
        items: ungrouped,
      });
    }
  }

  return (
    <div className="pg-enter space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-[1.1] sm:text-[34px]">Monitors</h1>
          <p
            className="mt-1.5 text-[15px]"
            style={{ color: "var(--p-muted)" }}
          >
            17 native protocols across web, synthetic workflows, external status
            feeds, networks, game servers, and heartbeats.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowOrganize((v) => !v)}
            className="pg-btn pg-btn--secondary"
          >
            <FolderPlus className="h-4 w-4" />
            <span>Groups &amp; tags</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setShowImport((v) => !v);
              setImportErr(null);
            }}
            className="pg-btn pg-btn--secondary"
          >
            <Upload className="h-4 w-4" />
            <span>Import JSON</span>
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            className="pg-btn pg-btn--secondary"
          >
            <Download className="h-4 w-4" />
            <span>Export</span>
          </button>
          <Link to="/monitors/new" className="pg-btn pg-btn--primary">
            <span>Add monitor</span>
            <ArrowGlyph />
          </Link>
        </div>
      </div>

      {/* Groups & Colored Tags Manager */}
      {showOrganize && (
        <section className="pg-panel grid grid-cols-1 gap-6 p-6 lg:grid-cols-2">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-[16px] font-medium">Monitor groups</h2>
              <button
                type="button"
                onClick={() => setShowOrganize(false)}
                aria-label="Close groups and tags panel"
                className="pg-icon-btn lg:hidden"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form
              onSubmit={handleCreateGroup}
              className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_150px_auto]"
            >
              <input
                type="text"
                required
                aria-label="New group name"
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                placeholder="Production APIs"
                className="pg-input"
              />
              <select
                aria-label="Parent group"
                value={newGroupParent}
                onChange={(e) => setNewGroupParent(e.target.value)}
                className="pg-select"
              >
                <option value="">Top-level</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    Inside {g.name}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="pg-btn pg-btn--primary pg-btn--compact"
              >
                Add group
              </button>
            </form>
            {groups.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {groups.map((g) => (
                  <span
                    key={g.id}
                    className="pg-chip inline-flex items-center gap-2"
                  >
                    <span>{groupPath(g)}</span>
                    <button
                      type="button"
                      onClick={() => handleDeleteGroup(g.id)}
                      aria-label={`Delete group ${g.name}`}
                      className="opacity-70 hover:opacity-100"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-[16px] font-medium">Colored tags</h2>
              <button
                type="button"
                onClick={() => setShowOrganize(false)}
                aria-label="Close groups and tags panel"
                className="pg-icon-btn hidden lg:inline-flex"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form
              onSubmit={handleCreateTag}
              className="flex flex-wrap items-center gap-2"
            >
              <input
                type="text"
                required
                aria-label="New tag name"
                value={newTagName}
                onChange={(e) => setNewTagName(e.target.value)}
                placeholder="tier-1"
                className="pg-input flex-1"
              />
              <div className="flex items-center gap-1.5">
                {TAG_SWATCHES.map((swatch) => (
                  <button
                    key={swatch}
                    type="button"
                    aria-label={`Select color ${swatch}`}
                    onClick={() => setNewTagColor(swatch)}
                    className="h-7 w-7 rounded-[4px] border"
                    style={{
                      backgroundColor: swatch,
                      borderColor:
                        newTagColor === swatch
                          ? "#ffffff"
                          : "rgba(255,255,255,0.2)",
                    }}
                  />
                ))}
              </div>
              <button
                type="submit"
                className="pg-btn pg-btn--primary pg-btn--compact"
              >
                Save tag
              </button>
            </form>
            {tags.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {tags.map((t) => (
                  <span
                    key={t.id}
                    className="pg-chip inline-flex items-center gap-1.5"
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: t.color }}
                    />
                    <span>{t.name}</span>
                    <button
                      type="button"
                      onClick={() => handleDeleteTag(t.id)}
                      aria-label={`Delete tag ${t.name}`}
                      className="opacity-70 hover:opacity-100"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Uptime Kuma / UptimeKit / PulseGrid Importer */}
      {showImport && (
        <section className="pg-panel space-y-4 p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-[17px] font-medium">
                Import monitors from JSON
              </h2>
              <p className="mt-1 text-[14px]" style={{ color: "var(--p-muted)" }}>
                Supports Uptime Kuma backup exports, UptimeKit JSON, and
                PulseGrid declarative config files.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowImport(false)}
              aria-label="Close import panel"
              className="pg-icon-btn"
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
                className="pg-input"
              >
                <option value="auto">Auto-detect format</option>
                <option value="uptime_kuma">Uptime Kuma backup JSON</option>
                <option value="uptimekit">UptimeKit JSON</option>
                <option value="pulsegrid">PulseGrid declarative JSON</option>
              </select>
            </div>
            <div>
              <label htmlFor="imp-file" className="pg-label">
                Upload .json file (optional)
              </label>
              <input
                id="imp-file"
                type="file"
                accept=".json,application/json"
                onChange={handleFileUpload}
                className="pg-input py-2 text-[13px]"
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
              placeholder='{"monitorList": [{"name": "API", "type": "http", "url": "https://api.example.com", "interval": 60}]}'
              className="pg-input min-h-[140px] py-3 font-mono text-[13px]"
            />
          </div>

          {importErr && (
            <div
              role="alert"
              className="rounded-[4px] border px-3.5 py-2.5 text-[14px]"
              style={{
                borderColor: "var(--st-down-line)",
                backgroundColor: "var(--st-down-bg)",
                color: "var(--st-down)",
              }}
            >
              {importErr}
            </div>
          )}

          {importPreview && (
            <div
              className="space-y-3 rounded-[6px] border p-4"
              style={{
                borderColor: "var(--st-up-line)",
                backgroundColor: "var(--p-bg)",
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-[14px]">
                <span style={{ color: "var(--p-accent)" }}>
                  {importPreview.dry_run
                    ? `Preview (${importPreview.format_detected}): ${importPreview.monitors.length} ready to import`
                    : `Imported ${importPreview.imported_count} monitors (${importPreview.format_detected})`}
                </span>
                {importPreview.skipped.length > 0 && (
                  <span
                    className="font-mono text-[13px]"
                    style={{ color: "var(--st-warn)" }}
                  >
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
                    <span className="pg-chip">
                      +{importPreview.monitors.length - 12} more
                    </span>
                  )}
                </div>
              )}

              {importPreview.skipped.length > 0 && (
                <ul
                  className="space-y-1 text-[13px]"
                  style={{ color: "var(--st-warn)" }}
                >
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
              {importBusy ? "Checking..." : "Preview (dry run)"}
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

      {/* Category & Tag filter bar + search */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            className="flex flex-wrap gap-1.5"
            role="tablist"
            aria-label="Monitor categories"
          >
            {CATEGORIES.map((cat) => {
              const active = category === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setCategory(cat)}
                  className="min-h-[38px] rounded-[4px] border px-3.5 text-[13px] font-medium transition"
                  style={{
                    backgroundColor: active
                      ? "var(--p-active)"
                      : "var(--p-surface)",
                    borderColor: active ? "var(--st-up-line)" : "var(--p-line)",
                    color: active ? "var(--p-accent)" : "var(--p-muted)",
                  }}
                >
                  {cat}
                </button>
              );
            })}
          </div>

          <div className="relative w-full sm:w-64">
            <label htmlFor="monitor-search" className="sr-only">
              Filter monitors
            </label>
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2"
              style={{ color: "var(--p-muted)" }}
            />
            <input
              id="monitor-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter by name, type, or tag"
              className="pg-input min-h-[40px] pl-9 text-[14px]"
            />
          </div>
        </div>

        {allTagNames.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <Tag className="h-3.5 w-3.5" style={{ color: "var(--p-muted)" }} />
            <button
              type="button"
              onClick={() => setActiveTag(null)}
              className="rounded-[4px] border px-2.5 py-1 text-[12px] font-medium"
              style={{
                borderColor:
                  activeTag === null ? "var(--st-up-line)" : "var(--p-line)",
                backgroundColor:
                  activeTag === null ? "var(--p-active)" : "transparent",
                color:
                  activeTag === null ? "var(--p-accent)" : "var(--p-muted)",
              }}
            >
              All tags
            </button>
            {allTagNames.map((t) => {
              const c = tagColorMap.get(t) ?? "#c6f19d";
              const active = activeTag === t;
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => setActiveTag(active ? null : t)}
                  className="inline-flex items-center gap-1.5 rounded-[4px] border px-2.5 py-1 font-mono text-[12px]"
                  style={{
                    borderColor: active ? c : "var(--p-line)",
                    backgroundColor: active ? "var(--p-active)" : "transparent",
                    color: active ? "var(--p-ink)" : "var(--p-muted)",
                  }}
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: c }}
                  />
                  {t}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Ledger Table (Collapsible Groups when configured) */}
      <section className="pg-panel overflow-hidden">
        {filtered.length === 0 ? (
          <div
            className="px-6 py-12 text-center text-[15px]"
            style={{ color: "var(--p-muted)" }}
          >
            {monitors.length === 0
              ? "No monitors configured yet."
              : "No monitors match the current filter."}
          </div>
        ) : (
          <>
            <div
              className="hidden grid-cols-[minmax(0,1fr)_96px_90px_130px_84px] items-center gap-4 border-b px-5 py-2.5 text-[13px] font-medium md:grid"
              style={{
                borderColor: "var(--p-line)",
                color: "var(--p-muted)",
              }}
            >
              <span>Monitor</span>
              <span className="text-right">24h</span>
              <span className="text-right">Avg</span>
              <span className="text-right">Status</span>
              <span className="text-right">Actions</span>
            </div>

            {groupedSections.length > 0 ? (
              <div className="divide-y" style={{ borderColor: "var(--p-line)" }}>
                {groupedSections.map((sec) => {
                  const collapsed = !!collapsedGroups[sec.key];
                  return (
                    <div key={sec.key} style={{ borderColor: "var(--p-line)" }}>
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsedGroups((prev) => ({
                            ...prev,
                            [sec.key]: !prev[sec.key],
                          }))
                        }
                        className="flex w-full items-center justify-between px-5 py-2.5 text-left text-[13px] font-medium"
                        style={{
                          backgroundColor: "var(--p-surface-2)",
                          color: "var(--p-ink)",
                        }}
                      >
                        <span className="flex items-center gap-2">
                          {collapsed ? (
                            <ChevronRight className="h-4 w-4" />
                          ) : (
                            <ChevronDown className="h-4 w-4" />
                          )}
                          <span>{sec.label}</span>
                        </span>
                        <span
                          className="font-mono text-[12px]"
                          style={{ color: "var(--p-muted)" }}
                        >
                          {sec.items.length}
                        </span>
                      </button>
                      {!collapsed && (
                        <div
                          className="divide-y"
                          style={{ borderColor: "var(--p-line)" }}
                        >
                          {sec.items.map(renderMonitorRow)}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div
                className="divide-y"
                style={{ borderColor: "var(--p-line)" }}
              >
                {filtered.map(renderMonitorRow)}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
