import {
  ArrowDown,
  ArrowUp,
  CalendarClock,
  ExternalLink,
  Globe,
  Layers,
  Lock,
  Mail,
  Palette,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowGlyph } from "../components/BrandMark";
import {
  type MaintenanceItem,
  type MonitorGroupItem,
  type MonitorItem,
  type StatusPageItem,
  type StatusPageStructureResponse,
  type SubscriberItem,
  api,
} from "../lib/api";
import {
  BAR_STYLES,
  COLOR_THEMES,
  LAYOUT_THEMES,
} from "../lib/status-themes";

function toLocalDatetimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

interface DraftMonitorEntry {
  monitor_id: string;
  display_name: string;
}

interface DraftSection {
  key: string;
  name: string;
  collapsible: boolean;
  collapsed_by_default: boolean;
  monitors: DraftMonitorEntry[];
}

function BarStylePreview({ style }: { style: "bars" | "signal" | "blocks" }) {
  const sample = [
    "up",
    "up",
    "up",
    "up",
    "warn",
    "up",
    "up",
    "up",
    "down",
    "up",
    "up",
    "up",
    "up",
    "up",
  ];
  const colorOf = (s: string) =>
    s === "up"
      ? "var(--st-up)"
      : s === "warn"
        ? "var(--st-warn)"
        : "var(--st-down)";

  if (style === "signal") {
    return (
      <div className="flex h-3 w-full overflow-hidden rounded-[3px]">
        {sample.map((s, idx) => (
          <span
            key={idx}
            className="h-full flex-1"
            style={{
              backgroundColor: colorOf(s),
              borderLeft:
                idx > 0 && sample[idx - 1] !== s
                  ? "1px solid var(--p-bg)"
                  : undefined,
            }}
          />
        ))}
      </div>
    );
  }
  if (style === "blocks") {
    return (
      <div className="flex h-3 w-full gap-[2px]">
        {sample.map((s, idx) => (
          <span
            key={idx}
            className="h-full flex-1 rounded-[1px]"
            style={{ backgroundColor: colorOf(s) }}
          />
        ))}
      </div>
    );
  }
  return (
    <div className="flex h-3.5 w-full gap-[3px]">
      {sample.map((s, idx) => (
        <span
          key={idx}
          className="h-full flex-1 rounded-[2px]"
          style={{ backgroundColor: colorOf(s) }}
        />
      ))}
    </div>
  );
}

