import {
  ArrowDown,
  ArrowUp,
  Braces,
  ChartNoAxesColumn,
  Code2,
  ExternalLink,
  Eye,
  Globe,
  Image as ImageIcon,
  Layers,
  Lock,
  Mail,
  MoreHorizontal,
  Palette,
  Pencil,
  Plus,
  RotateCw,
  Rss,
  Trash2,
  X,
} from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowGlyph } from "../components/BrandMark";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { Menu } from "../components/Menu";
import { PageHeader } from "../components/PageHeader";
import { StatusGlyph, uiState } from "../components/StatusBadge";
import {
  type MaintenanceItem,
  type MonitorItem,
  type StatusPageItem,
  type StatusPageStructureResponse,
  type SubscriberItem,
  api,
} from "../lib/api";
import { formatCount, formatDateTime } from "../lib/format";
import { useMonitorData } from "../lib/monitor-data";
import { getMonitorTypeMeta } from "../lib/monitor-types";
import "../styles/status-editor.css";
import {
  CheckboxRow,
  type ConfirmRequest,
  InlineError,
  Notice,
  SettingsSection,
  SnippetField,
  errText,
  htmlAttr,
} from "./status-pages/fields";
import { MaintenanceView } from "./status-pages/MaintenanceView";
import {
  type BarStyleId,
  BarStylePicker,
  type LayoutId,
  LayoutPicker,
  PageThumb,
  PalettePicker,
  barMeta,
  layoutMeta,
  paletteMeta,
} from "./status-pages/previews";

type Tab = "pages" | "maintenance";
type EditTab = "structure" | "theme";