export function StatusPagesPage() {
  const [pages, setPages] = useState<StatusPageItem[]>([]);
  const [monitors, setMonitors] = useState<MonitorItem[]>([]);
  const [monitorGroups, setMonitorGroups] = useState<MonitorGroupItem[]>([]);
  const [maintenances, setMaintenances] = useState<MaintenanceItem[]>([]);

  // Create status page state
  const [slug, setSlug] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [customDomain, setCustomDomain] = useState("");
  const [theme, setTheme] = useState("forest");
  const [layoutTheme, setLayoutTheme] = useState<
    "classic" | "signal" | "flat" | "spark"
  >("classic");
  const [barStyle, setBarStyle] = useState<"bars" | "signal" | "blocks">(
    "bars",
  );
  const [barDays, setBarDays] = useState(90);
  const [createPassword, setCreatePassword] = useState("");
  const [createPrecision, setCreatePrecision] = useState(2);
  // Map of monitor_id -> category name on create
  const [createMonitors, setCreateMonitors] = useState<Record<string, string>>(
    {},
  );
  const [error, setError] = useState<string | null>(null);

  // Active panel state (only one open at a time for clarity)
  const [structurePage, setStructurePage] = useState<StatusPageItem | null>(
    null,
  );
  const [sections, setSections] = useState<DraftSection[]>([]);
  const [structureLoading, setStructureLoading] = useState(false);
  const [structureSaving, setStructureSaving] = useState(false);
  const [structureErr, setStructureErr] = useState<string | null>(null);
  const [structureSaved, setStructureSaved] = useState(false);

  // Design / theme / domain customization panel state
  const [editingPage, setEditingPage] = useState<StatusPageItem | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [editDomain, setEditDomain] = useState("");
  const [editTheme, setEditTheme] = useState("forest");
  const [editLayoutTheme, setEditLayoutTheme] = useState<
    "classic" | "signal" | "flat" | "spark"
  >("classic");
  const [editBarStyle, setEditBarStyle] = useState<
    "bars" | "signal" | "blocks"
  >("bars");
  const [editBarDays, setEditBarDays] = useState(90);
  const [editSecCollapsible, setEditSecCollapsible] = useState(true);
  const [editSecCollapsed, setEditSecCollapsed] = useState(false);
  const [editAccent, setEditAccent] = useState("");
  const [editLogo, setEditLogo] = useState("");
  const [editFavicon, setEditFavicon] = useState("");
  const [editFooter, setEditFooter] = useState("");
  const [editCss, setEditCss] = useState("");
  const [editHidePowered, setEditHidePowered] = useState(false);
  const [editPassword, setEditPassword] = useState("");
  const [editClearPassword, setEditClearPassword] = useState(false);
  const [editPrecision, setEditPrecision] = useState(2);
  const [editErr, setEditErr] = useState<string | null>(null);
  const [editSaved, setEditSaved] = useState(false);

  // Subscribers drawer state
  const [subsPage, setSubsPage] = useState<StatusPageItem | null>(null);
  const [subs, setSubs] = useState<SubscriberItem[]>([]);

  // Maintenance window form state
  const [mwTitle, setMwTitle] = useState("");
  const [mwDesc, setMwDesc] = useState("");
  const [mwPageId, setMwPageId] = useState("");
  const [mwStart, setMwStart] = useState(() =>
    toLocalDatetimeInput(new Date(Date.now() + 15 * 60 * 1000)),
  );
  const [mwEnd, setMwEnd] = useState(() =>
    toLocalDatetimeInput(new Date(Date.now() + 75 * 60 * 1000)),
  );
  const [mwMonitors, setMwMonitors] = useState<string[]>([]);
  const [mwNotify, setMwNotify] = useState(true);
  const [mwErr, setMwErr] = useState<string | null>(null);

  const load = () => {
    api<StatusPageItem[]>("/api/v1/status-pages").then(setPages).catch(() => {});
    api<MonitorItem[]>("/api/v1/monitors").then(setMonitors).catch(() => {});
    api<MonitorGroupItem[]>("/api/v1/groups")
      .then(setMonitorGroups)
      .catch(() => {});
    api<MaintenanceItem[]>("/api/v1/maintenance")
      .then(setMaintenances)
      .catch(() => {});
  };
  useEffect(load, []);

  const groupNameById = Object.fromEntries(
    monitorGroups.map((g) => [g.id, g.name]),
  );
  const monitorById = Object.fromEntries(monitors.map((m) => [m.id, m]));

  const toggleCreateMonitor = (m: MonitorItem) => {
    setCreateMonitors((prev) => {
      if (m.id in prev) {
        const next = { ...prev };
        delete next[m.id];
        return next;
      }
      const defaultCat =
        (m.group_id && groupNameById[m.group_id]) || "Core Services";
      return { ...prev, [m.id]: defaultCat };
    });
  };

  const toggleMwMonitor = (id: string) => {
    setMwMonitors((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const entries = Object.entries(createMonitors);
      await api("/api/v1/status-pages", {
        method: "POST",
        body: JSON.stringify({
          slug,
          title,
          description: description.trim() || null,
          custom_domain: customDomain.trim() || null,
          theme,
          layout_theme: layoutTheme,
          bar_style: barStyle,
          bar_days: barDays,
          password: createPassword.trim() || null,
          uptime_precision: createPrecision,
          monitors: entries.map(([mid, group_name], idx) => ({
            monitor_id: mid,
            group_name: group_name.trim() || "Services",
            sort_order: idx,
          })),
        }),
      });
      setSlug("");
      setTitle("");
      setDescription("");
      setCustomDomain("");
      setCreatePassword("");
      setCreatePrecision(2);
      setCreateMonitors({});
      load();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to create status page",
      );
    }
  };

  // --- Structure & Monitors Editor ---
  const openStructure = async (p: StatusPageItem) => {
    setEditingPage(null);
    setSubsPage(null);
    setStructurePage(p);
    setStructureErr(null);
    setStructureSaved(false);
    setStructureLoading(true);
    try {
      const res = await api<StatusPageStructureResponse>(
        `/api/v1/status-pages/${p.id}/structure`,
      );
      if (res.sections.length === 0) {
        setSections([
          {
            key: `sec-${Date.now()}`,
            name: "Core Services",
            collapsible: p.sections_collapsible_default ?? true,
            collapsed_by_default: p.sections_collapsed_default ?? false,
            monitors: [],
          },
        ]);
      } else {
        setSections(
          res.sections.map((s, idx) => ({
            key: s.id || `sec-${idx}-${Date.now()}`,
            name: s.name,
            collapsible: s.collapsible,
            collapsed_by_default: s.collapsed_by_default,
            monitors: s.monitors.map((m) => ({
              monitor_id: m.monitor_id,
              display_name: m.display_name ?? "",
            })),
          })),
        );
      }
    } catch (err) {
      setStructureErr(
        err instanceof Error ? err.message : "Failed to load structure",
      );
      setSections([]);
    } finally {
      setStructureLoading(false);
    }
  };

  const placedMonitorIds = new Set(
    sections.flatMap((s) => s.monitors.map((m) => m.monitor_id)),
  );
  const unplacedMonitors = monitors.filter((m) => !placedMonitorIds.has(m.id));

  const addSection = () => {
    setStructureSaved(false);
    setSections((prev) => [
      ...prev,
      {
        key: `sec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: `Category ${prev.length + 1}`,
        collapsible: structurePage?.sections_collapsible_default ?? true,
        collapsed_by_default:
          structurePage?.sections_collapsed_default ?? false,
        monitors: [],
      },
    ]);
  };

  const updateSection = (idx: number, patch: Partial<DraftSection>) => {
    setStructureSaved(false);
    setSections((prev) =>
      prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)),
    );
  };

  const moveSection = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= sections.length) return;
    setStructureSaved(false);
    setSections((prev) => {
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const removeSection = (idx: number) => {
    setStructureSaved(false);
    setSections((prev) => prev.filter((_, i) => i !== idx));
  };

  const addMonitorToSection = (secIdx: number, monitorId: string) => {
    if (!monitorId) return;
    setStructureSaved(false);
    setSections((prev) =>
      prev.map((s, i) =>
        i === secIdx
          ? {
              ...s,
              monitors: [
                ...s.monitors,
                { monitor_id: monitorId, display_name: "" },
              ],
            }
          : s,
      ),
    );
  };

  const addAllUnplacedToSection = (secIdx: number) => {
    if (unplacedMonitors.length === 0) return;
    setStructureSaved(false);
    setSections((prev) =>
      prev.map((s, i) =>
        i === secIdx
          ? {
              ...s,
              monitors: [
                ...s.monitors,
                ...unplacedMonitors.map((m) => ({
                  monitor_id: m.id,
                  display_name: "",
                })),
              ],
            }
          : s,
      ),
    );
  };

  const updateMonitorDisplayName = (
    secIdx: number,
    monIdx: number,
    display_name: string,
  ) => {
    setStructureSaved(false);
    setSections((prev) =>
      prev.map((s, i) =>
        i === secIdx
          ? {
              ...s,
              monitors: s.monitors.map((m, j) =>
                j === monIdx ? { ...m, display_name } : m,
              ),
            }
          : s,
      ),
    );
  };

  const moveMonitorInSection = (
    secIdx: number,
    monIdx: number,
    dir: -1 | 1,
  ) => {
    setStructureSaved(false);
    setSections((prev) =>
      prev.map((s, i) => {
        if (i !== secIdx) return s;
        const target = monIdx + dir;
        if (target < 0 || target >= s.monitors.length) return s;
        const nextMons = [...s.monitors];
        const [item] = nextMons.splice(monIdx, 1);
        nextMons.splice(target, 0, item);
        return { ...s, monitors: nextMons };
      }),
    );
  };

  const moveMonitorToSection = (
    fromSecIdx: number,
    monIdx: number,
    toSecIdx: number,
  ) => {
    if (fromSecIdx === toSecIdx) return;
    setStructureSaved(false);
    setSections((prev) => {
      const moved = prev[fromSecIdx]?.monitors[monIdx];
      if (!moved) return prev;
      return prev.map((s, i) => {
        if (i === fromSecIdx) {
          return {
            ...s,
            monitors: s.monitors.filter((_, j) => j !== monIdx),
          };
        }
        if (i === toSecIdx) {
          return { ...s, monitors: [...s.monitors, moved] };
        }
        return s;
      });
    });
  };

  const removeMonitorFromSection = (secIdx: number, monIdx: number) => {
    setStructureSaved(false);
    setSections((prev) =>
      prev.map((s, i) =>
        i === secIdx
          ? { ...s, monitors: s.monitors.filter((_, j) => j !== monIdx) }
          : s,
      ),
    );
  };

  const handleSaveStructure = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!structurePage) return;
    setStructureErr(null);
    setStructureSaved(false);
    setStructureSaving(true);
    try {
      await api<StatusPageStructureResponse>(
        `/api/v1/status-pages/${structurePage.id}/structure`,
        {
          method: "PUT",
          body: JSON.stringify({
            sections: sections.map((s, secIdx) => ({
              name: s.name.trim() || "Services",
              sort_order: secIdx,
              collapsible: s.collapsible,
              collapsed_by_default: s.collapsed_by_default,
              monitors: s.monitors.map((m, monIdx) => ({
                monitor_id: m.monitor_id,
                display_name: m.display_name.trim() || null,
                sort_order: monIdx,
              })),
            })),
          }),
        },
      );
      setStructureSaved(true);
      load();
    } catch (err) {
      setStructureErr(
        err instanceof Error ? err.message : "Failed to save structure",
      );
    } finally {
      setStructureSaving(false);
    }
  };

  // --- Design, Themes & Domain Editor ---
  const openEditor = (p: StatusPageItem) => {
    setStructurePage(null);
    setSubsPage(null);
    setEditingPage(p);
    setEditTitle(p.title);
    setEditDesc(p.description ?? "");
    setEditDomain(p.custom_domain ?? "");
    setEditTheme(p.theme || "forest");
    setEditLayoutTheme(
      (p.layout_theme as "classic" | "signal" | "flat" | "spark") || "classic",
    );
    setEditBarStyle((p.bar_style as "bars" | "signal" | "blocks") || "bars");
    setEditBarDays(p.bar_days ?? 90);
    setEditSecCollapsible(p.sections_collapsible_default ?? true);
    setEditSecCollapsed(p.sections_collapsed_default ?? false);
    setEditAccent(p.accent_color ?? "");
    setEditLogo(p.logo_url ?? "");
    setEditFavicon(p.favicon_url ?? "");
    setEditFooter(p.footer_text ?? "");
    setEditCss(p.custom_css ?? "");
    setEditHidePowered(p.hide_powered_by);
    setEditPassword("");
    setEditClearPassword(false);
    setEditPrecision(p.uptime_precision ?? 2);
    setEditErr(null);
    setEditSaved(false);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPage) return;
    setEditErr(null);
    setEditSaved(false);
    try {
      const updated = await api<StatusPageItem>(
        `/api/v1/status-pages/${editingPage.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            title: editTitle,
            description: editDesc,
            custom_domain: editDomain,
            theme: editTheme,
            layout_theme: editLayoutTheme,
            bar_style: editBarStyle,
            bar_days: editBarDays,
            sections_collapsible_default: editSecCollapsible,
            sections_collapsed_default: editSecCollapsed,
            accent_color: editAccent,
            logo_url: editLogo,
            favicon_url: editFavicon,
            footer_text: editFooter,
            custom_css: editCss,
            hide_powered_by: editHidePowered,
            password: editPassword.trim() || null,
            clear_password: editClearPassword,
            uptime_precision: editPrecision,
          }),
        },
      );
      setEditingPage(updated);
      setEditPassword("");
      setEditClearPassword(false);
      setEditSaved(true);
      load();
    } catch (err) {
      setEditErr(err instanceof Error ? err.message : "Failed to update page");
    }
  };

  const openSubscribers = async (p: StatusPageItem) => {
    setStructurePage(null);
    setEditingPage(null);
    setSubsPage(p);
    try {
      const list = await api<SubscriberItem[]>(
        `/api/v1/status-pages/${p.id}/subscribers`,
      );
      setSubs(list);
    } catch {
      setSubs([]);
    }
  };

  const handleDeleteSubscriber = async (subId: string) => {
    if (!subsPage) return;
    await api(`/api/v1/status-pages/${subsPage.id}/subscribers/${subId}`, {
      method: "DELETE",
    });
    setSubs((prev) => prev.filter((s) => s.id !== subId));
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this status page?")) return;
    await api(`/api/v1/status-pages/${id}`, { method: "DELETE" });
    if (editingPage?.id === id) setEditingPage(null);
    if (structurePage?.id === id) setStructurePage(null);
    if (subsPage?.id === id) setSubsPage(null);
    load();
  };

  const handleCreateMaintenance = async (e: React.FormEvent) => {
    e.preventDefault();
    setMwErr(null);
    try {
      await api("/api/v1/maintenance", {
        method: "POST",
        body: JSON.stringify({
          title: mwTitle,
          description: mwDesc.trim() || null,
          status_page_id: mwPageId || null,
          starts_at: new Date(mwStart).toISOString(),
          ends_at: new Date(mwEnd).toISOString(),
          monitor_ids: mwMonitors,
          notify_subscribers: mwNotify,
        }),
      });
      setMwTitle("");
      setMwDesc("");
      setMwMonitors([]);
      load();
    } catch (err) {
      setMwErr(
        err instanceof Error ? err.message : "Failed to schedule maintenance",
      );
    }
  };

  const handleDeleteMaintenance = async (id: string) => {
    if (!confirm("Cancel and delete this maintenance window?")) return;
    await api(`/api/v1/maintenance/${id}`, { method: "DELETE" });
    load();
  };

  const nowMs = Date.now();

  return (
    <div className="pg-enter space-y-6">
      <div>
        <h1 className="text-[28px] leading-[1.1] sm:text-[34px]">
          Status pages &amp; maintenance
        </h1>
        <p
          className="mt-1.5 text-[15px]"
          style={{ color: "var(--p-muted)" }}
        >
          Choose which monitors appear under each category, customize layouts
          and palettes, configure custom domains, and schedule maintenance
          windows.
        </p>
      </div>

      {/* Create Status Page */}
      <form onSubmit={handleCreate} className="pg-panel space-y-5 p-6">
        <h2 className="text-[17px] font-medium">Create public status page</h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
          <div>
            <label htmlFor="sp-title" className="pg-label">
              Page title
            </label>
            <input
              id="sp-title"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Production Cloud Status"
              className="pg-input"
            />
          </div>
          <div>
            <label htmlFor="sp-slug" className="pg-label">
              URL slug
            </label>
            <input
              id="sp-slug"
              type="text"
              required
              value={slug}
              onChange={(e) => setSlug(e.target.value.toLowerCase())}
              placeholder="production"
              className="pg-input font-mono"
            />
          </div>
          <div>
            <label htmlFor="sp-domain" className="pg-label">
              Custom domain (optional)
            </label>
            <input
              id="sp-domain"
              type="text"
              value={customDomain}
              onChange={(e) => setCustomDomain(e.target.value.toLowerCase())}
              placeholder="status.example.com"
              className="pg-input font-mono"
            />
          </div>
          <div>
            <label htmlFor="sp-layout" className="pg-label">
              Page layout
            </label>
            <select
              id="sp-layout"
              value={layoutTheme}
              onChange={(e) =>
                setLayoutTheme(
                  e.target.value as "classic" | "signal" | "flat" | "spark",
                )
              }
              className="pg-input"
            >
              {LAYOUT_THEMES.map((lt) => (
                <option key={lt.id} value={lt.id}>
                  {lt.label} — {lt.summary.slice(0, 36)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="sp-theme" className="pg-label">
              Color palette
            </label>
            <select
              id="sp-theme"
              value={theme}
              onChange={(e) => setTheme(e.target.value)}
              className="pg-input"
            >
              {COLOR_THEMES.map((ct) => (
                <option key={ct.id} value={ct.id}>
                  {ct.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="sp-bar-style" className="pg-label">
              Uptime bar style
            </label>
            <select
              id="sp-bar-style"
              value={barStyle}
              onChange={(e) =>
                setBarStyle(e.target.value as "bars" | "signal" | "blocks")
              }
              className="pg-input"
            >
              {BAR_STYLES.map((bs) => (
                <option key={bs.id} value={bs.id}>
                  {bs.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="sp-bar-days" className="pg-label">
              History range
            </label>
            <select
              id="sp-bar-days"
              value={barDays}
              onChange={(e) => setBarDays(Number(e.target.value))}
              className="pg-input"
            >
              <option value={30}>30 days</option>
              <option value={60}>60 days</option>
              <option value={90}>90 days</option>
            </select>
          </div>
          <div>
            <label htmlFor="sp-precision" className="pg-label">
              Uptime decimals
            </label>
            <select
              id="sp-precision"
              value={createPrecision}
              onChange={(e) => setCreatePrecision(Number(e.target.value))}
              className="pg-input"
            >
              <option value={0}>0 (100%)</option>
              <option value={1}>1 (100.0%)</option>
              <option value={2}>2 (100.00%)</option>
              <option value={3}>3 (100.000%)</option>
              <option value={4}>4 (100.0000%)</option>
              <option value={5}>5 (100.00000%)</option>
              <option value={6}>6 (100.000000%)</option>
            </select>
          </div>
          <div className="md:col-span-2">
            <label htmlFor="sp-desc" className="pg-label">
              Description (optional)
            </label>
            <input
              id="sp-desc"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Live availability for core services"
              className="pg-input"
            />
          </div>
          <div className="md:col-span-2">
            <label htmlFor="sp-password" className="pg-label">
              Access password (optional)
            </label>
            <input
              id="sp-password"
              type="password"
              value={createPassword}
              onChange={(e) => setCreatePassword(e.target.value)}
              placeholder="Leave empty for public status page"
              className="pg-input"
            />
          </div>
        </div>

        {monitors.length > 0 && (
          <div className="space-y-2.5">
            <div className="pg-label">
              Monitors &amp; categories (click to include, customize category
              per monitor)
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {monitors.map((m) => {
                const active = m.id in createMonitors;
                return (
                  <div
                    key={m.id}
                    className="flex items-center justify-between gap-2 rounded-[4px] border px-3 py-2 transition"
                    style={{
                      borderColor: active
                        ? "var(--st-up-line)"
                        : "var(--p-line)",
                      backgroundColor: active
                        ? "var(--p-active)"
                        : "var(--p-bg)",
                    }}
                  >
                    <label className="flex min-w-0 cursor-pointer items-center gap-2 text-[13px]">
                      <input
                        type="checkbox"
                        checked={active}
                        onChange={() => toggleCreateMonitor(m)}
                        className="h-4 w-4 shrink-0 accent-[#c6f19d]"
                      />
                      <span
                        className="truncate font-medium"
                        style={{
                          color: active ? "var(--p-ink)" : "var(--p-muted)",
                        }}
                      >
                        {m.name}
                      </span>
                    </label>
                    {active && (
                      <input
                        type="text"
                        aria-label={`Category for ${m.name}`}
                        value={createMonitors[m.id]}
                        onChange={(e) =>
                          setCreateMonitors((prev) => ({
                            ...prev,
                            [m.id]: e.target.value,
                          }))
                        }
                        placeholder="Category"
                        className="pg-input h-8 w-[135px] shrink-0 px-2 py-1 text-[12px]"
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {error && (
          <p
            role="alert"
            className="text-[14px]"
            style={{ color: "var(--st-down)" }}
          >
            {error}
          </p>
        )}

        <button type="submit" className="pg-btn pg-btn--primary">
          <span>Create status page</span>
          <ArrowGlyph />
        </button>
      </form>

      {/* Status Pages List */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {pages.map((p) => {
          const paletteMeta =
            COLOR_THEMES.find((c) => c.id === p.theme) ?? COLOR_THEMES[0];
          const layoutMeta =
            LAYOUT_THEMES.find((l) => l.id === p.layout_theme) ??
            LAYOUT_THEMES[0];
          return (
            <article
              key={p.id}
              className="pg-card-interactive flex flex-col justify-between p-5"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <Globe
                      className="h-4 w-4 shrink-0"
                      style={{ color: p.accent_color || "var(--p-accent)" }}
                    />
                    <h3 className="text-[17px] font-medium">{p.title}</h3>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openStructure(p)}
                      aria-label={`Edit monitors and categories for ${p.title}`}
                      title="Monitors & categories structure"
                      className="pg-icon-btn"
                      style={
                        structurePage?.id === p.id
                          ? {
                              borderColor: "var(--p-accent)",
                              color: "var(--p-accent)",
                            }
                          : undefined
                      }
                    >
                      <Layers className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditor(p)}
                      aria-label={`Customize theme and settings for ${p.title}`}
                      title="Design, themes, domain & password"
                      className="pg-icon-btn"
                      style={
                        editingPage?.id === p.id
                          ? {
                              borderColor: "var(--p-accent)",
                              color: "var(--p-accent)",
                            }
                          : undefined
                      }
                    >
                      <Palette className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => openSubscribers(p)}
                      aria-label={`View subscribers for ${p.title}`}
                      title="Email & webhook subscribers"
                      className="pg-icon-btn"
                      style={
                        subsPage?.id === p.id
                          ? {
                              borderColor: "var(--p-accent)",
                              color: "var(--p-accent)",
                            }
                          : undefined
                      }
                    >
                      <Mail className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(p.id)}
                      aria-label={`Delete status page ${p.title}`}
                      className="pg-icon-btn"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
                {p.description && (
                  <p
                    className="mt-1.5 text-[14px]"
                    style={{ color: "var(--p-muted)" }}
                  >
                    {p.description}
                  </p>
                )}
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  {p.password_protected && (
                    <span
                      className="pg-chip inline-flex items-center gap-1"
                      style={{ color: "var(--st-warn)" }}
                    >
                      <Lock className="h-3 w-3" />
                      Password protected
                    </span>
                  )}
                  {p.custom_domain && (
                    <span className="pg-chip">{p.custom_domain}</span>
                  )}
                  <span className="pg-chip">{layoutMeta.label} layout</span>
                  <span className="pg-chip inline-flex items-center gap-1.5">
                    <span
                      className="h-2.5 w-2.5 rounded-full border"
                      style={{
                        backgroundColor: paletteMeta.bg,
                        borderColor: paletteMeta.accent,
                      }}
                    />
                    {paletteMeta.label}
                  </span>
                  <span className="pg-chip font-mono">
                    {p.bar_days ?? 90}d · {p.bar_style ?? "bars"}
                  </span>
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <Link
                    to={`/status/${p.slug}`}
                    className="pg-btn pg-btn--primary pg-btn--compact"
                  >
                    <span>Open /status/{p.slug}</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Link>
                  <button
                    type="button"
                    onClick={() => openStructure(p)}
                    className="pg-btn pg-btn--secondary pg-btn--compact"
                  >
                    <Layers className="h-3.5 w-3.5" />
                    <span>Structure</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditor(p)}
                    className="pg-btn pg-btn--secondary pg-btn--compact"
                  >
                    <Palette className="h-3.5 w-3.5" />
                    <span>Theme &amp; settings</span>
                  </button>
                  {!p.password_protected && (
                    <>
                      <a
                        href={`/status/${p.slug}/badge.svg`}
                        target="_blank"
                        rel="noreferrer"
                        className="pg-btn pg-btn--secondary pg-btn--compact"
                      >
                        SVG
                      </a>
                      <a
                        href={`/status/${p.slug}/rss.xml`}
                        target="_blank"
                        rel="noreferrer"
                        className="pg-btn pg-btn--secondary pg-btn--compact"
                      >
                        RSS
                      </a>
                      <a
                        href={`/status/${p.slug}/summary.json`}
                        target="_blank"
                        rel="noreferrer"
                        className="pg-btn pg-btn--secondary pg-btn--compact font-mono"
                      >
                        JSON
                      </a>
                    </>
                  )}
                </div>
              </div>
            </article>
          );
        })}
      </div>

      {/* Structure & Categories Editor Panel */}
      {structurePage && (
        <form
          onSubmit={handleSaveStructure}
          className="pg-panel space-y-5 p-6"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-[18px] font-medium">
                Structure &amp; monitors — &ldquo;{structurePage.title}&rdquo;
              </h2>
              <p
                className="mt-1 text-[14px]"
                style={{ color: "var(--p-muted)" }}
              >
                Organize which monitors appear on this status page, group them
                into custom categories, reorder sections or services, and set
                optional public display names.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setStructurePage(null)}
              aria-label="Close structure panel"
              className="pg-icon-btn"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {structureLoading ? (
            <p className="text-[14px]" style={{ color: "var(--p-muted)" }}>
              Loading categories and monitors...
            </p>
          ) : (
            <div className="space-y-4">
              {sections.map((sec, secIdx) => (
                <div
                  key={sec.key}
                  className="space-y-4 rounded-[6px] border p-4"
                  style={{
                    borderColor: "var(--p-line-strong)",
                    backgroundColor: "var(--p-bg)",
                  }}
                >
                  <div className="flex flex-wrap items-end justify-between gap-3">
                    <div className="min-w-[220px] flex-1">
                      <label
                        htmlFor={`sec-name-${sec.key}`}
                        className="pg-label"
                      >
                        Category / section name
                      </label>
                      <input
                        id={`sec-name-${sec.key}`}
                        type="text"
                        required
                        value={sec.name}
                        onChange={(e) =>
                          updateSection(secIdx, { name: e.target.value })
                        }
                        placeholder="e.g. Web & API, Game Nodes, VPS Hypervisors"
                        className="pg-input"
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-4 pb-1">
                      <label className="flex items-center gap-2 text-[13px]">
                        <input
                          type="checkbox"
                          checked={sec.collapsible}
                          onChange={(e) =>
                            updateSection(secIdx, {
                              collapsible: e.target.checked,
                              collapsed_by_default: e.target.checked
                                ? sec.collapsed_by_default
                                : false,
                            })
                          }
                          className="h-4 w-4 accent-[#c6f19d]"
                        />
                        <span>Collapsible</span>
                      </label>
                      <label className="flex items-center gap-2 text-[13px]">
                        <input
                          type="checkbox"
                          disabled={!sec.collapsible}
                          checked={sec.collapsed_by_default}
                          onChange={(e) =>
                            updateSection(secIdx, {
                              collapsed_by_default: e.target.checked,
                            })
                          }
                          className="h-4 w-4 accent-[#c6f19d]"
                        />
                        <span
                          style={{
                            color: sec.collapsible
                              ? "var(--p-ink)"
                              : "var(--p-muted)",
                          }}
                        >
                          Collapsed by default
                        </span>
                      </label>
                    </div>
                    <div className="flex items-center gap-1 pb-0.5">
                      <button
                        type="button"
                        disabled={secIdx === 0}
                        onClick={() => moveSection(secIdx, -1)}
                        aria-label={`Move category ${sec.name} up`}
                        title="Move category up"
                        className="pg-icon-btn disabled:opacity-35"
                      >
                        <ArrowUp className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        disabled={secIdx === sections.length - 1}
                        onClick={() => moveSection(secIdx, 1)}
                        aria-label={`Move category ${sec.name} down`}
                        title="Move category down"
                        className="pg-icon-btn disabled:opacity-35"
                      >
                        <ArrowDown className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeSection(secIdx)}
                        aria-label={`Remove category ${sec.name}`}
                        title="Delete category"
                        className="pg-icon-btn"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  {/* Assigned monitors in this category */}
                  <div className="space-y-2">
                    {sec.monitors.length === 0 ? (
                      <p
                        className="rounded-[4px] border border-dashed px-3 py-3 text-[13px]"
                        style={{
                          borderColor: "var(--p-line)",
                          color: "var(--p-muted)",
                        }}
                      >
                        No monitors in this category yet. Add one below.
                      </p>
                    ) : (
                      sec.monitors.map((entry, monIdx) => {
                        const m = monitorById[entry.monitor_id];
                        return (
                          <div
                            key={entry.monitor_id}
                            className="flex flex-wrap items-center justify-between gap-2.5 rounded-[4px] border px-3 py-2.5"
                            style={{
                              borderColor: "var(--p-line)",
                              backgroundColor: "var(--p-surface)",
                            }}
                          >
                            <div className="min-w-[180px] flex-1">
                              <div className="flex items-center gap-2">
                                <span
                                  className="h-2 w-2 rounded-full"
                                  style={{
                                    backgroundColor:
                                      m?.status === "up"
                                        ? "var(--st-up)"
                                        : m?.status === "down"
                                          ? "var(--st-down)"
                                          : m?.status === "degraded"
                                            ? "var(--st-warn)"
                                            : "var(--p-muted)",
                                  }}
                                />
                                <span className="text-[14px] font-medium">
                                  {m?.name ?? entry.monitor_id}
                                </span>
                                {m && (
                                  <span className="pg-chip font-mono text-[11px] uppercase">
                                    {m.monitor_type}
                                  </span>
                                )}
                              </div>
                            </div>

                            <input
                              type="text"
                              aria-label={`Public display name for ${m?.name ?? entry.monitor_id}`}
                              value={entry.display_name}
                              onChange={(e) =>
                                updateMonitorDisplayName(
                                  secIdx,
                                  monIdx,
                                  e.target.value,
                                )
                              }
                              placeholder="Public name override (optional)"
                              className="pg-input h-9 w-full sm:w-[220px] text-[13px]"
                            />

                            {sections.length > 1 && (
                              <select
                                aria-label={`Move ${m?.name ?? "monitor"} to category`}
                                value={secIdx}
                                onChange={(e) =>
                                  moveMonitorToSection(
                                    secIdx,
                                    monIdx,
                                    Number(e.target.value),
                                  )
                                }
                                className="pg-input h-9 w-[150px] text-[13px]"
                              >
                                {sections.map((targetSec, tIdx) => (
                                  <option key={targetSec.key} value={tIdx}>
                                    {targetSec.name || `Category ${tIdx + 1}`}
                                  </option>
                                ))}
                              </select>
                            )}

                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={monIdx === 0}
                                onClick={() =>
                                  moveMonitorInSection(secIdx, monIdx, -1)
                                }
                                aria-label="Move monitor up"
                                className="pg-icon-btn h-8 w-8 disabled:opacity-35"
                              >
                                <ArrowUp className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={monIdx === sec.monitors.length - 1}
                                onClick={() =>
                                  moveMonitorInSection(secIdx, monIdx, 1)
                                }
                                aria-label="Move monitor down"
                                className="pg-icon-btn h-8 w-8 disabled:opacity-35"
                              >
                                <ArrowDown className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  removeMonitorFromSection(secIdx, monIdx)
                                }
                                aria-label={`Remove ${m?.name ?? "monitor"} from status page`}
                                className="pg-icon-btn h-8 w-8"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>

                  {/* Add monitor picker for this category */}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <select
                      aria-label={`Add monitor to ${sec.name}`}
                      value=""
                      onChange={(e) =>
                        addMonitorToSection(secIdx, e.target.value)
                      }
                      disabled={unplacedMonitors.length === 0}
                      className="pg-input h-9 max-w-[320px] text-[13px]"
                    >
                      <option value="">
                        {unplacedMonitors.length === 0
                          ? "All organization monitors are placed"
                          : `+ Add monitor to "${sec.name}" (${unplacedMonitors.length} available)`}
                      </option>
                      {unplacedMonitors.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} ({m.monitor_type})
                        </option>
                      ))}
                    </select>
                    {unplacedMonitors.length > 0 && (
                      <button
                        type="button"
                        onClick={() => addAllUnplacedToSection(secIdx)}
                        className="pg-btn pg-btn--secondary pg-btn--compact"
                      >
                        Add all remaining ({unplacedMonitors.length})
                      </button>
                    )}
                  </div>
                </div>
              ))}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={addSection}
                  className="pg-btn pg-btn--secondary"
                >
                  <Plus className="h-4 w-4" />
                  <span>Add category</span>
                </button>

                <button
                  type="submit"
                  disabled={structureSaving}
                  className="pg-btn pg-btn--primary"
                >
                  <span>
                    {structureSaving ? "Saving..." : "Save structure"}
                  </span>
                  <ArrowGlyph />
                </button>
              </div>

              {structureErr && (
                <p
                  role="alert"
                  className="text-[14px]"
                  style={{ color: "var(--st-down)" }}
                >
                  {structureErr}
                </p>
              )}
              {structureSaved && (
                <p
                  role="status"
                  className="text-[14px]"
                  style={{ color: "var(--st-up)" }}
                >
                  Status page categories and monitors saved.
                </p>
              )}
            </div>
          )}
        </form>
      )}

      {/* Design, Themes, Domain & Password Customization Panel */}
      {editingPage && (
        <form onSubmit={handleSaveEdit} className="pg-panel space-y-6 p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-[18px] font-medium">
                Theme &amp; settings — &ldquo;{editingPage.title}&rdquo;
              </h2>
              <p
                className="mt-1 text-[14px]"
                style={{ color: "var(--p-muted)" }}
              >
                Choose a page layout, color palette, uptime bar style, history
                range, custom domain, and access controls.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setEditingPage(null)}
              aria-label="Close customization panel"
              className="pg-icon-btn"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* 1. Layout Theme Visual Picker */}
          <div className="space-y-2">
            <div className="pg-label">Page layout theme</div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {LAYOUT_THEMES.map((lt) => {
                const active = editLayoutTheme === lt.id;
                return (
                  <button
                    key={lt.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setEditLayoutTheme(lt.id)}
                    className="rounded-[6px] border p-3.5 text-left transition"
                    style={{
                      borderColor: active
                        ? "var(--p-accent)"
                        : "var(--p-line)",
                      backgroundColor: active
                        ? "var(--p-active)"
                        : "var(--p-bg)",
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="text-[14px] font-medium"
                        style={{
                          color: active ? "var(--p-accent)" : "var(--p-ink)",
                        }}
                      >
                        {lt.label}
                      </span>
                      {active && (
                        <span className="pg-chip font-mono text-[11px]">
                          Active
                        </span>
                      )}
                    </div>
                    <p
                      className="mt-1 text-[12px] leading-[1.45]"
                      style={{ color: "var(--p-muted)" }}
                    >
                      {lt.summary}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Color Palette Swatch Picker */}
          <div className="space-y-2">
            <div className="pg-label">Color palette</div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {COLOR_THEMES.map((ct) => {
                const active = editTheme === ct.id;
                return (
                  <button
                    key={ct.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setEditTheme(ct.id)}
                    className="rounded-[6px] border p-3 text-left transition"
                    style={{
                      borderColor: active
                        ? "var(--p-accent)"
                        : "var(--p-line)",
                      backgroundColor: active
                        ? "var(--p-active)"
                        : "var(--p-bg)",
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="text-[14px] font-medium"
                        style={{
                          color: active ? "var(--p-accent)" : "var(--p-ink)",
                        }}
                      >
                        {ct.label}
                      </span>
                      <span className="flex items-center gap-1">
                        <span
                          className="h-3.5 w-3.5 rounded-[3px] border"
                          style={{
                            backgroundColor: ct.bg,
                            borderColor: "var(--p-line-strong)",
                          }}
                        />
                        <span
                          className="h-3.5 w-3.5 rounded-[3px] border"
                          style={{
                            backgroundColor: ct.surface,
                            borderColor: "var(--p-line-strong)",
                          }}
                        />
                        <span
                          className="h-3.5 w-3.5 rounded-[3px]"
                          style={{ backgroundColor: ct.accent }}
                        />
                      </span>
                    </div>
                    <p
                      className="mt-1 text-[12px] leading-[1.4]"
                      style={{ color: "var(--p-muted)" }}
                    >
                      {ct.description}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3. Uptime Bar Style Visual Picker */}
          <div className="space-y-2">
            <div className="pg-label">Uptime bar style</div>
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
              {BAR_STYLES.map((bs) => {
                const active = editBarStyle === bs.id;
                return (
                  <button
                    key={bs.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setEditBarStyle(bs.id)}
                    className="space-y-2 rounded-[6px] border p-3.5 text-left transition"
                    style={{
                      borderColor: active
                        ? "var(--p-accent)"
                        : "var(--p-line)",
                      backgroundColor: active
                        ? "var(--p-active)"
                        : "var(--p-bg)",
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className="text-[14px] font-medium"
                        style={{
                          color: active ? "var(--p-accent)" : "var(--p-ink)",
                        }}
                      >
                        {bs.label}
                      </span>
                    </div>
                    <BarStylePreview style={bs.id} />
                    <p
                      className="text-[12px]"
                      style={{ color: "var(--p-muted)" }}
                    >
                      {bs.summary}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 4. Details, History Range, Precision, Domain & Branding */}
          <div
            className="grid grid-cols-1 gap-4 border-t pt-5 md:grid-cols-3"
            style={{ borderColor: "var(--p-line)" }}
          >
            <div>
              <label htmlFor="ed-title" className="pg-label">
                Title
              </label>
              <input
                id="ed-title"
                type="text"
                required
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                className="pg-input"
              />
            </div>
            <div>
              <label htmlFor="ed-domain" className="pg-label">
                Custom domain
              </label>
              <input
                id="ed-domain"
                type="text"
                value={editDomain}
                onChange={(e) => setEditDomain(e.target.value.toLowerCase())}
                placeholder="status.yourdomain.com"
                className="pg-input font-mono"
              />
            </div>
            <div>
              <label htmlFor="ed-bar-days" className="pg-label">
                Uptime bar range
              </label>
              <select
                id="ed-bar-days"
                value={editBarDays}
                onChange={(e) => setEditBarDays(Number(e.target.value))}
                className="pg-input"
              >
                <option value={30}>30 days</option>
                <option value={60}>60 days</option>
                <option value={90}>90 days</option>
              </select>
            </div>

            <div>
              <label htmlFor="ed-precision" className="pg-label">
                Uptime decimal precision
              </label>
              <select
                id="ed-precision"
                value={editPrecision}
                onChange={(e) => setEditPrecision(Number(e.target.value))}
                className="pg-input"
              >
                <option value={0}>0 (100%)</option>
                <option value={1}>1 (100.0%)</option>
                <option value={2}>2 (100.00%)</option>
                <option value={3}>3 (100.000%)</option>
                <option value={4}>4 (100.0000%)</option>
                <option value={5}>5 (100.00000%)</option>
                <option value={6}>6 (100.000000%)</option>
              </select>
            </div>
            <div>
              <label htmlFor="ed-accent" className="pg-label">
                Accent color override hex (optional)
              </label>
              <input
                id="ed-accent"
                type="text"
                value={editAccent}
                onChange={(e) => setEditAccent(e.target.value)}
                placeholder="#c6f19d"
                className="pg-input font-mono"
              />
            </div>
            <div>
              <label htmlFor="ed-logo" className="pg-label">
                Logo image URL (optional)
              </label>
              <input
                id="ed-logo"
                type="url"
                value={editLogo}
                onChange={(e) => setEditLogo(e.target.value)}
                placeholder="https://example.com/logo.svg"
                className="pg-input"
              />
            </div>
            <div>
              <label htmlFor="ed-favicon" className="pg-label">
                Custom favicon URL (optional)
              </label>
              <input
                id="ed-favicon"
                type="url"
                value={editFavicon}
                onChange={(e) => setEditFavicon(e.target.value)}
                placeholder="https://example.com/favicon.png"
                className="pg-input"
              />
            </div>
            <div>
              <label htmlFor="ed-footer" className="pg-label">
                Footer text (optional)
              </label>
              <input
                id="ed-footer"
                type="text"
                value={editFooter}
                onChange={(e) => setEditFooter(e.target.value)}
                placeholder="© 2026 Caloptreyx Infrastructure"
                className="pg-input"
              />
            </div>
            <div>
              <label htmlFor="ed-password" className="pg-label">
                {editingPage.password_protected
                  ? "Replace access password"
                  : "Set access password (Argon2id)"}
              </label>
              <input
                id="ed-password"
                type="password"
                value={editPassword}
                onChange={(e) => {
                  setEditPassword(e.target.value);
                  if (e.target.value) setEditClearPassword(false);
                }}
                placeholder={
                  editingPage.password_protected
                    ? "Leave blank to keep current"
                    : "Min 4 characters"
                }
                className="pg-input"
              />
            </div>
            <div className="md:col-span-3">
              <label htmlFor="ed-desc" className="pg-label">
                Description
              </label>
              <input
                id="ed-desc"
                type="text"
                value={editDesc}
                onChange={(e) => setEditDesc(e.target.value)}
                className="pg-input"
              />
            </div>
            <div className="md:col-span-3">
              <label htmlFor="ed-css" className="pg-label">
                Custom CSS (optional)
              </label>
              <textarea
                id="ed-css"
                rows={3}
                value={editCss}
                onChange={(e) => setEditCss(e.target.value)}
                placeholder="header { border-bottom-width: 2px; }"
                className="pg-input min-h-[90px] py-2.5 font-mono text-[13px]"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-6">
            <label className="flex items-center gap-2.5 text-[14px]">
              <input
                type="checkbox"
                checked={editSecCollapsible}
                onChange={(e) => setEditSecCollapsible(e.target.checked)}
                className="h-4 w-4 accent-[#c6f19d]"
              />
              <span style={{ color: "var(--p-muted)" }}>
                New categories are collapsible by default
              </span>
            </label>
            <label className="flex items-center gap-2.5 text-[14px]">
              <input
                type="checkbox"
                checked={editSecCollapsed}
                onChange={(e) => setEditSecCollapsed(e.target.checked)}
                className="h-4 w-4 accent-[#c6f19d]"
              />
              <span style={{ color: "var(--p-muted)" }}>
                Start new categories collapsed
              </span>
            </label>
            <label className="flex items-center gap-2.5 text-[14px]">
              <input
                type="checkbox"
                checked={editHidePowered}
                onChange={(e) => setEditHidePowered(e.target.checked)}
                className="h-4 w-4 accent-[#c6f19d]"
              />
              <span style={{ color: "var(--p-muted)" }}>
                Hide &ldquo;Monitored with PulseGrid&rdquo; credit
              </span>
            </label>
            {editingPage.password_protected && (
              <label className="flex items-center gap-2.5 text-[14px]">
                <input
                  type="checkbox"
                  checked={editClearPassword}
                  onChange={(e) => {
                    setEditClearPassword(e.target.checked);
                    if (e.target.checked) setEditPassword("");
                  }}
                  className="h-4 w-4 accent-[#c6f19d]"
                />
                <span style={{ color: "var(--st-warn)" }}>
                  Remove password protection
                </span>
              </label>
            )}
          </div>

          {editErr && (
            <p
              role="alert"
              className="text-[14px]"
              style={{ color: "var(--st-down)" }}
            >
              {editErr}
            </p>
          )}
          {editSaved && (
            <p
              role="status"
              className="text-[14px]"
              style={{ color: "var(--st-up)" }}
            >
              Theme and customization saved.
            </p>
          )}

          <button type="submit" className="pg-btn pg-btn--primary">
            <span>Save theme &amp; settings</span>
            <ArrowGlyph />
          </button>
        </form>
      )}

      {/* Subscribers Viewer */}
      {subsPage && (
        <section className="pg-panel space-y-4 p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-[17px] font-medium">
                Subscribers — {subsPage.title} ({subs.length})
              </h2>
              <p className="mt-1 text-[14px]" style={{ color: "var(--p-muted)" }}>
                Email and HMAC-signed webhook subscribers receive incident
                open, update, resolution, and maintenance notifications.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSubsPage(null)}
              aria-label="Close subscribers panel"
              className="pg-icon-btn"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {subs.length === 0 ? (
            <p className="text-[14px]" style={{ color: "var(--p-muted)" }}>
              No subscribers yet.
            </p>
          ) : (
            <div
              className="divide-y rounded-[6px] border"
              style={{ borderColor: "var(--p-line)" }}
            >
              {subs.map((s) => {
                const target =
                  s.subscriber_type === "webhook"
                    ? s.webhook_url || "Webhook"
                    : s.email || "Email";
                return (
                  <div
                    key={s.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                    style={{ borderColor: "var(--p-line)" }}
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="pg-chip uppercase">
                          {s.subscriber_type}
                        </span>
                        <span className="truncate font-mono text-[14px]">
                          {target}
                        </span>
                      </div>
                      <div
                        className="mt-0.5 text-[12px]"
                        style={{ color: "var(--p-muted)" }}
                      >
                        Subscribed {new Date(s.created_at).toLocaleString()}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteSubscriber(s.id)}
                      aria-label={`Remove subscriber ${target}`}
                      className="pg-icon-btn"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Scheduled Maintenance Windows (Auto-Suppression) */}
      <section className="pg-panel space-y-5 p-6">
        <div className="flex items-center gap-2.5">
          <CalendarClock
            className="h-5 w-5"
            style={{ color: "var(--st-info)" }}
          />
          <div>
            <h2 className="text-[17px] font-medium">
              Scheduled maintenance windows
            </h2>
            <p className="text-[14px]" style={{ color: "var(--p-muted)" }}>
              Automatically suppresses false-positive incidents and alerts for
              selected monitors (or the entire organization) during planned
              work.
            </p>
          </div>
        </div>

        <form onSubmit={handleCreateMaintenance} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
            <div className="lg:col-span-2">
              <label htmlFor="mw-title" className="pg-label">
                Maintenance title
              </label>
              <input
                id="mw-title"
                type="text"
                required
                value={mwTitle}
                onChange={(e) => setMwTitle(e.target.value)}
                placeholder="Database primary kernel upgrade"
                className="pg-input"
              />
            </div>
            <div>
              <label htmlFor="mw-start" className="pg-label">
                Starts at
              </label>
              <input
                id="mw-start"
                type="datetime-local"
                required
                value={mwStart}
                onChange={(e) => setMwStart(e.target.value)}
                className="pg-input font-mono text-[13px]"
              />
            </div>
            <div>
              <label htmlFor="mw-end" className="pg-label">
                Ends at
              </label>
              <input
                id="mw-end"
                type="datetime-local"
                required
                value={mwEnd}
                onChange={(e) => setMwEnd(e.target.value)}
                className="pg-input font-mono text-[13px]"
              />
            </div>
            <div className="lg:col-span-2">
              <label htmlFor="mw-desc" className="pg-label">
                Notes for status page &amp; subscribers (optional)
              </label>
              <input
                id="mw-desc"
                type="text"
                value={mwDesc}
                onChange={(e) => setMwDesc(e.target.value)}
                placeholder="Expected 2-minute failover with zero data loss."
                className="pg-input"
              />
            </div>
            <div className="lg:col-span-2">
              <label htmlFor="mw-page" className="pg-label">
                Display on status page
              </label>
              <select
                id="mw-page"
                value={mwPageId}
                onChange={(e) => setMwPageId(e.target.value)}
                className="pg-input"
              >
                <option value="">All org status pages</option>
                {pages.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title} (/status/{p.slug})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {monitors.length > 0 && (
            <div>
              <div className="pg-label">
                Affected monitors (leave unselected to suppress all org
                monitors)
              </div>
              <div className="flex flex-wrap gap-2">
                {monitors.map((m) => {
                  const active = mwMonitors.includes(m.id);
                  return (
                    <button
                      key={m.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleMwMonitor(m.id)}
                      className="min-h-[36px] rounded-[4px] border px-3 text-[13px] font-medium transition"
                      style={{
                        borderColor: active
                          ? "var(--st-info-line)"
                          : "var(--p-line-strong)",
                        backgroundColor: active
                          ? "var(--st-info-bg)"
                          : "var(--p-bg)",
                        color: active ? "var(--st-info)" : "var(--p-muted)",
                      }}
                    >
                      {m.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <label className="flex items-center gap-2.5 text-[14px]">
            <input
              type="checkbox"
              checked={mwNotify}
              onChange={(e) => setMwNotify(e.target.checked)}
              className="h-4 w-4 accent-[#c6f19d]"
            />
            <span style={{ color: "var(--p-muted)" }}>
              Email status page subscribers about this maintenance window
            </span>
          </label>

          {mwErr && (
            <p
              role="alert"
              className="text-[14px]"
              style={{ color: "var(--st-down)" }}
            >
              {mwErr}
            </p>
          )}

          <button type="submit" className="pg-btn pg-btn--primary">
            <span>Schedule maintenance</span>
            <ArrowGlyph />
          </button>
        </form>

        {maintenances.length > 0 && (
          <div
            className="divide-y rounded-[6px] border"
            style={{ borderColor: "var(--p-line)" }}
          >
            {maintenances.map((mw) => {
              const startMs = new Date(mw.starts_at).getTime();
              const endMs = new Date(mw.ends_at).getTime();
              const state =
                nowMs >= startMs && nowMs <= endMs
                  ? "active"
                  : nowMs < startMs
                    ? "upcoming"
                    : "completed";
              return (
                <div
                  key={mw.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                  style={{ borderColor: "var(--p-line)" }}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[15px] font-medium">
                        {mw.title}
                      </span>
                      <span
                        className="rounded-[4px] border px-2 py-0.5 font-mono text-[12px] capitalize"
                        style={
                          state === "active"
                            ? {
                                color: "var(--st-info)",
                                borderColor: "var(--st-info-line)",
                                backgroundColor: "var(--st-info-bg)",
                              }
                            : state === "upcoming"
                              ? {
                                  color: "var(--st-warn)",
                                  borderColor: "var(--st-warn-line)",
                                  backgroundColor: "var(--st-warn-bg)",
                                }
                              : {
                                  color: "var(--p-muted)",
                                  borderColor: "var(--p-line)",
                                }
                        }
                      >
                        {state}
                      </span>
                      <span className="pg-chip">
                        {mw.monitor_ids.length === 0
                          ? "All monitors"
                          : `${mw.monitor_ids.length} monitor${mw.monitor_ids.length === 1 ? "" : "s"}`}
                      </span>
                    </div>
                    {mw.description && (
                      <p
                        className="mt-1 text-[13px]"
                        style={{ color: "var(--p-muted)" }}
                      >
                        {mw.description}
                      </p>
                    )}
                    <div
                      className="mt-1 font-mono text-[12px]"
                      style={{ color: "var(--p-muted)" }}
                    >
                      {new Date(mw.starts_at).toLocaleString()} —{" "}
                      {new Date(mw.ends_at).toLocaleString()}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteMaintenance(mw.id)}
                    aria-label={`Delete maintenance ${mw.title}`}
                    className="pg-icon-btn"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