/** URL slug from a page title: lowercase ASCII words joined by single hyphens. */
function slugify(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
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

/** The theme and settings fields, named as the PATCH body names them. */
interface ThemeDraft {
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

function themeDraftFrom(p: StatusPageItem): ThemeDraft {
  return {
    title: p.title,
    description: p.description ?? "",
    custom_domain: p.custom_domain ?? "",
    theme: p.theme || "forest",
    layout_theme: (p.layout_theme as LayoutId) || "classic",
    bar_style: (p.bar_style as BarStyleId) || "bars",
    bar_days: p.bar_days ?? 90,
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

const PRECISION_OPTIONS = [0, 1, 2, 3, 4, 5, 6];
const BAR_DAY_OPTIONS = [30, 60, 90];

const muted = { color: "var(--p-muted)" } as const;
const lineBorder = { borderColor: "var(--p-line)" } as const;

function RangeAndPrecisionFields({
  idPrefix,
  barDays,
  onBarDays,
  precision,
  onPrecision,
}: {
  idPrefix: string;
  barDays: number;
  onBarDays: (v: number) => void;
  precision: number;
  onPrecision: (v: number) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <div>
        <label htmlFor={`${idPrefix}-bar-days`} className="pg-label">
          History range
        </label>
        <select
          id={`${idPrefix}-bar-days`}
          value={barDays}
          onChange={(e) => onBarDays(Number(e.target.value))}
          className="pg-select"
        >
          {BAR_DAY_OPTIONS.map((d) => (
            <option key={d} value={d}>
              {d} days
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor={`${idPrefix}-precision`} className="pg-label">
          Uptime decimals
        </label>
        <select
          id={`${idPrefix}-precision`}
          value={precision}
          onChange={(e) => onPrecision(Number(e.target.value))}
          className="pg-select"
        >
          {PRECISION_OPTIONS.map((n) => (
            <option key={n} value={n}>
              {n} ({(100).toFixed(n)}%)
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

/** Glyph and kind for a monitor in pickers: shape per state, readable kind code. */
function MonitorLabel({ m, name }: { m: MonitorItem | undefined; name: string }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <StatusGlyph state={uiState(m?.status, m?.paused)} size={9} />
      <span className="min-w-0 truncate text-[13.5px] font-medium" title={name}>
        {name}
      </span>
      {m && <span className="pg-chip hidden sm:inline-flex">{getMonitorTypeMeta(m.monitor_type).shortCode}</span>}
    </span>
  );
}

function UnsavedText() {
  return (
    <span className="pg-state" data-state="degraded">
      <StatusGlyph state="degraded" />
      Unsaved changes
    </span>
  );
}

function ListSkeleton() {
  return (
    <div className="pg-panel" aria-busy="true" aria-label="Loading status pages">
      <div className="pg-panel__head">
        <div className="pg-skeleton h-3.5 w-20" />
        <div className="pg-skeleton h-3 w-32" />
      </div>
      {[0, 1, 2].map((i) => (
        <div key={i} className="sp-row" style={i > 0 ? { borderTop: "1px solid var(--p-line)" } : undefined}>
          <div className="sp-row__thumb">
            <div className="pg-skeleton aspect-[16/10] w-full" />
          </div>
          <div className="sp-row__main space-y-2.5">
            <div className="flex gap-2">
              <div className="pg-skeleton h-4 w-44" />
              <div className="pg-skeleton h-4 w-20" />
            </div>
            <div className="pg-skeleton h-3 w-40" />
            <div className="pg-skeleton h-3 w-72 max-w-full" />
            <div className="pg-skeleton h-3 w-56 max-w-full" />
          </div>
          <div className="sp-row__actions">
            <div className="pg-skeleton h-8 w-24" />
            <div className="pg-skeleton h-8 w-16" />
            <div className="pg-skeleton h-8 w-9" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Status pages and maintenance windows: `/status-pages` and `/maintenance` (the old
 * `/status-pages#maintenance` link redirects to maintenance). */
export function StatusPagesPage({ view }: { view?: Tab }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { monitors: monitorList, groups: monitorGroups } = useMonitorData();
  const monitors = monitorList ?? [];
  const tab: Tab = view ?? (location.hash === "#maintenance" ? "maintenance" : "pages");
  const tabRefs = useRef<Record<Tab, HTMLButtonElement | null>>({ pages: null, maintenance: null });
  const editTabRefs = useRef<Record<EditTab, HTMLButtonElement | null>>({ structure: null, theme: null });

  useEffect(() => {
    if (!view && location.hash === "#maintenance") navigate("/maintenance", { replace: true });
  }, [view, location.hash, navigate]);

  const [pages, setPages] = useState<StatusPageItem[]>([]);
  const [pagesLoaded, setPagesLoaded] = useState(false);
  const [pagesErr, setPagesErr] = useState<string | null>(null);
  const [subCounts, setSubCounts] = useState<Record<string, number>>({});
  const [maintenances, setMaintenances] = useState<MaintenanceItem[]>([]);
  const [mwLoaded, setMwLoaded] = useState(false);
  const [mwLoadErr, setMwLoadErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create status page state
  const [createOpen, setCreateOpen] = useState(false);
  const createTitleRef = useRef<HTMLInputElement>(null);
  const newPageBtnRef = useRef<HTMLButtonElement>(null);
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [customDomain, setCustomDomain] = useState("");
  const [theme, setTheme] = useState("forest");
  const [layoutTheme, setLayoutTheme] = useState<LayoutId>("classic");
  const [barStyle, setBarStyle] = useState<BarStyleId>("bars");
  const [barDays, setBarDays] = useState(90);
  const [createPassword, setCreatePassword] = useState("");
  const [createPrecision, setCreatePrecision] = useState(2);
  // Map of monitor_id -> category name on create
  const [createMonitors, setCreateMonitors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Editor: structure and theme drafts for one page, switched by tabs
  const [editTab, setEditTab] = useState<EditTab>("structure");
  const [structurePage, setStructurePage] = useState<StatusPageItem | null>(null);
  const [sections, setSections] = useState<DraftSection[]>([]);
  const [structureBaseline, setStructureBaseline] = useState("");
  const [structureLoading, setStructureLoading] = useState(false);
  const [structureSaving, setStructureSaving] = useState(false);
  const [structureErr, setStructureErr] = useState<string | null>(null);
  const [structureSaved, setStructureSaved] = useState(false);

  // Custom domain ownership check (DNS TXT record)
  const [verifyingDomainId, setVerifyingDomainId] = useState<string | null>(null);
  const [verifyDomainErr, setVerifyDomainErr] = useState<{ id: string; message: string } | null>(null);

  const [editingPage, setEditingPage] = useState<StatusPageItem | null>(null);
  const [draft, setDraft] = useState<ThemeDraft | null>(null);
  const [editPassword, setEditPassword] = useState("");
  const [editClearPassword, setEditClearPassword] = useState(false);
  const [editErr, setEditErr] = useState<string | null>(null);
  const [editSaved, setEditSaved] = useState(false);
  const [editSaving, setEditSaving] = useState(false);

  // Subscribers and embed panels
  const [subsPage, setSubsPage] = useState<StatusPageItem | null>(null);
  const [embedPage, setEmbedPage] = useState<StatusPageItem | null>(null);
  const [subs, setSubs] = useState<SubscriberItem[]>([]);
  const [subsLoading, setSubsLoading] = useState(false);
  const [subsErr, setSubsErr] = useState<string | null>(null);

  // Confirmation dialog for destructive actions
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmErr, setConfirmErr] = useState<string | null>(null);

  const loadMaintenance = () => {
    api<MaintenanceItem[]>("/api/v1/maintenance")
      .then((list) => {
        setMaintenances(list);
        setMwLoadErr(null);
      })
      .catch((err) => setMwLoadErr(errText(err, "Could not load maintenance windows")))
      .finally(() => setMwLoaded(true));
  };

  const load = () => {
    api<StatusPageItem[]>("/api/v1/status-pages")
      .then((list) => {
        setPages(list);
        setPagesErr(null);
        // Subscriber counts per page; a page whose list fails just shows no count.
        Promise.allSettled(
          list.map((p) => api<SubscriberItem[]>(`/api/v1/status-pages/${p.id}/subscribers`)),
        ).then((results) => {
          const counts: Record<string, number> = {};
          results.forEach((r, i) => {
            if (r.status === "fulfilled") counts[list[i].id] = r.value.length;
          });
          setSubCounts(counts);
        });
      })
      .catch((err) => setPagesErr(errText(err, "Could not load status pages")))
      .finally(() => setPagesLoaded(true));
    loadMaintenance();
  };
  useEffect(load, []);

  useEffect(() => {
    if (createOpen) createTitleRef.current?.focus();
  }, [createOpen]);

  const selectTab = (t: Tab, focus = false) => {
    navigate(t === "maintenance" ? "/maintenance" : "/status-pages", { replace: true });
    if (focus) tabRefs.current[t]?.focus();
  };

  const onTabKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      selectTab(tab === "pages" ? "maintenance" : "pages", true);
    } else if (e.key === "Home") {
      e.preventDefault();
      selectTab("pages", true);
    } else if (e.key === "End") {
      e.preventDefault();
      selectTab("maintenance", true);
    }
  };

  const selectEditTab = (t: EditTab, focus = false) => {
    setEditTab(t);
    if (focus) editTabRefs.current[t]?.focus();
  };

  const onEditTabKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      selectEditTab(editTab === "structure" ? "theme" : "structure", true);
    } else if (e.key === "Home") {
      e.preventDefault();
      selectEditTab("structure", true);
    } else if (e.key === "End") {
      e.preventDefault();
      selectEditTab("theme", true);
    }
  };

  const groupNameById = Object.fromEntries(monitorGroups.map((g) => [g.id, g.name]));
  const monitorById = Object.fromEntries(monitors.map((m) => [m.id, m]));

  const toggleCreateMonitor = (m: MonitorItem) => {
    setCreateMonitors((prev) => {
      if (m.id in prev) {
        const next = { ...prev };
        delete next[m.id];
        return next;
      }
      const defaultCat = (m.group_id && groupNameById[m.group_id]) || "Core Services";
      return { ...prev, [m.id]: defaultCat };
    });
  };

  const closeCreate = () => {
    setCreateOpen(false);
    setError(null);
    newPageBtnRef.current?.focus();
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setCreating(true);
    try {
      const entries = Object.entries(createMonitors);
      await api("/api/v1/status-pages", {
        method: "POST",
        body: JSON.stringify({
          slug: slug.replace(/^-+|-+$/g, ""),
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
      setNotice(`Created ${title} at /status/${slug}.`);
      setSlug("");
      setSlugEdited(false);
      setTitle("");
      setDescription("");
      setCustomDomain("");
      setCreatePassword("");
      setCreatePrecision(2);
      setCreateMonitors({});
      setCreateOpen(false);
      load();
    } catch (err) {
      setError(errText(err, "Failed to create status page"));
    } finally {
      setCreating(false);
    }
  };

  // --- Editor (structure and theme) ---
  const closePanels = () => {
    setStructurePage(null);
    setEditingPage(null);
    setSubsPage(null);
    setEmbedPage(null);
  };

  const loadStructure = async (p: StatusPageItem) => {
    setStructurePage(p);
    setStructureErr(null);
    setStructureSaved(false);
    setStructureLoading(true);
    try {
      const res = await api<StatusPageStructureResponse>(`/api/v1/status-pages/${p.id}/structure`);
      const loaded: DraftSection[] =
        res.sections.length === 0
          ? [
              {
                key: `sec-${Date.now()}`,
                name: "Core Services",
                collapsible: p.sections_collapsible_default ?? true,
                collapsed_by_default: p.sections_collapsed_default ?? false,
                monitors: [],
              },
            ]
          : res.sections.map((s, idx) => ({
              key: s.id || `sec-${idx}-${Date.now()}`,
              name: s.name,
              collapsible: s.collapsible,
              collapsed_by_default: s.collapsed_by_default,
              monitors: s.monitors.map((m) => ({
                monitor_id: m.monitor_id,
                display_name: m.display_name ?? "",
              })),
            }));
      setSections(loaded);
      setStructureBaseline(JSON.stringify(loaded));
    } catch (err) {
      setStructureErr(errText(err, "Failed to load structure"));
      setSections([]);
      setStructureBaseline("[]");
    } finally {
      setStructureLoading(false);
    }
  };

  const structureDirty = JSON.stringify(sections) !== structureBaseline;
  const themeDirty =
    !!editingPage &&
    !!draft &&
    (JSON.stringify(draft) !== JSON.stringify(themeDraftFrom(editingPage)) ||
      editPassword !== "" ||
      editClearPassword);
  const editorDirty = (structurePage ? structureDirty : false) || themeDirty;

  /** Opens the editor for a page on a tab; a second click on Edit closes it (asking first when there are unsaved changes). */
  const openEdit = (p: StatusPageItem, to: EditTab) => {
    if (editingPage?.id === p.id) {
      setEditTab(to);
      return;
    }
    setSubsPage(null);
    setEmbedPage(null);
    setEditingPage(p);
    setDraft(themeDraftFrom(p));
    setEditPassword("");
    setEditClearPassword(false);
    setEditErr(null);
    setEditSaved(false);
    setEditTab(to);
    loadStructure(p);
  };

  const closeEdit = () => {
    if (!editorDirty) {
      setEditingPage(null);
      setStructurePage(null);
      return;
    }
    askConfirm({
      title: "Discard unsaved changes?",
      body: "The changes you made in this editor are not saved yet.",
      actionLabel: "Discard changes",
      run: async () => {
        setEditingPage(null);
        setStructurePage(null);
      },
    });
  };

  const placedMonitorIds = new Set(sections.flatMap((s) => s.monitors.map((m) => m.monitor_id)));
  const unplacedMonitors = monitors.filter((m) => !placedMonitorIds.has(m.id));

  const addSection = () => {
    setStructureSaved(false);
    setSections((prev) => [
      ...prev,
      {
        key: `sec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: `Category ${prev.length + 1}`,
        collapsible: structurePage?.sections_collapsible_default ?? true,
        collapsed_by_default: structurePage?.sections_collapsed_default ?? false,
        monitors: [],
      },
    ]);
  };

  const updateSection = (idx: number, patch: Partial<DraftSection>) => {
    setStructureSaved(false);
    setSections((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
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
        i === secIdx ? { ...s, monitors: [...s.monitors, { monitor_id: monitorId, display_name: "" }] } : s,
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
                ...unplacedMonitors.map((m) => ({ monitor_id: m.id, display_name: "" })),
              ],
            }
          : s,
      ),
    );
  };

  const updateMonitorDisplayName = (secIdx: number, monIdx: number, display_name: string) => {
    setStructureSaved(false);
    setSections((prev) =>
      prev.map((s, i) =>
        i === secIdx
          ? { ...s, monitors: s.monitors.map((m, j) => (j === monIdx ? { ...m, display_name } : m)) }
          : s,
      ),
    );
  };

  const moveMonitorInSection = (secIdx: number, monIdx: number, dir: -1 | 1) => {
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

  const moveMonitorToSection = (fromSecIdx: number, monIdx: number, toSecIdx: number) => {
    if (fromSecIdx === toSecIdx) return;
    setStructureSaved(false);
    setSections((prev) => {
      const moved = prev[fromSecIdx]?.monitors[monIdx];
      if (!moved) return prev;
      return prev.map((s, i) => {
        if (i === fromSecIdx) return { ...s, monitors: s.monitors.filter((_, j) => j !== monIdx) };
        if (i === toSecIdx) return { ...s, monitors: [...s.monitors, moved] };
        return s;
      });
    });
  };

  const removeMonitorFromSection = (secIdx: number, monIdx: number) => {
    setStructureSaved(false);
    setSections((prev) =>
      prev.map((s, i) => (i === secIdx ? { ...s, monitors: s.monitors.filter((_, j) => j !== monIdx) } : s)),
    );
  };

  const handleSaveStructure = async (e: FormEvent) => {
    e.preventDefault();
    if (!structurePage) return;
    setStructureErr(null);
    setStructureSaved(false);
    setStructureSaving(true);
    try {
      await api<StatusPageStructureResponse>(`/api/v1/status-pages/${structurePage.id}/structure`, {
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
      });
      setStructureBaseline(JSON.stringify(sections));
      setStructureSaved(true);
      load();
    } catch (err) {
      setStructureErr(errText(err, "Failed to save structure"));
    } finally {
      setStructureSaving(false);
    }
  };

  const setField = (patch: Partial<ThemeDraft>) => {
    setEditSaved(false);
    setDraft((d) => (d ? { ...d, ...patch } : d));
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingPage || !draft) return;
    setEditErr(null);
    setEditSaved(false);
    setEditSaving(true);
    try {
      const updated = await api<StatusPageItem>(`/api/v1/status-pages/${editingPage.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          ...draft,
          password: editPassword.trim() || null,
          clear_password: editClearPassword,
        }),
      });
      setEditingPage(updated);
      setDraft(themeDraftFrom(updated));
      setEditPassword("");
      setEditClearPassword(false);
      setEditSaved(true);
      load();
    } catch (err) {
      setEditErr(errText(err, "Failed to update page"));
    } finally {
      setEditSaving(false);
    }
  };

  const openSubscribers = async (p: StatusPageItem) => {
    setStructurePage(null);
    setEditingPage(null);
    setEmbedPage(null);
    setSubsPage(p);
    setSubs([]);
    setSubsErr(null);
    setSubsLoading(true);
    try {
      const list = await api<SubscriberItem[]>(`/api/v1/status-pages/${p.id}/subscribers`);
      setSubs(list);
      setSubCounts((prev) => ({ ...prev, [p.id]: list.length }));
    } catch (err) {
      setSubs([]);
      setSubsErr(errText(err, "Could not load subscribers"));
    } finally {
      setSubsLoading(false);
    }
  };

  const handleDeleteSubscriber = async (subId: string) => {
    if (!subsPage) return;
    const pageId = subsPage.id;
    await api(`/api/v1/status-pages/${pageId}/subscribers/${subId}`, { method: "DELETE" });
    setSubs((prev) => prev.filter((s) => s.id !== subId));
    setSubCounts((prev) => ({ ...prev, [pageId]: Math.max(0, (prev[pageId] ?? 1) - 1) }));
  };

  const handleVerifyDomain = async (p: StatusPageItem) => {
    setVerifyDomainErr(null);
    setVerifyingDomainId(p.id);
    try {
      const updated = await api<StatusPageItem>(`/api/v1/status-pages/${p.id}/verify-domain`, { method: "POST" });
      setPages((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
      setEditingPage((cur) => (cur?.id === updated.id ? updated : cur));
    } catch (err) {
      setVerifyDomainErr({ id: p.id, message: errText(err, "Could not verify the domain") });
    } finally {
      setVerifyingDomainId(null);
    }
  };

  const handleDelete = async (id: string) => {
    await api(`/api/v1/status-pages/${id}`, { method: "DELETE" });
    if (editingPage?.id === id) setEditingPage(null);
    if (structurePage?.id === id) setStructurePage(null);
    if (subsPage?.id === id) setSubsPage(null);
    load();
  };

  const askConfirm = (req: ConfirmRequest) => {
    setConfirmErr(null);
    setConfirmBusy(false);
    setConfirmReq(req);
  };

  const runConfirm = async () => {
    if (!confirmReq) return;
    setConfirmBusy(true);
    setConfirmErr(null);
    try {
      await confirmReq.run();
      setConfirmReq(null);
    } catch (err) {
      setConfirmErr(errText(err, "Something went wrong. Try again."));
    } finally {
      setConfirmBusy(false);
    }
  };

  const nowMs = Date.now();
  const activeWindowCount = maintenances.filter((mw) => new Date(mw.ends_at).getTime() >= nowMs).length;

  /* ---------------- render helpers ---------------- */

  const drawerHead = (heading: ReactNode, closeLabel: string, onClose: () => void, extra?: ReactNode) => (
    <div className="sp-drawer__head">
      <h3 className="pg-section-title min-w-0 text-[15px]">{heading}</h3>
      <div className="flex items-center gap-3">
        {extra}
        <button type="button" onClick={onClose} aria-label={closeLabel} className="pg-icon-btn -mr-1.5">
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );

  /** The TXT record to publish and a Verify button, for a custom domain not yet verified. */
  const renderDomainVerification = (p: StatusPageItem, idScope: string) => {
    const busy = verifyingDomainId === p.id;
    const verifyError = verifyDomainErr?.id === p.id ? verifyDomainErr.message : null;
    const idBase = `domain-${idScope}-${p.id}`;
    return (
      <div className="sp-callout space-y-3" data-tone="warn">
        <p>
          <span className="font-mono text-[12.5px]">{p.custom_domain}</span> does not show this page until you
          prove you own it. Add this TXT record at your DNS provider, then verify. Visitors can use{" "}
          <span className="font-mono text-[12.5px]">{`/status/${p.slug}`}</span> meanwhile.
        </p>
        {p.custom_domain_record_name && p.custom_domain_record_value && (
          <div className="grid gap-3 xl:grid-cols-2">
            <SnippetField id={`${idBase}-name`} label="TXT record name" value={p.custom_domain_record_name} />
            <SnippetField id={`${idBase}-value`} label="TXT record value" value={p.custom_domain_record_value} />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => handleVerifyDomain(p)}
            disabled={busy}
            aria-label={`Verify ${p.custom_domain}`}
            className="pg-btn pg-btn--secondary pg-btn--compact"
          >
            <RotateCw aria-hidden="true" className={`h-3.5 w-3.5${busy ? " animate-spin" : ""}`} />
            <span>{busy ? "Checking DNS..." : "Verify domain"}</span>
          </button>
          {verifyError && <InlineError>{verifyError}</InlineError>}
        </div>
      </div>
    );
  };

  const renderCreateForm = () => (
    <form id="sp-create" onSubmit={handleCreate} aria-labelledby="sp-create-title" className="pg-panel overflow-clip">
      <div className="sp-drawer__head">
        <div className="min-w-0">
          <h2 id="sp-create-title" className="pg-section-title text-[15px]">
            New status page
          </h2>
          <p className="mt-0.5 text-[13px]" style={muted}>
            Pick a URL, a look and the monitors to show. Everything can be changed later.
          </p>
        </div>
        <button type="button" onClick={closeCreate} aria-label="Close new status page form" className="pg-icon-btn -mr-1.5">
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="sp-drawer__body">
        <SettingsSection title="Name and address" description="The title visitors see and the path the page lives on.">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label htmlFor="sp-title" className="pg-label">
                Page title
              </label>
              <input
                ref={createTitleRef}
                id="sp-title"
                type="text"
                required
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  if (!slugEdited) setSlug(slugify(e.target.value));
                }}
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
                maxLength={64}
                value={slug}
                onChange={(e) => {
                  setSlugEdited(true);
                  setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]+/g, "-"));
                }}
                placeholder="production"
                aria-describedby="sp-slug-hint"
                className="pg-input font-mono"
              />
              <p id="sp-slug-hint" className="pg-hint break-all">
                Public URL: <span className="font-mono">/status/{slug || "your-slug"}</span>
              </p>
            </div>
          </div>
          <div>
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
        </SettingsSection>

        <SettingsSection title="Domain and access" description="Serve the page on your own hostname, or keep it behind a password.">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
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
                aria-describedby="sp-domain-hint"
                className="pg-input font-mono"
              />
              <p id="sp-domain-hint" className="pg-hint">
                Point a CNAME record for this hostname at your Uptime server. After creating the page, add the DNS
                TXT record it shows to verify you own the domain.
              </p>
            </div>
            <div>
              <label htmlFor="sp-password" className="pg-label">
                Access password (optional)
              </label>
              <input
                id="sp-password"
                type="password"
                value={createPassword}
                onChange={(e) => setCreatePassword(e.target.value)}
                aria-describedby="sp-password-hint"
                className="pg-input"
              />
              <p id="sp-password-hint" className="pg-hint">
                Leave empty for a public page.
              </p>
            </div>
          </div>
        </SettingsSection>

        <SettingsSection title="Look" description="Layout, colours and how uptime history is drawn. Previews use the palette you pick.">
          <LayoutPicker idPrefix="sp" layout={layoutTheme} palette={theme} onLayout={setLayoutTheme} />
          <PalettePicker idPrefix="sp" layout={layoutTheme} palette={theme} onPalette={setTheme} />
          <BarStylePicker idPrefix="sp" barStyle={barStyle} onBarStyle={setBarStyle} />
          <RangeAndPrecisionFields
            idPrefix="sp"
            barDays={barDays}
            onBarDays={setBarDays}
            precision={createPrecision}
            onPrecision={setCreatePrecision}
          />
        </SettingsSection>

        {monitors.length > 0 && (
          <SettingsSection
            title="Monitors and categories"
            description="Tick the monitors to show and name the category each one appears under."
          >
            <div>
              <div className="mb-2 text-[12.5px] tabular-nums" style={muted}>
                <span className="pg-num">{Object.keys(createMonitors).length}</span> of{" "}
                <span className="pg-num">{monitors.length}</span> selected
              </div>
              <ul
                className="grid overflow-hidden rounded-[6px] border xl:grid-cols-2 xl:[&>li:nth-child(2)]:border-t-0"
                style={lineBorder}
              >
                {monitors.map((m) => {
                  const active = m.id in createMonitors;
                  return (
                    <li
                      key={m.id}
                      className="flex min-h-[44px] flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t px-3 py-1 first:border-t-0 xl:odd:border-r"
                      style={{ ...lineBorder, backgroundColor: active ? "var(--p-active)" : undefined }}
                    >
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-1.5">
                        <input
                          type="checkbox"
                          checked={active}
                          onChange={() => toggleCreateMonitor(m)}
                          className="pg-check shrink-0"
                        />
                        <MonitorLabel m={m} name={m.name} />
                      </label>
                      {active && (
                        <input
                          type="text"
                          aria-label={`Category for ${m.name}`}
                          value={createMonitors[m.id]}
                          onChange={(e) => setCreateMonitors((prev) => ({ ...prev, [m.id]: e.target.value }))}
                          placeholder="Category"
                          className="pg-input w-full text-[13px] sm:w-[200px]"
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          </SettingsSection>
        )}

        <div className="sp-savebar">
          <div className="min-w-0 flex-1">{error && <InlineError>{error}</InlineError>}</div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={closeCreate} className="pg-btn pg-btn--secondary">
              Cancel
            </button>
            <button type="submit" disabled={creating} className="pg-btn pg-btn--primary">
              <span>{creating ? "Creating..." : "Create status page"}</span>
              <ArrowGlyph />
            </button>
          </div>
        </div>
      </div>
    </form>
  );

  const renderStructureEditor = (p: StatusPageItem) => (
    <form onSubmit={handleSaveStructure} aria-label={`Structure and categories for /status/${p.slug}`}>
      <p className="py-4 text-[13px]" style={muted}>
        Choose which monitors appear on <span className="font-mono text-[12.5px]">/status/{p.slug}</span>, group
        them into categories and set public names.
        {!structureLoading && (
          <>
            {" "}
            <span className="whitespace-nowrap">
              <span className="pg-num">{sections.length}</span> {sections.length === 1 ? "category" : "categories"},{" "}
              <span className="pg-num">{placedMonitorIds.size}</span> of <span className="pg-num">{monitors.length}</span>{" "}
              monitors placed.
            </span>
          </>
        )}
      </p>

      {structureLoading ? (
        <div className="space-y-3 pb-5" aria-busy="true">
          {[0, 1].map((i) => (
            <div key={i} className="sp-cat space-y-2.5 p-3">
              <div className="pg-skeleton h-9 w-full max-w-sm" />
              <div className="pg-skeleton h-8 w-full" />
              <div className="pg-skeleton h-8 w-full" />
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-3 pb-5">
          <ol className="space-y-3">
            {sections.map((sec, secIdx) => {
              const secLabel = sec.name || `Category ${secIdx + 1}`;
              return (
                <li key={sec.key} className="sp-cat">
                  <div className="flex flex-col gap-3 p-3 md:flex-row md:items-end">
                    <div className="min-w-0 flex-1">
                      <label htmlFor={`sec-name-${sec.key}`} className="pg-label">
                        Category {secIdx + 1} name
                      </label>
                      <input
                        id={`sec-name-${sec.key}`}
                        type="text"
                        required
                        value={sec.name}
                        onChange={(e) => updateSection(secIdx, { name: e.target.value })}
                        placeholder="Web and API"
                        className="pg-input"
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1 md:justify-start">
                      <div className="flex flex-wrap items-center gap-x-5 gap-y-0">
                        <CheckboxRow
                          checked={sec.collapsible}
                          onChange={(v) =>
                            updateSection(secIdx, {
                              collapsible: v,
                              collapsed_by_default: v ? sec.collapsed_by_default : false,
                            })
                          }
                        >
                          Collapsible
                        </CheckboxRow>
                        <CheckboxRow
                          checked={sec.collapsed_by_default}
                          disabled={!sec.collapsible}
                          onChange={(v) => updateSection(secIdx, { collapsed_by_default: v })}
                        >
                          Collapsed by default
                        </CheckboxRow>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={secIdx === 0}
                          onClick={() => moveSection(secIdx, -1)}
                          aria-label={`Move category ${secLabel} up`}
                          className="pg-icon-btn disabled:opacity-35"
                        >
                          <ArrowUp className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          disabled={secIdx === sections.length - 1}
                          onClick={() => moveSection(secIdx, 1)}
                          aria-label={`Move category ${secLabel} down`}
                          className="pg-icon-btn disabled:opacity-35"
                        >
                          <ArrowDown className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeSection(secIdx)}
                          aria-label={`Remove category ${secLabel}`}
                          className="pg-icon-btn"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  </div>

                  {sec.monitors.length === 0 ? (
                    <p className="border-t px-3 py-3 text-[13px]" style={{ ...lineBorder, ...muted }}>
                      No monitors in this category yet. Add one below.
                    </p>
                  ) : (
                    <>
                      <div
                        aria-hidden="true"
                        className="sp-cat__mon hidden min-h-[32px] text-[12px] font-medium min-[900px]:grid"
                        style={muted}
                      >
                        <span>Monitor</span>
                        <span>Public name</span>
                        <span>{sections.length > 1 ? "Category" : ""}</span>
                        <span className="text-right">Order</span>
                      </div>
                      <ul>
                        {sec.monitors.map((entry, monIdx) => {
                          const m = monitorById[entry.monitor_id];
                          const name = m?.name ?? entry.monitor_id;
                          return (
                            <li key={entry.monitor_id} className="sp-cat__mon">
                              <MonitorLabel m={m} name={name} />
                              <input
                                type="text"
                                aria-label={`Public name for ${name}`}
                                value={entry.display_name}
                                onChange={(e) => updateMonitorDisplayName(secIdx, monIdx, e.target.value)}
                                placeholder={name}
                                className="pg-input col-span-2 text-[13px] min-[900px]:col-span-1"
                              />
                              {sections.length > 1 ? (
                                <select
                                  aria-label={`Category for ${name}`}
                                  value={secIdx}
                                  onChange={(e) => moveMonitorToSection(secIdx, monIdx, Number(e.target.value))}
                                  className="pg-select col-span-2 text-[13px] min-[900px]:col-span-1"
                                >
                                  {sections.map((targetSec, tIdx) => (
                                    <option key={targetSec.key} value={tIdx}>
                                      {targetSec.name || `Category ${tIdx + 1}`}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <span className="hidden min-[900px]:block" />
                              )}
                              <div className="col-start-2 row-start-1 flex items-center gap-0.5 min-[900px]:col-start-auto min-[900px]:row-start-auto min-[900px]:justify-end">
                                <button
                                  type="button"
                                  disabled={monIdx === 0}
                                  onClick={() => moveMonitorInSection(secIdx, monIdx, -1)}
                                  aria-label={`Move ${name} up`}
                                  className="pg-icon-btn disabled:opacity-35"
                                >
                                  <ArrowUp className="h-4 w-4" />
                                </button>
                                <button
                                  type="button"
                                  disabled={monIdx === sec.monitors.length - 1}
                                  onClick={() => moveMonitorInSection(secIdx, monIdx, 1)}
                                  aria-label={`Move ${name} down`}
                                  className="pg-icon-btn disabled:opacity-35"
                                >
                                  <ArrowDown className="h-4 w-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => removeMonitorFromSection(secIdx, monIdx)}
                                  aria-label={`Remove ${name} from this page`}
                                  className="pg-icon-btn"
                                >
                                  <X className="h-4 w-4" />
                                </button>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </>
                  )}

                  <div
                    className="flex flex-col gap-2 border-t px-3 py-2.5 sm:flex-row sm:items-center"
                    style={lineBorder}
                  >
                    <label htmlFor={`sec-add-${sec.key}`} className="shrink-0 text-[12.5px] font-medium" style={muted}>
                      Add monitor
                    </label>
                    <select
                      id={`sec-add-${sec.key}`}
                      value=""
                      onChange={(e) => addMonitorToSection(secIdx, e.target.value)}
                      disabled={unplacedMonitors.length === 0}
                      className="pg-select text-[13px] sm:max-w-[320px]"
                    >
                      <option value="">
                        {unplacedMonitors.length === 0
                          ? "Every monitor is placed"
                          : `Choose a monitor (${unplacedMonitors.length} available)`}
                      </option>
                      {unplacedMonitors.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} ({getMonitorTypeMeta(m.monitor_type).shortCode})
                        </option>
                      ))}
                    </select>
                    {unplacedMonitors.length > 0 && (
                      <button
                        type="button"
                        onClick={() => addAllUnplacedToSection(secIdx)}
                        className="pg-btn pg-btn--secondary pg-btn--compact self-start sm:self-auto"
                      >
                        Add all remaining ({unplacedMonitors.length})
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>

          {sections.length === 0 && !structureErr && (
            <p className="text-[13px]" style={muted}>
              This page has no categories. Add one to start placing monitors.
            </p>
          )}

          <button type="button" onClick={addSection} className="pg-btn pg-btn--secondary">
            <Plus className="h-4 w-4" />
            <span>Add category</span>
          </button>
        </div>
      )}

      <div className="sp-savebar">
        <div className="min-w-0 flex-1 text-[13px]">
          {structureErr ? (
            <InlineError>{structureErr}</InlineError>
          ) : structureDirty ? (
            <UnsavedText />
          ) : structureSaved ? (
            <span role="status" className="pg-state" data-state="up">
              <StatusGlyph state="up" />
              Categories and monitors saved.
            </span>
          ) : (
            <span style={muted}>No changes yet.</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {structureDirty && (
            <button
              type="button"
              onClick={() => {
                setSections(JSON.parse(structureBaseline) as DraftSection[]);
                setStructureErr(null);
              }}
              className="pg-btn pg-btn--secondary"
            >
              Discard changes
            </button>
          )}
          <button type="submit" disabled={structureSaving || structureLoading} className="pg-btn pg-btn--primary">
            <span>{structureSaving ? "Saving..." : "Save structure"}</span>
            <ArrowGlyph />
          </button>
        </div>
      </div>
    </form>
  );

  const renderThemeEditor = (p: StatusPageItem, d: ThemeDraft) => {
    const accentPreview = /^#[0-9a-f]{3,8}$/i.test(d.accent_color.trim()) ? d.accent_color.trim() : null;
    const savedDomainPending =
      !!p.custom_domain && !p.custom_domain_verified_at && d.custom_domain === p.custom_domain;
    return (
      <form onSubmit={handleSaveEdit} aria-label={`Theme and settings for /status/${p.slug}`}>
        <SettingsSection title="Layout" description="How the public page arranges its components.">
          <LayoutPicker
            idPrefix="ed"
            layout={d.layout_theme}
            palette={d.theme}
            onLayout={(v) => setField({ layout_theme: v })}
          />
        </SettingsSection>

        <SettingsSection
          title="Palette"
          description="Colours of the public page. They do not follow your dashboard scheme."
        >
          <PalettePicker
            idPrefix="ed"
            layout={d.layout_theme}
            palette={d.theme}
            onPalette={(v) => setField({ theme: v })}
          />
        </SettingsSection>

        <SettingsSection title="Uptime history" description="How daily history is drawn, how many days it covers and how exact the uptime figure is.">
          <BarStylePicker idPrefix="ed" barStyle={d.bar_style} onBarStyle={(v) => setField({ bar_style: v })} />
          <RangeAndPrecisionFields
            idPrefix="ed"
            barDays={d.bar_days}
            onBarDays={(v) => setField({ bar_days: v })}
            precision={d.uptime_precision}
            onPrecision={(v) => setField({ uptime_precision: v })}
          />
        </SettingsSection>

        <SettingsSection title="Page details" description="Text at the top and the bottom of the page.">
          <div>
            <label htmlFor="ed-title" className="pg-label">
              Title
            </label>
            <input
              id="ed-title"
              type="text"
              required
              value={d.title}
              onChange={(e) => setField({ title: e.target.value })}
              className="pg-input"
            />
          </div>
          <div>
            <label htmlFor="ed-desc" className="pg-label">
              Description
            </label>
            <input
              id="ed-desc"
              type="text"
              value={d.description}
              onChange={(e) => setField({ description: e.target.value })}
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
              value={d.footer_text}
              onChange={(e) => setField({ footer_text: e.target.value })}
              placeholder="© 2026 Caloptreyx Infrastructure"
              className="pg-input"
            />
          </div>
        </SettingsSection>

        <SettingsSection title="Custom domain" description="Serve the page on your own hostname as well as its /status path.">
          <div>
            <label htmlFor="ed-domain" className="pg-label">
              Hostname
            </label>
            <input
              id="ed-domain"
              type="text"
              value={d.custom_domain}
              onChange={(e) => setField({ custom_domain: e.target.value.toLowerCase() })}
              placeholder="status.yourdomain.com"
              aria-describedby="ed-domain-hint"
              className="pg-input font-mono md:max-w-[420px]"
            />
            <p id="ed-domain-hint" className="pg-hint">
              Point a CNAME record for this hostname at your Uptime server. Leave empty to use /status/{p.slug} only.
              A new domain must be verified with a DNS TXT record before it serves the page.
            </p>
          </div>
          {p.custom_domain && p.custom_domain_verified_at && d.custom_domain === p.custom_domain && (
            <span className="pg-state" data-state="up">
              <StatusGlyph state="up" />
              Verified, serving the page
            </span>
          )}
          {savedDomainPending && renderDomainVerification(p, "editor")}
        </SettingsSection>

        <SettingsSection title="Branding" description="Your logo, icon and accent, plus CSS for anything else.">
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
            <div>
              <label htmlFor="ed-accent" className="pg-label">
                Accent color override (optional)
              </label>
              <div className="relative">
                <input
                  id="ed-accent"
                  type="text"
                  value={d.accent_color}
                  onChange={(e) => setField({ accent_color: e.target.value })}
                  placeholder="#c6f19d"
                  className="pg-input pr-10 font-mono"
                />
                {accentPreview && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 rounded-[2px] border"
                    style={{ backgroundColor: accentPreview, borderColor: "var(--p-line-strong)" }}
                  />
                )}
              </div>
            </div>
            <div>
              <label htmlFor="ed-logo" className="pg-label">
                Logo image URL (optional)
              </label>
              <input
                id="ed-logo"
                type="url"
                value={d.logo_url}
                onChange={(e) => setField({ logo_url: e.target.value })}
                placeholder="https://example.com/logo.svg"
                className="pg-input"
              />
            </div>
            <div>
              <label htmlFor="ed-favicon" className="pg-label">
                Favicon URL (optional)
              </label>
              <input
                id="ed-favicon"
                type="url"
                value={d.favicon_url}
                onChange={(e) => setField({ favicon_url: e.target.value })}
                placeholder="https://example.com/favicon.png"
                className="pg-input"
              />
            </div>
          </div>
          <div>
            <label htmlFor="ed-css" className="pg-label">
              Custom CSS (optional)
            </label>
            <textarea
              id="ed-css"
              rows={4}
              value={d.custom_css}
              onChange={(e) => setField({ custom_css: e.target.value })}
              placeholder="header { border-bottom-width: 2px; }"
              className="pg-textarea font-mono text-[13px]"
            />
          </div>
          <CheckboxRow checked={d.hide_powered_by} onChange={(v) => setField({ hide_powered_by: v })}>
            Hide the &ldquo;Powered by Uptime&rdquo; credit
          </CheckboxRow>
        </SettingsSection>

        <SettingsSection title="Category defaults" description="Applied to categories you add from now on.">
          <div className="flex flex-col gap-1">
            <CheckboxRow
              checked={d.sections_collapsible_default}
              onChange={(v) => setField({ sections_collapsible_default: v })}
            >
              New categories are collapsible
            </CheckboxRow>
            <CheckboxRow
              checked={d.sections_collapsed_default}
              onChange={(v) => setField({ sections_collapsed_default: v })}
            >
              Start new categories collapsed
            </CheckboxRow>
          </div>
        </SettingsSection>

        <SettingsSection
          title="Access"
          description={
            !d.published
              ? "Unpublished: visitors see a not found page until you publish it."
              : p.password_protected
                ? "Visitors need a password to see this page."
                : "Anyone with the link can see this page."
          }
        >
          <CheckboxRow checked={d.published} onChange={(v) => setField({ published: v })}>
            Published
          </CheckboxRow>
          <div className="md:max-w-[420px]">
            <label htmlFor="ed-password" className="pg-label">
              {p.password_protected ? "Replace access password" : "Set access password"}
            </label>
            <input
              id="ed-password"
              type="password"
              value={editPassword}
              onChange={(e) => {
                setEditSaved(false);
                setEditPassword(e.target.value);
                if (e.target.value) setEditClearPassword(false);
              }}
              aria-describedby="ed-password-hint"
              className="pg-input"
            />
            <p id="ed-password-hint" className="pg-hint">
              {p.password_protected
                ? "Leave blank to keep the current password."
                : "At least 4 characters. Stored as an Argon2id hash."}
            </p>
          </div>
          {p.password_protected && (
            <CheckboxRow
              checked={editClearPassword}
              onChange={(v) => {
                setEditSaved(false);
                setEditClearPassword(v);
                if (v) setEditPassword("");
              }}
              tone="var(--st-warn)"
            >
              Remove password protection
            </CheckboxRow>
          )}
        </SettingsSection>

        <div className="sp-savebar">
          <div className="min-w-0 flex-1 text-[13px]">
            {editErr ? (
              <InlineError>{editErr}</InlineError>
            ) : themeDirty ? (
              <UnsavedText />
            ) : editSaved ? (
              <span role="status" className="pg-state" data-state="up">
                <StatusGlyph state="up" />
                Theme and settings saved.
              </span>
            ) : (
              <span style={muted}>No changes yet.</span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {themeDirty && (
              <button
                type="button"
                onClick={() => {
                  setDraft(themeDraftFrom(p));
                  setEditPassword("");
                  setEditClearPassword(false);
                  setEditErr(null);
                }}
                className="pg-btn pg-btn--secondary"
              >
                Discard changes
              </button>
            )}
            <button type="submit" disabled={editSaving} className="pg-btn pg-btn--primary">
              <span>{editSaving ? "Saving..." : "Save theme and settings"}</span>
              <ArrowGlyph />
            </button>
          </div>
        </div>
      </form>
    );
  };

  const renderEditor = (p: StatusPageItem) => {
    const tabs: Array<[EditTab, string, string, boolean]> = [
      ["structure", "Monitors and categories", "Monitors", structureDirty && !structureLoading],
      ["theme", "Theme and settings", "Theme", themeDirty],
    ];
    return (
      <>
        {drawerHead(
          <>
            Edit <span className="font-normal" style={muted}>{p.title}</span>
          </>,
          "Close editor",
          closeEdit,
          <a href={`/status/${p.slug}`} target="_blank" rel="noreferrer" className="pg-link text-[13px]">
            <span>{p.published ? "View live page" : "Preview page"}</span>
            <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
            <span className="sr-only">(opens in a new tab)</span>
          </a>,
        )}
        <div className="sp-drawer__body">
          <div
            role="tablist"
            aria-label={`Edit /status/${p.slug}`}
            className="pg-segmented mt-3"
            onKeyDown={onEditTabKey}
          >
            {tabs.map(([id, label, short, dirty]) => (
              <button
                key={id}
                ref={(el) => {
                  editTabRefs.current[id] = el;
                }}
                id={`sp-edit-tab-${id}`}
                type="button"
                role="tab"
                aria-selected={editTab === id}
                aria-controls={`sp-edit-panel-${id}`}
                tabIndex={editTab === id ? 0 : -1}
                onClick={() => selectEditTab(id)}
                className="pg-segmented__item"
              >
                {id === "structure" ? (
                  <Layers aria-hidden="true" className="h-3.5 w-3.5" />
                ) : (
                  <Palette aria-hidden="true" className="h-3.5 w-3.5" />
                )}
                <span className="hidden sm:inline">{label}</span>
                <span className="sm:hidden">{short}</span>
                {dirty && (
                  <>
                    <StatusGlyph state="degraded" size={8} />
                    <span className="sr-only">(unsaved changes)</span>
                  </>
                )}
              </button>
            ))}
          </div>
          <div id={`sp-edit-panel-${editTab}`} role="tabpanel" aria-labelledby={`sp-edit-tab-${editTab}`}>
            {editTab === "structure"
              ? renderStructureEditor(structurePage ?? p)
              : draft && renderThemeEditor(editingPage ?? p, draft)}
          </div>
        </div>
      </>
    );
  };

  const renderSubscribers = (p: StatusPageItem) => (
    <section aria-label={`Subscribers for /status/${p.slug}`}>
      {drawerHead(
        <>
          Subscribers{" "}
          {!subsLoading && !subsErr && <span className="pg-num font-normal" style={muted}>{subs.length}</span>}
        </>,
        "Close subscribers",
        () => setSubsPage(null),
      )}
      <div className="sp-drawer__body space-y-3 pb-5 pt-1">
        <p className="text-[13px]" style={muted}>
          Email and HMAC-signed webhook subscribers get incident updates, resolutions and maintenance notices.
        </p>
        {subsLoading ? (
          <div className="space-y-2" aria-busy="true">
            <div className="pg-skeleton h-10 w-full" />
            <div className="pg-skeleton h-10 w-full" />
          </div>
        ) : subsErr ? (
          <div className="flex flex-wrap items-center gap-3">
            <InlineError>{subsErr}</InlineError>
            <button type="button" onClick={() => openSubscribers(p)} className="pg-btn pg-btn--secondary pg-btn--compact">
              <RotateCw aria-hidden="true" className="h-3.5 w-3.5" />
              Try again
            </button>
          </div>
        ) : subs.length === 0 ? (
          <div className="pg-panel">
            <EmptyState icon={Mail} title="No subscribers yet">
              Visitors can subscribe by email or webhook from the public page.
            </EmptyState>
          </div>
        ) : (
          <ul className="pg-panel">
            {subs.map((s) => {
              const target = s.subscriber_type === "webhook" ? s.webhook_url || "Webhook" : s.email || "Email";
              return (
                <li
                  key={s.id}
                  className="flex min-h-[48px] items-center justify-between gap-3 border-t px-3 py-2 first:border-t-0"
                  style={lineBorder}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="pg-chip">{s.subscriber_type === "webhook" ? "Webhook" : "Email"}</span>
                      <span className="truncate font-mono text-[13px]" title={target}>
                        {target}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12.5px]" style={muted}>
                      <span>
                        Subscribed <span className="pg-num">{formatDateTime(s.created_at)}</span>
                      </span>
                      {s.verified ? (
                        <span className="pg-state text-[12.5px]" data-state="up">
                          <StatusGlyph state="up" size={8} />
                          Confirmed
                        </span>
                      ) : (
                        <span className="pg-state text-[12.5px]" data-state="pending">
                          <StatusGlyph state="pending" size={8} />
                          Not confirmed
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      askConfirm({
                        title: "Remove subscriber?",
                        body: (
                          <>
                            <span className="font-mono">{target}</span> stops getting updates from /status/{p.slug}.
                          </>
                        ),
                        actionLabel: "Remove subscriber",
                        run: () => handleDeleteSubscriber(s.id),
                      })
                    }
                    aria-label={`Remove subscriber ${target}`}
                    className="pg-icon-btn shrink-0"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );

  const openEmbed = (p: StatusPageItem) => {
    setStructurePage(null);
    setEditingPage(null);
    setSubsPage(null);
    setEmbedPage(embedPage?.id === p.id ? null : p);
  };

  const renderEmbed = (p: StatusPageItem) => {
    // Visitors reach the page on its custom domain once that is verified; the badge and RSS
    // paths are served on every host, and summary.json also has a host-level route.
    const domain = p.custom_domain_verified_at ? p.custom_domain : null;
    const base = domain ? `https://${domain}` : window.location.origin;
    const pageUrl = domain ? `${base}/` : `${base}/status/${p.slug}`;
    const badgeUrl = `${base}/status/${p.slug}/badge.svg`;
    const summaryUrl = domain ? `${base}/summary.json` : `${base}/status/${p.slug}/summary.json`;
    const rssUrl = `${base}/status/${p.slug}/rss.xml`;
    const markdown = `[![${p.title.replace(/[[\]]/g, "")}](${badgeUrl})](${pageUrl})`;
    const html = `<a href="${htmlAttr(pageUrl)}"><img src="${htmlAttr(badgeUrl)}" alt="${htmlAttr(p.title)}" /></a>`;
    const unavailable = p.password_protected
      ? "The badge, RSS feed and JSON summary are off while the page is password protected: they answer 404 until you remove the password."
      : !p.published
        ? "These links answer 404 until the page is published."
        : null;
    const idBase = `embed-${p.id}`;
    return (
      <section aria-label={`Embed and feeds for /status/${p.slug}`}>
        {drawerHead("Embed and feeds", "Close embed and feeds", () => setEmbedPage(null))}
        <div className="sp-drawer__body space-y-4 pb-5 pt-1">
          <p className="text-[13px]" style={muted}>
            Put the live status badge in a README or help center, or read the page from tools.
            {domain && (
              <>
                {" "}
                Links use the custom domain <span className="font-mono">{domain}</span>.
              </>
            )}
          </p>
          {unavailable ? (
            <p className="sp-callout" data-tone="warn">
              {unavailable}
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <span className="pg-label mb-0">Preview</span>
              <img src={`/status/${p.slug}/badge.svg`} alt={`Status badge for ${p.title}`} className="h-5" />
            </div>
          )}
          <div className="grid gap-4 xl:grid-cols-2">
            <SnippetField id={`${idBase}-md`} label="Markdown" value={markdown} />
            <SnippetField id={`${idBase}-html`} label="HTML" value={html} />
          </div>
          <div className="grid gap-4 xl:grid-cols-3">
            <SnippetField id={`${idBase}-badge`} label="Badge image URL" value={badgeUrl} />
            <SnippetField id={`${idBase}-json`} label="JSON summary URL" value={summaryUrl} />
            <SnippetField id={`${idBase}-rss`} label="RSS feed URL" value={rssUrl} />
          </div>
        </div>
      </section>
    );
  };

  const renderPageRow = (p: StatusPageItem) => {
    const palette = paletteMeta(p.theme);
    const layout = layoutMeta(p.layout_theme);
    const bars = barMeta(p.bar_style);
    const editorOpen = editingPage?.id === p.id;
    const subsOpen = subsPage?.id === p.id;
    const embedOpen = embedPage?.id === p.id;
    const expanded = editorOpen || subsOpen || embedOpen;
    const panelId = `sp-panel-${p.id}`;
    const pathLabel = `/status/${p.slug}`;
    const locked = p.password_protected;
    const domainVerified = Boolean(p.custom_domain && p.custom_domain_verified_at);
    const subCount = subCounts[p.id];
    const activeBtn = { borderColor: "var(--p-accent)", color: "var(--p-accent)" };

    return (
      <li key={p.id} className="sp-row-wrap">
        <div className="sp-row" data-open={expanded}>
          <a
            href={pathLabel}
            target="_blank"
            rel="noreferrer"
            tabIndex={-1}
            aria-hidden="true"
            className="sp-row__thumb pg-card-interactive border-0 bg-transparent"
          >
            <PageThumb layout={p.layout_theme} palette={p.theme} />
          </a>

          <div className="sp-row__main space-y-1.5">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <h3 className="text-[15px] font-medium leading-snug">{p.title}</h3>
              {p.published ? (
                <span className="pg-badge" data-state="up">
                  <StatusGlyph state="up" size={8} />
                  Published
                </span>
              ) : (
                <span className="pg-badge" data-state="pending">
                  <StatusGlyph state="pending" size={8} />
                  Draft
                </span>
              )}
              {locked && (
                <span className="pg-badge" style={{ color: "var(--p-ink)" }}>
                  <Lock aria-hidden="true" className="h-3 w-3" />
                  Password
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <a
                href={pathLabel}
                target="_blank"
                rel="noreferrer"
                className="pg-link min-w-0 break-all font-mono text-[12.5px]"
              >
                <span>{pathLabel}</span>
                <ExternalLink aria-hidden="true" className="h-3 w-3 shrink-0" />
                <span className="sr-only">(opens in a new tab)</span>
              </a>
              {p.custom_domain && (
                <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  {domainVerified ? (
                    <a
                      href={`https://${p.custom_domain}/`}
                      target="_blank"
                      rel="noreferrer"
                      className="pg-link min-w-0 break-all font-mono text-[12.5px]"
                    >
                      <Globe aria-hidden="true" className="h-3 w-3 shrink-0" />
                      <span className="sr-only">Custom domain:</span>
                      <span>{p.custom_domain}</span>
                      <span className="sr-only">(opens in a new tab)</span>
                    </a>
                  ) : (
                    <span className="inline-flex min-w-0 items-center gap-1.5 break-all font-mono text-[12.5px]" style={muted}>
                      <Globe aria-hidden="true" className="h-3 w-3 shrink-0" />
                      <span className="sr-only">Custom domain:</span>
                      <span>{p.custom_domain}</span>
                    </span>
                  )}
                  {domainVerified ? (
                    <span className="pg-state text-[12px]" data-state="up">
                      <StatusGlyph state="up" size={8} />
                      Verified
                    </span>
                  ) : (
                    <span className="pg-state text-[12px]" data-state="degraded">
                      <StatusGlyph state="degraded" size={8} />
                      Not verified
                    </span>
                  )}
                </span>
              )}
            </div>

            {p.description && (
              <p className="text-[13px] md:truncate" style={muted} title={p.description}>
                {p.description}
              </p>
            )}

            <div className="sp-facts">
              <span>
                <Layers aria-hidden="true" />
                {layout.label} layout
              </span>
              <span>
                <span
                  aria-hidden="true"
                  className="h-2.5 w-3.5 rounded-[2px] border"
                  style={{
                    background: `linear-gradient(90deg, ${palette.bg} 50%, ${palette.accent} 50%)`,
                    borderColor: "var(--p-line-strong)",
                  }}
                />
                {palette.label}
              </span>
              <span>
                <ChartNoAxesColumn aria-hidden="true" />
                <span className="sr-only">Uptime bars:</span>
                {bars.label}, <span className="pg-num">{p.bar_days ?? 90}</span> days
              </span>
              {subCount !== undefined && (
                <span>
                  <Mail aria-hidden="true" />
                  <span>
                    <span className="pg-num">{formatCount(subCount)}</span>{" "}
                    {subCount === 1 ? "subscriber" : "subscribers"}
                  </span>
                </span>
              )}
            </div>

            {p.custom_domain && !domainVerified && !editorOpen && (
              <details className="group pt-1">
                <summary className="pg-link cursor-pointer list-none text-[12.5px]">
                  Show the DNS record that verifies {p.custom_domain}
                </summary>
                <div className="mt-2">{renderDomainVerification(p, "row")}</div>
              </details>
            )}
          </div>

          <div className="sp-row__actions">
            <Link
              to={pathLabel}
              className="pg-btn pg-btn--secondary pg-btn--compact"
              aria-label={p.published ? `Open page ${pathLabel}` : `Preview unpublished page ${pathLabel}`}
            >
              {p.published ? (
                "Open page"
              ) : (
                <>
                  <Eye aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>Preview</span>
                </>
              )}
            </Link>
            <button
              type="button"
              onClick={() => (editorOpen ? closeEdit() : openEdit(p, "structure"))}
              aria-expanded={editorOpen}
              aria-controls={editorOpen ? panelId : undefined}
              aria-label={`Edit ${pathLabel}`}
              className="pg-btn pg-btn--secondary pg-btn--compact"
              style={editorOpen ? activeBtn : undefined}
            >
              <Pencil aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Edit</span>
            </button>
            <Menu
              label={`More actions for ${pathLabel}`}
              triggerLabel={`More actions for ${pathLabel}`}
              triggerClassName="pg-icon-btn shrink-0"
              triggerStyle={subsOpen || embedOpen ? activeBtn : undefined}
              align="end"
              items={[
                { heading: "Edit" },
                { label: "Monitors and categories", icon: Layers, onSelect: () => openEdit(p, "structure") },
                { label: "Theme and settings", icon: Palette, onSelect: () => openEdit(p, "theme") },
                { heading: "Public endpoints" },
                {
                  label: embedOpen ? "Hide embed and feeds" : "Embed badge and feeds",
                  icon: Code2,
                  onSelect: () => openEmbed(p),
                },
                {
                  label: "Badge SVG",
                  icon: ImageIcon,
                  href: `/status/${p.slug}/badge.svg`,
                  disabled: locked,
                  hint: locked ? "Protected" : undefined,
                },
                {
                  label: "RSS feed",
                  icon: Rss,
                  href: `/status/${p.slug}/rss.xml`,
                  disabled: locked,
                  hint: locked ? "Protected" : undefined,
                },
                {
                  label: "JSON summary",
                  icon: Braces,
                  href: `/status/${p.slug}/summary.json`,
                  disabled: locked,
                  hint: locked ? "Protected" : undefined,
                },
                { separator: true },
                {
                  label: subsOpen ? "Hide subscribers" : "Subscribers",
                  icon: Mail,
                  hint: subCount !== undefined ? formatCount(subCount) : undefined,
                  onSelect: () => (subsOpen ? setSubsPage(null) : openSubscribers(p)),
                },
                { separator: true },
                {
                  label: "Delete status page",
                  icon: Trash2,
                  danger: true,
                  onSelect: () =>
                    askConfirm({
                      title: "Delete status page?",
                      body: (
                        <>
                          {p.title} at <span className="font-mono">{pathLabel}</span> stops being available to
                          visitors. This cannot be undone.
                        </>
                      ),
                      actionLabel: "Delete status page",
                      run: () => handleDelete(p.id),
                    }),
                },
              ]}
            >
              <MoreHorizontal className="h-4 w-4" />
            </Menu>
          </div>
        </div>

        {expanded && (
          <div id={panelId} className="sp-drawer">
            {editorOpen && renderEditor(p)}
            {subsOpen && renderSubscribers(p)}
            {embedOpen && renderEmbed(p)}
          </div>
        )}
      </li>
    );
  };

  const pagesEmpty = pagesLoaded && !pagesErr && pages.length === 0;
  const publishedCount = pages.filter((p) => p.published).length;
  const lockedCount = pages.filter((p) => p.password_protected).length;
  const newPageButton = (
    <button
      ref={newPageBtnRef}
      type="button"
      onClick={() => {
        closePanels();
        if (createOpen) createTitleRef.current?.focus();
        else setCreateOpen(true);
      }}
      aria-expanded={createOpen}
      aria-controls="sp-create"
      className="pg-btn pg-btn--primary"
    >
      <Plus aria-hidden="true" className="h-4 w-4" />
      <span>New status page</span>
    </button>
  );

  const renderPagesView = () => (
    <div className="space-y-5">
      <PageHeader
        title="Status pages"
        description="Public pages that show your customers live availability for the monitors you pick."
        actions={pagesEmpty ? undefined : newPageButton}
      />

      {notice && <Notice onDismiss={() => setNotice(null)}>{notice}</Notice>}

      {createOpen && renderCreateForm()}

      {!pagesLoaded ? (
        <ListSkeleton />
      ) : pagesErr && pages.length === 0 ? (
        <div className="pg-panel flex flex-wrap items-center justify-between gap-3 p-4">
          <InlineError>{pagesErr}</InlineError>
          <button type="button" onClick={load} className="pg-btn pg-btn--secondary pg-btn--compact">
            <RotateCw aria-hidden="true" className="h-3.5 w-3.5" />
            Try again
          </button>
        </div>
      ) : pages.length === 0 ? (
        !createOpen && (
          <div className="pg-panel">
            <EmptyState
              icon={Globe}
              title="No status pages yet"
              action={
                <button type="button" onClick={() => setCreateOpen(true)} className="pg-btn pg-btn--primary">
                  <Plus aria-hidden="true" className="h-4 w-4" />
                  New status page
                </button>
              }
            >
              A status page shows your customers live availability for the monitors you choose, on its own URL or
              your domain.
            </EmptyState>
          </div>
        )
      ) : (
        <>
          {pagesErr && <InlineError>{pagesErr}</InlineError>}
          <section className="pg-panel overflow-clip" aria-labelledby="sp-list-title">
            <div className="pg-panel__head">
              <h2 id="sp-list-title" className="pg-section-title">
                Pages <span className="pg-num ml-1 font-normal" style={muted}>{pages.length}</span>
              </h2>
              <span className="text-[12.5px]" style={muted}>
                <span className="pg-num">{publishedCount}</span> published
                {pages.length - publishedCount > 0 && (
                  <>
                    , <span className="pg-num">{pages.length - publishedCount}</span> draft
                  </>
                )}
                {lockedCount > 0 && (
                  <>
                    , <span className="pg-num">{lockedCount}</span> with a password
                  </>
                )}
              </span>
            </div>
            <ul aria-label="Status pages">{pages.map(renderPageRow)}</ul>
          </section>
        </>
      )}
    </div>
  );

  return (
    <div className="pg-enter space-y-4">
      <div role="tablist" aria-label="Status pages sections" className="pg-segmented" onKeyDown={onTabKey}>
        {(
          [
            ["pages", "Status pages", pagesLoaded ? pages.length : null],
            ["maintenance", "Maintenance", mwLoaded ? activeWindowCount : null],
          ] as const
        ).map(([id, label, count]) => (
          <button
            key={id}
            ref={(el) => {
              tabRefs.current[id] = el;
            }}
            id={`sp-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={tab === id}
            aria-controls={`sp-tabpanel-${id}`}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => selectTab(id)}
            className="pg-segmented__item"
          >
            {label}
            {count !== null && count > 0 && (
              <span className="font-mono text-[12px] tabular-nums" style={muted}>
                {count}
              </span>
            )}
          </button>
        ))}
      </div>

      <div id={`sp-tabpanel-${tab}`} role="tabpanel" aria-labelledby={`sp-tab-${tab}`}>
        {tab === "pages" ? (
          renderPagesView()
        ) : (
          <MaintenanceView
            pages={pages}
            monitors={monitors}
            maintenances={maintenances}
            loaded={mwLoaded}
            loadErr={mwLoadErr}
            reload={loadMaintenance}
            askConfirm={askConfirm}
          />
        )}
      </div>

      <Dialog
        open={!!confirmReq}
        onClose={() => {
          if (!confirmBusy) setConfirmReq(null);
        }}
        title={confirmReq?.title ?? ""}
        description={confirmReq?.body}
      >
        {confirmErr && (
          <div className="mb-4">
            <InlineError>{confirmErr}</InlineError>
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={() => setConfirmReq(null)}
            disabled={confirmBusy}
            className="pg-btn pg-btn--secondary"
          >
            Keep it
          </button>
          <button type="button" onClick={runConfirm} disabled={confirmBusy} className="pg-btn pg-btn--danger">
            {confirmBusy ? "Working..." : confirmReq?.actionLabel}
          </button>
        </div>
      </Dialog>
    </div>
  );
}
