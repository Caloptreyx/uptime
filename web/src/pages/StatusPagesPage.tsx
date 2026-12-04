import {
  ArrowDown,
  ArrowUp,
  Braces,
  CalendarClock,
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
  Plus,
  RotateCw,
  Rss,
  Trash2,
  X,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowGlyph } from "../components/BrandMark";
import { CopyButton } from "../components/CopyButton";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { Menu } from "../components/Menu";
import { PageHeader } from "../components/PageHeader";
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

type LayoutId = "classic" | "signal" | "flat" | "spark";
type BarStyleId = "bars" | "signal" | "blocks";
type Tab = "pages" | "maintenance";

function toLocalDatetimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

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

const LOCAL_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function errText(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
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

interface ConfirmRequest {
  title: string;
  body: ReactNode;
  actionLabel: string;
  run: () => Promise<void>;
}

const PRECISION_OPTIONS = [0, 1, 2, 3, 4, 5, 6];
const BAR_DAY_OPTIONS = [30, 60, 90];

const muted = { color: "var(--p-muted)" } as const;
const lineBorder = { borderColor: "var(--p-line)" } as const;
const checkboxStyle = { accentColor: "var(--p-action)" } as const;

function statusDotColor(status: string | undefined): string {
  if (status === "up") return "var(--st-up)";
  if (status === "down") return "var(--st-down)";
  if (status === "degraded") return "var(--st-warn)";
  return "var(--p-muted)";
}

/* ------------------------------------------------------------------ */
/* Previews for the appearance radio cards                             */
/* ------------------------------------------------------------------ */

const SAMPLE_BARS = [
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
] as const;

function barColor(s: (typeof SAMPLE_BARS)[number]): string {
  if (s === "up") return "var(--st-up)";
  if (s === "warn") return "var(--st-warn)";
  return "var(--st-down)";
}

function BarStylePreview({ style }: { style: BarStyleId }) {
  if (style === "signal") {
    return (
      <div
        aria-hidden="true"
        className="flex h-4 w-full overflow-hidden rounded-[3px]"
      >
        {SAMPLE_BARS.map((s, idx) => (
          <span
            key={idx}
            className="h-full flex-1"
            style={{
              backgroundColor: barColor(s),
              borderLeft:
                idx > 0 && SAMPLE_BARS[idx - 1] !== s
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
      <div aria-hidden="true" className="flex h-4 w-full gap-[2px]">
        {SAMPLE_BARS.map((s, idx) => (
          <span
            key={idx}
            className="h-full flex-1 rounded-[1px]"
            style={{ backgroundColor: barColor(s) }}
          />
        ))}
      </div>
    );
  }
  return (
    <div aria-hidden="true" className="flex h-4 w-full gap-[3px]">
      {SAMPLE_BARS.map((s, idx) => (
        <span
          key={idx}
          className="h-full flex-1 rounded-[2px]"
          style={{ backgroundColor: barColor(s) }}
        />
      ))}
    </div>
  );
}

function MiniBars({ count = 10 }: { count?: number }) {
  return (
    <span className="flex h-1.5 gap-[1px]">
      {Array.from({ length: count }, (_, i) => (
        <span
          key={i}
          className="flex-1 rounded-[1px]"
          style={{
            backgroundColor: "var(--st-up)",
            opacity: i === count - 3 ? 0.35 : 0.75,
          }}
        />
      ))}
    </span>
  );
}

const schematicInk = {
  backgroundColor: "color-mix(in srgb, var(--p-ink) 28%, transparent)",
};
const schematicBox = {
  borderColor: "var(--p-line-strong)",
  backgroundColor: "var(--p-surface-2)",
};

/** Tiny drawn schematic of a public page layout. */
function LayoutSchematic({ id }: { id: LayoutId }) {
  let body: ReactNode;
  if (id === "signal") {
    body = (
      <>
        <span
          className="flex items-center gap-1 rounded-[2px] border px-1 py-0.5"
          style={schematicBox}
        >
          <span
            className="h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: "var(--st-up)" }}
          />
          <span className="h-1 w-1/2 rounded-[1px]" style={schematicInk} />
        </span>
        {[0, 1, 2].map((i) => (
          <span key={i} className="flex items-center gap-1 px-1">
            <span
              className="h-1 w-1 rounded-full"
              style={{ backgroundColor: "var(--st-up)" }}
            />
            <span className="h-1 w-1/3 rounded-[1px]" style={schematicInk} />
            <span className="ml-auto w-1/3">
              <MiniBars count={6} />
            </span>
          </span>
        ))}
      </>
    );
  } else if (id === "flat") {
    body = [0, 1, 2].map((i) => (
      <span
        key={i}
        className="flex flex-col gap-1 border-t pt-1"
        style={{ borderColor: "var(--p-line-strong)" }}
      >
        <span className="h-1 w-1/3 rounded-[1px]" style={schematicInk} />
        <MiniBars count={14} />
      </span>
    ));
  } else if (id === "spark") {
    body = (
      <>
        <span className="grid grid-cols-3 gap-1">
          {[0, 1, 2].map((i) => (
            <span
              key={i}
              className="h-3 rounded-[2px] border"
              style={schematicBox}
            />
          ))}
        </span>
        <span className="grid grid-cols-2 gap-1">
          {[0, 1, 2, 3].map((i) => (
            <span
              key={i}
              className="flex flex-col gap-0.5 rounded-[2px] border p-0.5"
              style={schematicBox}
            >
              <span className="h-1 w-1/2 rounded-[1px]" style={schematicInk} />
              <MiniBars count={6} />
            </span>
          ))}
        </span>
      </>
    );
  } else {
    body = [0, 1].map((i) => (
      <span
        key={i}
        className="flex flex-col gap-1 rounded-[2px] border p-1"
        style={schematicBox}
      >
        <span className="h-1 w-1/3 rounded-[1px]" style={schematicInk} />
        <MiniBars count={14} />
      </span>
    ));
  }
  return (
    <span
      aria-hidden="true"
      className="flex h-[76px] flex-col gap-1 overflow-hidden rounded-[4px] border p-1.5"
      style={{ ...lineBorder, backgroundColor: "var(--p-surface)" }}
    >
      <span className="h-1.5 w-2/5 shrink-0 rounded-[1px]" style={schematicInk} />
      {body}
    </span>
  );
}

/** Miniature page painted in the palette's own background, surface and accent. */
function PalettePreview({ id }: { id: string }) {
  const ct = COLOR_THEMES.find((c) => c.id === id) ?? COLOR_THEMES[0];
  return (
    <span
      aria-hidden="true"
      className="flex h-[76px] flex-col gap-1.5 overflow-hidden rounded-[4px] border p-2"
      style={{ ...lineBorder, backgroundColor: ct.bg }}
    >
      <span
        className="h-1.5 w-2/5 rounded-[1px]"
        style={{ backgroundColor: ct.ink, opacity: 0.85 }}
      />
      <span
        className="flex flex-1 flex-col justify-center gap-1.5 rounded-[3px] px-1.5"
        style={{ backgroundColor: ct.surface }}
      >
        <span
          className="h-1 w-1/3 rounded-[1px]"
          style={{ backgroundColor: ct.ink, opacity: 0.45 }}
        />
        <span className="flex h-2 gap-[2px]">
          {Array.from({ length: 12 }, (_, i) => (
            <span
              key={i}
              className="flex-1 rounded-[1px]"
              style={{ backgroundColor: ct.accent }}
            />
          ))}
        </span>
      </span>
    </span>
  );
}

function RadioCard({
  name,
  value,
  checked,
  onSelect,
  label,
  description,
  preview,
}: {
  name: string;
  value: string;
  checked: boolean;
  onSelect: () => void;
  label: string;
  description: string;
  preview: ReactNode;
}) {
  return (
    <label
      className={`flex cursor-pointer flex-col gap-2.5 rounded-[6px] border p-2.5 transition-colors has-[:focus-visible]:[outline:2px_solid_var(--p-action)] has-[:focus-visible]:[outline-offset:2px] ${
        checked
          ? "border-[color:var(--p-accent)] bg-[var(--p-active)]"
          : "border-[color:var(--p-line)] bg-[var(--p-bg)] hover:border-[color:var(--p-line-strong)]"
      }`}
    >
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={onSelect}
        className="sr-only"
      />
      {preview}
      <span className="flex items-start justify-between gap-2 px-0.5">
        <span className="min-w-0">
          <span className="block text-[14px] font-medium leading-snug">
            {label}
          </span>
          <span
            className="mt-0.5 block text-[13px] leading-snug"
            style={muted}
          >
            {description}
          </span>
        </span>
        <span
          aria-hidden="true"
          className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border"
          style={{
            borderColor: checked ? "var(--p-accent)" : "var(--p-line-strong)",
          }}
        >
          {checked && (
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: "var(--p-accent)" }}
            />
          )}
        </span>
      </span>
    </label>
  );
}

function RadioCardGroup({
  id,
  label,
  className,
  children,
}: {
  id: string;
  label: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <div>
      <div id={`${id}-label`} className="pg-label">
        {label}
      </div>
      <div
        role="radiogroup"
        aria-labelledby={`${id}-label`}
        className={`grid gap-2.5 ${className}`}
      >
        {children}
      </div>
    </div>
  );
}

/** Layout, palette and bar style pickers, shared by the create form and the editor. */
function AppearancePickers({
  idPrefix,
  layout,
  onLayout,
  palette,
  onPalette,
  barStyle,
  onBarStyle,
}: {
  idPrefix: string;
  layout: LayoutId;
  onLayout: (v: LayoutId) => void;
  palette: string;
  onPalette: (v: string) => void;
  barStyle: BarStyleId;
  onBarStyle: (v: BarStyleId) => void;
}) {
  return (
    <div className="space-y-5">
      <RadioCardGroup
        id={`${idPrefix}-layout`}
        label="Page layout"
        className="grid-cols-2 lg:grid-cols-4"
      >
        {LAYOUT_THEMES.map((lt) => (
          <RadioCard
            key={lt.id}
            name={`${idPrefix}-layout`}
            value={lt.id}
            checked={layout === lt.id}
            onSelect={() => onLayout(lt.id)}
            label={lt.label}
            description={lt.summary}
            preview={<LayoutSchematic id={lt.id} />}
          />
        ))}
      </RadioCardGroup>
      <RadioCardGroup
        id={`${idPrefix}-palette`}
        label="Color palette"
        className="grid-cols-2 lg:grid-cols-4"
      >
        {COLOR_THEMES.map((ct) => (
          <RadioCard
            key={ct.id}
            name={`${idPrefix}-palette`}
            value={ct.id}
            checked={palette === ct.id}
            onSelect={() => onPalette(ct.id)}
            label={ct.label}
            description={ct.description}
            preview={<PalettePreview id={ct.id} />}
          />
        ))}
      </RadioCardGroup>
      <RadioCardGroup
        id={`${idPrefix}-bars`}
        label="Uptime bar style"
        className="grid-cols-1 sm:grid-cols-3"
      >
        {BAR_STYLES.map((bs) => (
          <RadioCard
            key={bs.id}
            name={`${idPrefix}-bars`}
            value={bs.id}
            checked={barStyle === bs.id}
            onSelect={() => onBarStyle(bs.id)}
            label={bs.label}
            description={bs.summary}
            preview={
              <span
                className="flex h-[44px] items-center rounded-[4px] border px-2.5"
                style={{ ...lineBorder, backgroundColor: "var(--p-surface)" }}
              >
                <BarStylePreview style={bs.id} />
              </span>
            }
          />
        ))}
      </RadioCardGroup>
    </div>
  );
}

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
    <>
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
    </>
  );
}

function FormSection({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section
      className="space-y-4 border-t pt-5 first:border-t-0 first:pt-0"
      style={lineBorder}
    >
      <div>
        <h3 className="text-[15px] font-medium">{title}</h3>
        {description && (
          <p className="mt-0.5 text-[14px]" style={muted}>
            {description}
          </p>
        )}
      </div>
      {children}
    </section>
  );
}

function InlineError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-[14px]" style={{ color: "var(--st-down)" }}>
      {children}
    </p>
  );
}

/** A read-only snippet (code or URL) with a copy button. */
function SnippetField({ id, label, value }: { id: string; label: string; value: string }) {
  return (
    <div>
      <div id={id} className="pg-label">
        {label}
      </div>
      <div
        className="flex items-start gap-1 rounded-[4px] border pl-3"
        style={{ ...lineBorder, backgroundColor: "var(--p-bg)" }}
      >
        <code
          aria-labelledby={id}
          className="min-w-0 flex-1 whitespace-pre-wrap break-all py-2.5 font-mono text-[13px] leading-relaxed"
        >
          {value}
        </code>
        <CopyButton value={value} label={`Copy ${label.toLowerCase()}`} />
      </div>
    </div>
  );
}

/** Escapes text for a double-quoted HTML attribute. */
function htmlAttr(s: string) {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function CheckboxRow({
  checked,
  onChange,
  disabled,
  children,
  tone,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  children: ReactNode;
  tone?: string;
}) {
  return (
    <label
      className={`flex min-h-[32px] items-center gap-2.5 text-[14px] ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}
      style={{
        color: disabled ? "var(--p-muted)" : (tone ?? "var(--p-ink)"),
      }}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 shrink-0"
        style={checkboxStyle}
      />
      <span>{children}</span>
    </label>
  );
}

function ListSkeleton() {
  return (
    <div className="pg-panel" aria-busy="true" aria-label="Loading status pages">
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          className="flex flex-col gap-3 border-t p-5 first:border-t-0 lg:flex-row lg:items-center lg:justify-between"
          style={lineBorder}
        >
          <div className="space-y-2.5">
            <div className="pg-skeleton h-4 w-48" />
            <div className="pg-skeleton h-3.5 w-64" />
            <div className="flex gap-2">
              <div className="pg-skeleton h-5 w-24" />
              <div className="pg-skeleton h-5 w-28" />
              <div className="pg-skeleton h-5 w-20" />
            </div>
          </div>
          <div className="flex gap-2">
            <div className="pg-skeleton h-9 w-24" />
            <div className="pg-skeleton h-9 w-24" />
            <div className="pg-skeleton h-9 w-32" />
          </div>
        </div>
      ))}
    </div>
  );
}

type WindowState = "active" | "scheduled" | "finished";

function windowState(mw: MaintenanceItem, nowMs: number): WindowState {
  const startMs = new Date(mw.starts_at).getTime();
  const endMs = new Date(mw.ends_at).getTime();
  if (nowMs >= startMs && nowMs <= endMs) return "active";
  if (nowMs < startMs) return "scheduled";
  return "finished";
}

function WindowStatePill({ state }: { state: WindowState }) {
  const style =
    state === "active"
      ? {
          color: "var(--st-info)",
          borderColor: "var(--st-info-line)",
          backgroundColor: "var(--st-info-bg)",
        }
      : state === "scheduled"
        ? { color: "var(--p-ink)", borderColor: "var(--p-line-strong)" }
        : { color: "var(--p-muted)", borderColor: "var(--p-line)" };
  return (
    <span className="pg-chip" style={style}>
      {state === "active" && (
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 rounded-full"
          style={{ backgroundColor: "var(--st-info)" }}
        />
      )}
      {state === "active"
        ? "Active"
        : state === "scheduled"
          ? "Scheduled"
          : "Finished"}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

/** Status pages and maintenance windows: `/status-pages` and `/maintenance` (the old
 * `/status-pages#maintenance` link still opens maintenance). */
export function StatusPagesPage({ view }: { view?: Tab }) {
  const location = useLocation();
  const navigate = useNavigate();
  const tab: Tab = view ?? (location.hash === "#maintenance" ? "maintenance" : "pages");
  const tabRefs = useRef<Record<Tab, HTMLButtonElement | null>>({
    pages: null,
    maintenance: null,
  });

  const [pages, setPages] = useState<StatusPageItem[]>([]);
  const [pagesLoaded, setPagesLoaded] = useState(false);
  const [pagesErr, setPagesErr] = useState<string | null>(null);
  const [monitors, setMonitors] = useState<MonitorItem[]>([]);
  const [monitorGroups, setMonitorGroups] = useState<MonitorGroupItem[]>([]);
  const [maintenances, setMaintenances] = useState<MaintenanceItem[]>([]);
  const [mwLoaded, setMwLoaded] = useState(false);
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
  const [createMonitors, setCreateMonitors] = useState<Record<string, string>>(
    {},
  );
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Active panel state (only one open at a time for clarity)
  const [structurePage, setStructurePage] = useState<StatusPageItem | null>(
    null,
  );
  const [sections, setSections] = useState<DraftSection[]>([]);
  const [structureBaseline, setStructureBaseline] = useState("");
  const [structureLoading, setStructureLoading] = useState(false);
  const [structureSaving, setStructureSaving] = useState(false);
  const [structureErr, setStructureErr] = useState<string | null>(null);
  const [structureSaved, setStructureSaved] = useState(false);

  // Custom domain ownership check (DNS TXT record)
  const [verifyingDomainId, setVerifyingDomainId] = useState<string | null>(null);
  const [verifyDomainErr, setVerifyDomainErr] = useState<{ id: string; message: string } | null>(
    null,
  );

  // Design / theme / domain customization panel state
  const [editingPage, setEditingPage] = useState<StatusPageItem | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [editDomain, setEditDomain] = useState("");
  const [editTheme, setEditTheme] = useState("forest");
  const [editLayoutTheme, setEditLayoutTheme] = useState<LayoutId>("classic");
  const [editBarStyle, setEditBarStyle] = useState<BarStyleId>("bars");
  const [editBarDays, setEditBarDays] = useState(90);
  const [editSecCollapsible, setEditSecCollapsible] = useState(true);
  const [editSecCollapsed, setEditSecCollapsed] = useState(false);
  const [editAccent, setEditAccent] = useState("");
  const [editLogo, setEditLogo] = useState("");
  const [editFavicon, setEditFavicon] = useState("");
  const [editFooter, setEditFooter] = useState("");
  const [editCss, setEditCss] = useState("");
  const [editHidePowered, setEditHidePowered] = useState(false);
  const [editPublished, setEditPublished] = useState(true);
  const [editPassword, setEditPassword] = useState("");
  const [editClearPassword, setEditClearPassword] = useState(false);
  const [editPrecision, setEditPrecision] = useState(2);
  const [editErr, setEditErr] = useState<string | null>(null);
  const [editSaved, setEditSaved] = useState(false);
  const [editSaving, setEditSaving] = useState(false);

  // Subscribers panel state
  const [subsPage, setSubsPage] = useState<StatusPageItem | null>(null);
  const [embedPage, setEmbedPage] = useState<StatusPageItem | null>(null);
  const [subs, setSubs] = useState<SubscriberItem[]>([]);
  const [subsLoading, setSubsLoading] = useState(false);
  const [subsErr, setSubsErr] = useState<string | null>(null);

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
  const [mwSaving, setMwSaving] = useState(false);
  const [mwNotice, setMwNotice] = useState<string | null>(null);

  // Confirmation dialog for destructive actions
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmErr, setConfirmErr] = useState<string | null>(null);

  const load = () => {
    api<StatusPageItem[]>("/api/v1/status-pages")
      .then((list) => {
        setPages(list);
        setPagesErr(null);
      })
      .catch((err) =>
        setPagesErr(errText(err, "Could not load status pages")),
      )
      .finally(() => setPagesLoaded(true));
    api<MonitorItem[]>("/api/v1/monitors").then(setMonitors).catch(() => {});
    api<MonitorGroupItem[]>("/api/v1/groups")
      .then(setMonitorGroups)
      .catch(() => {});
    api<MaintenanceItem[]>("/api/v1/maintenance")
      .then(setMaintenances)
      .catch(() => {})
      .finally(() => setMwLoaded(true));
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

  const groupNameById = Object.fromEntries(
    monitorGroups.map((g) => [g.id, g.name]),
  );
  const monitorById = Object.fromEntries(monitors.map((m) => [m.id, m]));
  const pageById = Object.fromEntries(pages.map((p) => [p.id, p]));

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

  const closeCreate = () => {
    setCreateOpen(false);
    setError(null);
    newPageBtnRef.current?.focus();
  };

  const handleCreate = async (e: React.FormEvent) => {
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

  // --- Structure & Monitors Editor ---
  const closePanels = () => {
    setStructurePage(null);
    setEditingPage(null);
    setSubsPage(null);
    setEmbedPage(null);
  };

  const openStructure = async (p: StatusPageItem) => {
    if (structurePage?.id === p.id) {
      setStructurePage(null);
      return;
    }
    setEditingPage(null);
    setSubsPage(null);
    setEmbedPage(null);
    setStructurePage(p);
    setStructureErr(null);
    setStructureSaved(false);
    setStructureLoading(true);
    try {
      const res = await api<StatusPageStructureResponse>(
        `/api/v1/status-pages/${p.id}/structure`,
      );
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
      setStructureBaseline(JSON.stringify(sections));
      setStructureSaved(true);
      load();
    } catch (err) {
      setStructureErr(errText(err, "Failed to save structure"));
    } finally {
      setStructureSaving(false);
    }
  };

  // --- Design, Themes & Domain Editor ---
  const openEditor = (p: StatusPageItem) => {
    if (editingPage?.id === p.id) {
      setEditingPage(null);
      return;
    }
    setStructurePage(null);
    setSubsPage(null);
    setEmbedPage(null);
    setEditingPage(p);
    setEditTitle(p.title);
    setEditDesc(p.description ?? "");
    setEditDomain(p.custom_domain ?? "");
    setEditTheme(p.theme || "forest");
    setEditLayoutTheme((p.layout_theme as LayoutId) || "classic");
    setEditBarStyle((p.bar_style as BarStyleId) || "bars");
    setEditBarDays(p.bar_days ?? 90);
    setEditSecCollapsible(p.sections_collapsible_default ?? true);
    setEditSecCollapsed(p.sections_collapsed_default ?? false);
    setEditAccent(p.accent_color ?? "");
    setEditLogo(p.logo_url ?? "");
    setEditFavicon(p.favicon_url ?? "");
    setEditFooter(p.footer_text ?? "");
    setEditCss(p.custom_css ?? "");
    setEditHidePowered(p.hide_powered_by);
    setEditPublished(p.published);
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
    setEditSaving(true);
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
            published: editPublished,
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
      const list = await api<SubscriberItem[]>(
        `/api/v1/status-pages/${p.id}/subscribers`,
      );
      setSubs(list);
    } catch (err) {
      setSubs([]);
      setSubsErr(errText(err, "Could not load subscribers"));
    } finally {
      setSubsLoading(false);
    }
  };

  const handleDeleteSubscriber = async (subId: string) => {
    if (!subsPage) return;
    await api(`/api/v1/status-pages/${subsPage.id}/subscribers/${subId}`, {
      method: "DELETE",
    });
    setSubs((prev) => prev.filter((s) => s.id !== subId));
  };

  const handleVerifyDomain = async (p: StatusPageItem) => {
    setVerifyDomainErr(null);
    setVerifyingDomainId(p.id);
    try {
      const updated = await api<StatusPageItem>(
        `/api/v1/status-pages/${p.id}/verify-domain`,
        { method: "POST" },
      );
      setPages((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
      setEditingPage((cur) => (cur?.id === updated.id ? updated : cur));
    } catch (err) {
      setVerifyDomainErr({
        id: p.id,
        message: errText(err, "Could not verify the domain"),
      });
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

  const handleCreateMaintenance = async (e: React.FormEvent) => {
    e.preventDefault();
    setMwErr(null);
    setMwNotice(null);
    if (new Date(mwEnd).getTime() <= new Date(mwStart).getTime()) {
      setMwErr("The end time must be after the start time.");
      return;
    }
    setMwSaving(true);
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
      setMwNotice(`Scheduled ${mwTitle}.`);
      setMwTitle("");
      setMwDesc("");
      setMwMonitors([]);
      load();
    } catch (err) {
      setMwErr(errText(err, "Failed to schedule maintenance"));
    } finally {
      setMwSaving(false);
    }
  };

  const handleDeleteMaintenance = async (id: string) => {
    await api(`/api/v1/maintenance/${id}`, { method: "DELETE" });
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
  const stateRank: Record<WindowState, number> = {
    active: 0,
    scheduled: 1,
    finished: 2,
  };
  const sortedWindows = maintenances
    .map((mw) => ({ mw, state: windowState(mw, nowMs) }))
    .sort((a, b) => {
      if (a.state !== b.state) return stateRank[a.state] - stateRank[b.state];
      const ta = new Date(a.mw.starts_at).getTime();
      const tb = new Date(b.mw.starts_at).getTime();
      return a.state === "finished" ? tb - ta : ta - tb;
    });
  const activeWindowCount = sortedWindows.filter(
    (w) => w.state !== "finished",
  ).length;

  /* ---------------- render helpers ---------------- */

  const panelHeader = (
    heading: string,
    sub: ReactNode,
    closeLabel: string,
    onClose: () => void,
  ) => (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h3 className="pg-section-title text-[17px]">{heading}</h3>
        <p className="mt-1 text-[14px]" style={muted}>
          {sub}
        </p>
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label={closeLabel}
        className="pg-icon-btn -mr-1 shrink-0"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );

  const stickyBar = (children: ReactNode) => (
    <div
      className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 sm:-mx-6 sm:px-6"
      style={{ ...lineBorder, backgroundColor: "var(--p-surface)" }}
    >
      {children}
    </div>
  );

  const renderCreateForm = () => (
    <form
      id="sp-create"
      onSubmit={handleCreate}
      aria-labelledby="sp-create-title"
      className="pg-panel px-4 pt-5 sm:px-6 sm:pt-6"
    >
      <div className="mb-6 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="sp-create-title" className="pg-section-title text-[18px]">
            New status page
          </h2>
          <p className="mt-1 text-[14px]" style={muted}>
            Pick a URL, a look and the monitors to show. Everything can be
            changed later.
          </p>
        </div>
        <button
          type="button"
          onClick={closeCreate}
          aria-label="Close new status page form"
          className="pg-icon-btn -mr-1 shrink-0"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="space-y-6 pb-6">
        <FormSection title="Basics">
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
              <p
                id="sp-slug-hint"
                className="mt-1.5 break-all font-mono text-[13px]"
                style={muted}
              >
                Public URL: /status/{slug || "your-slug"}
              </p>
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
              <p id="sp-domain-hint" className="mt-1.5 text-[13px]" style={muted}>
                Point a CNAME record for this hostname at your Uptime server. After
                creating the page, add the DNS TXT record it shows to verify you own
                the domain.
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
              <p id="sp-password-hint" className="mt-1.5 text-[13px]" style={muted}>
                Leave empty for a public page.
              </p>
            </div>
          </div>
        </FormSection>

        <FormSection title="Appearance">
          <AppearancePickers
            idPrefix="sp"
            layout={layoutTheme}
            onLayout={setLayoutTheme}
            palette={theme}
            onPalette={setTheme}
            barStyle={barStyle}
            onBarStyle={setBarStyle}
          />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <RangeAndPrecisionFields
              idPrefix="sp"
              barDays={barDays}
              onBarDays={setBarDays}
              precision={createPrecision}
              onPrecision={setCreatePrecision}
            />
          </div>
        </FormSection>

        {monitors.length > 0 && (
          <FormSection
            title="Monitors and categories"
            description="Tick the monitors to show and name the category each one appears under."
          >
            <div className="flex items-center justify-between gap-3">
              <span className="font-mono text-[13px] tabular-nums" style={muted}>
                {Object.keys(createMonitors).length} of {monitors.length}{" "}
                selected
              </span>
            </div>
            <ul className="grid grid-cols-1 gap-2 md:grid-cols-2">
              {monitors.map((m) => {
                const active = m.id in createMonitors;
                return (
                  <li
                    key={m.id}
                    className="flex min-h-[48px] flex-wrap items-center justify-between gap-2 rounded-[4px] border px-3 py-1.5"
                    style={{
                      borderColor: active
                        ? "var(--p-line-strong)"
                        : "var(--p-line)",
                      backgroundColor: active
                        ? "var(--p-active)"
                        : "var(--p-bg)",
                    }}
                  >
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-1.5 text-[14px]">
                      <input
                        type="checkbox"
                        checked={active}
                        onChange={() => toggleCreateMonitor(m)}
                        className="h-4 w-4 shrink-0"
                        style={checkboxStyle}
                      />
                      <span
                        aria-hidden="true"
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: statusDotColor(m.status) }}
                      />
                      <span
                        className="truncate"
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
                        className="pg-input min-h-[36px] w-full py-1.5 text-[14px] sm:w-[170px]"
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          </FormSection>
        )}
      </div>

      {stickyBar(
        <>
          <div className="min-w-0 flex-1">
            {error && <InlineError>{error}</InlineError>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={closeCreate}
              className="pg-btn pg-btn--secondary"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="pg-btn pg-btn--primary"
            >
              <span>{creating ? "Creating..." : "Create status page"}</span>
              <ArrowGlyph />
            </button>
          </div>
        </>,
      )}
    </form>
  );

  const renderStructureEditor = (p: StatusPageItem) => (
    <form
      onSubmit={handleSaveStructure}
      aria-label={`Structure and categories for /status/${p.slug}`}
      className="space-y-5 px-4 pt-5 sm:px-6"
    >
      {panelHeader(
        "Structure and categories",
        <>
          Choose which monitors appear on{" "}
          <span className="font-mono text-[13px]">/status/{p.slug}</span>,
          group them into categories and set public names.
        </>,
        "Close structure editor",
        () => setStructurePage(null),
      )}

      {structureLoading ? (
        <div className="space-y-3 pb-6" aria-busy="true">
          {[0, 1].map((i) => (
            <div
              key={i}
              className="space-y-3 rounded-[6px] border p-4"
              style={lineBorder}
            >
              <div className="pg-skeleton h-10 w-full max-w-sm" />
              <div className="pg-skeleton h-9 w-full" />
              <div className="pg-skeleton h-9 w-full" />
            </div>
          ))}
        </div>
      ) : (
        <>
          <p className="font-mono text-[13px] tabular-nums" style={muted}>
            {sections.length} {sections.length === 1 ? "category" : "categories"}
            {" · "}
            {placedMonitorIds.size} of {monitors.length} monitors placed
          </p>

          <ol className="space-y-4">
            {sections.map((sec, secIdx) => {
              const secLabel = sec.name || `Category ${secIdx + 1}`;
              return (
                <li
                  key={sec.key}
                  className="rounded-[6px] border"
                  style={{
                    borderColor: "var(--p-line-strong)",
                    backgroundColor: "var(--p-bg)",
                  }}
                >
                  <div className="flex flex-col gap-3 p-4 md:flex-row md:items-end">
                    <div className="min-w-0 flex-1">
                      <label
                        htmlFor={`sec-name-${sec.key}`}
                        className="pg-label"
                      >
                        Category {secIdx + 1} name
                      </label>
                      <input
                        id={`sec-name-${sec.key}`}
                        type="text"
                        required
                        value={sec.name}
                        onChange={(e) =>
                          updateSection(secIdx, { name: e.target.value })
                        }
                        placeholder="Web and API"
                        className="pg-input"
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1 md:justify-start">
                      <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                        <CheckboxRow
                          checked={sec.collapsible}
                          onChange={(v) =>
                            updateSection(secIdx, {
                              collapsible: v,
                              collapsed_by_default: v
                                ? sec.collapsed_by_default
                                : false,
                            })
                          }
                        >
                          Collapsible
                        </CheckboxRow>
                        <CheckboxRow
                          checked={sec.collapsed_by_default}
                          disabled={!sec.collapsible}
                          onChange={(v) =>
                            updateSection(secIdx, { collapsed_by_default: v })
                          }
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

                  <div className="border-t" style={lineBorder}>
                    {sec.monitors.length === 0 ? (
                      <p className="px-4 py-4 text-[14px]" style={muted}>
                        No monitors in this category yet. Add one below.
                      </p>
                    ) : (
                      <>
                        <div
                          aria-hidden="true"
                          className="hidden gap-3 px-4 pt-3 text-[13px] md:grid md:grid-cols-[minmax(0,1fr)_220px_160px_132px]"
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
                              <li
                                key={entry.monitor_id}
                                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-t px-4 py-3 first:border-t-0 md:grid-cols-[minmax(0,1fr)_220px_160px_132px] md:gap-3"
                                style={lineBorder}
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <span
                                    aria-hidden="true"
                                    className="h-2 w-2 shrink-0 rounded-full"
                                    style={{
                                      backgroundColor: statusDotColor(m?.status),
                                    }}
                                  />
                                  <span className="min-w-0 truncate text-[14px] font-medium">
                                    {name}
                                  </span>
                                  {m && (
                                    <span className="pg-chip hidden sm:inline-flex">
                                      {m.monitor_type}
                                    </span>
                                  )}
                                </div>
                                <input
                                  type="text"
                                  aria-label={`Public name for ${name}`}
                                  value={entry.display_name}
                                  onChange={(e) =>
                                    updateMonitorDisplayName(
                                      secIdx,
                                      monIdx,
                                      e.target.value,
                                    )
                                  }
                                  placeholder={name}
                                  className="pg-input col-span-2 min-h-[40px] py-2 text-[14px] md:col-span-1"
                                />
                                {sections.length > 1 ? (
                                  <select
                                    aria-label={`Category for ${name}`}
                                    value={secIdx}
                                    onChange={(e) =>
                                      moveMonitorToSection(
                                        secIdx,
                                        monIdx,
                                        Number(e.target.value),
                                      )
                                    }
                                    className="pg-select col-span-2 min-h-[40px] py-2 text-[14px] md:col-span-1"
                                  >
                                    {sections.map((targetSec, tIdx) => (
                                      <option key={targetSec.key} value={tIdx}>
                                        {targetSec.name || `Category ${tIdx + 1}`}
                                      </option>
                                    ))}
                                  </select>
                                ) : (
                                  <span className="hidden md:block" />
                                )}
                                <div className="col-start-2 row-start-1 flex items-center gap-1 md:col-start-auto md:row-start-auto md:justify-end">
                                  <button
                                    type="button"
                                    disabled={monIdx === 0}
                                    onClick={() =>
                                      moveMonitorInSection(secIdx, monIdx, -1)
                                    }
                                    aria-label={`Move ${name} up`}
                                    className="pg-icon-btn disabled:opacity-35"
                                  >
                                    <ArrowUp className="h-4 w-4" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={monIdx === sec.monitors.length - 1}
                                    onClick={() =>
                                      moveMonitorInSection(secIdx, monIdx, 1)
                                    }
                                    aria-label={`Move ${name} down`}
                                    className="pg-icon-btn disabled:opacity-35"
                                  >
                                    <ArrowDown className="h-4 w-4" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      removeMonitorFromSection(secIdx, monIdx)
                                    }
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
                  </div>

                  <div
                    className="flex flex-col gap-2 border-t px-4 py-3 sm:flex-row sm:items-center"
                    style={lineBorder}
                  >
                    <label
                      htmlFor={`sec-add-${sec.key}`}
                      className="shrink-0 text-[13px] font-medium"
                      style={muted}
                    >
                      Add monitor
                    </label>
                    <select
                      id={`sec-add-${sec.key}`}
                      value=""
                      onChange={(e) =>
                        addMonitorToSection(secIdx, e.target.value)
                      }
                      disabled={unplacedMonitors.length === 0}
                      className="pg-select min-h-[40px] py-2 text-[14px] sm:max-w-[320px]"
                    >
                      <option value="">
                        {unplacedMonitors.length === 0
                          ? "Every monitor is placed"
                          : `Choose a monitor (${unplacedMonitors.length} available)`}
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
            <p className="text-[14px]" style={muted}>
              This page has no categories. Add one to start placing monitors.
            </p>
          )}

          <button
            type="button"
            onClick={addSection}
            className="pg-btn pg-btn--secondary"
          >
            <Plus className="h-4 w-4" />
            <span>Add category</span>
          </button>
        </>
      )}

      {stickyBar(
        <>
          <div className="min-w-0 flex-1 text-[14px]">
            {structureErr ? (
              <InlineError>{structureErr}</InlineError>
            ) : structureDirty ? (
              <span
                className="inline-flex items-center gap-2"
                style={{ color: "var(--st-warn)" }}
              >
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: "var(--st-warn)" }}
                />
                Unsaved changes
              </span>
            ) : structureSaved ? (
              <span role="status" style={{ color: "var(--st-up)" }}>
                Categories and monitors saved.
              </span>
            ) : (
              <span style={muted}>No changes yet.</span>
            )}
          </div>
          <button
            type="submit"
            disabled={structureSaving || structureLoading}
            className="pg-btn pg-btn--primary"
          >
            <span>{structureSaving ? "Saving..." : "Save structure"}</span>
            <ArrowGlyph />
          </button>
        </>,
      )}
    </form>
  );

  const accentPreview = /^#[0-9a-f]{3,8}$/i.test(editAccent.trim())
    ? editAccent.trim()
    : null;

  const renderThemeEditor = (p: StatusPageItem) => (
    <form
      onSubmit={handleSaveEdit}
      aria-label={`Theme and settings for /status/${p.slug}`}
      className="space-y-6 px-4 pt-5 sm:px-6"
    >
      {panelHeader(
        "Theme and settings",
        <>
          Look, details, branding and access for{" "}
          <span className="font-mono text-[13px]">/status/{p.slug}</span>.
        </>,
        "Close theme and settings",
        () => setEditingPage(null),
      )}

      <FormSection title="Appearance">
        <AppearancePickers
          idPrefix="ed"
          layout={editLayoutTheme}
          onLayout={setEditLayoutTheme}
          palette={editTheme}
          onPalette={setEditTheme}
          barStyle={editBarStyle}
          onBarStyle={setEditBarStyle}
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <RangeAndPrecisionFields
            idPrefix="ed"
            barDays={editBarDays}
            onBarDays={setEditBarDays}
            precision={editPrecision}
            onPrecision={setEditPrecision}
          />
        </div>
      </FormSection>

      <FormSection title="Page details">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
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
              aria-describedby="ed-domain-hint"
              className="pg-input font-mono"
            />
            <p id="ed-domain-hint" className="mt-1.5 text-[13px]" style={muted}>
              Point a CNAME record for this hostname at your Uptime server.
              Leave empty to use /status/{p.slug} only. A new domain must be
              verified with a DNS TXT record before it serves the page.
            </p>
          </div>
          <div className="md:col-span-2">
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
          <div className="md:col-span-2">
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
        </div>
      </FormSection>

      <FormSection title="Branding">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <label htmlFor="ed-accent" className="pg-label">
              Accent color override (optional)
            </label>
            <div className="relative">
              <input
                id="ed-accent"
                type="text"
                value={editAccent}
                onChange={(e) => setEditAccent(e.target.value)}
                placeholder="#c6f19d"
                className="pg-input pr-10 font-mono"
              />
              {accentPreview && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 rounded-[3px] border"
                  style={{
                    backgroundColor: accentPreview,
                    borderColor: "var(--p-line-strong)",
                  }}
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
              value={editLogo}
              onChange={(e) => setEditLogo(e.target.value)}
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
              value={editFavicon}
              onChange={(e) => setEditFavicon(e.target.value)}
              placeholder="https://example.com/favicon.png"
              className="pg-input"
            />
          </div>
          <div className="md:col-span-3">
            <label htmlFor="ed-css" className="pg-label">
              Custom CSS (optional)
            </label>
            <textarea
              id="ed-css"
              rows={4}
              value={editCss}
              onChange={(e) => setEditCss(e.target.value)}
              placeholder="header { border-bottom-width: 2px; }"
              className="pg-textarea font-mono text-[13px]"
            />
          </div>
        </div>
        <CheckboxRow checked={editHidePowered} onChange={setEditHidePowered}>
          Hide the &ldquo;Powered by Uptime&rdquo; credit
        </CheckboxRow>
      </FormSection>

      <FormSection
        title="Category defaults"
        description="Applied to categories you add from now on."
      >
        <div className="flex flex-wrap gap-x-6 gap-y-1">
          <CheckboxRow
            checked={editSecCollapsible}
            onChange={setEditSecCollapsible}
          >
            New categories are collapsible
          </CheckboxRow>
          <CheckboxRow checked={editSecCollapsed} onChange={setEditSecCollapsed}>
            Start new categories collapsed
          </CheckboxRow>
        </div>
      </FormSection>

      <FormSection
        title="Access"
        description={
          !editPublished
            ? "Unpublished: visitors see a not found page until you publish it."
            : p.password_protected
              ? "Visitors need a password to see this page."
              : "Anyone with the link can see this page."
        }
      >
        <CheckboxRow checked={editPublished} onChange={setEditPublished}>
          Published
        </CheckboxRow>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="ed-password" className="pg-label">
              {p.password_protected
                ? "Replace access password"
                : "Set access password"}
            </label>
            <input
              id="ed-password"
              type="password"
              value={editPassword}
              onChange={(e) => {
                setEditPassword(e.target.value);
                if (e.target.value) setEditClearPassword(false);
              }}
              aria-describedby="ed-password-hint"
              className="pg-input"
            />
            <p id="ed-password-hint" className="mt-1.5 text-[13px]" style={muted}>
              {p.password_protected
                ? "Leave blank to keep the current password."
                : "At least 4 characters. Stored as an Argon2id hash."}
            </p>
          </div>
        </div>
        {p.password_protected && (
          <CheckboxRow
            checked={editClearPassword}
            onChange={(v) => {
              setEditClearPassword(v);
              if (v) setEditPassword("");
            }}
            tone="var(--st-warn)"
          >
            Remove password protection
          </CheckboxRow>
        )}
      </FormSection>

      {stickyBar(
        <>
          <div className="min-w-0 flex-1 text-[14px]">
            {editErr ? (
              <InlineError>{editErr}</InlineError>
            ) : editSaved ? (
              <span role="status" style={{ color: "var(--st-up)" }}>
                Theme and settings saved.
              </span>
            ) : null}
          </div>
          <button
            type="submit"
            disabled={editSaving}
            className="pg-btn pg-btn--primary"
          >
            <span>{editSaving ? "Saving..." : "Save theme and settings"}</span>
            <ArrowGlyph />
          </button>
        </>,
      )}
    </form>
  );

  const renderSubscribers = (p: StatusPageItem) => (
    <section
      aria-label={`Subscribers for /status/${p.slug}`}
      className="space-y-4 px-4 py-5 sm:px-6"
    >
      {panelHeader(
        subsLoading ? "Subscribers" : `Subscribers (${subs.length})`,
        "Email and HMAC-signed webhook subscribers get incident updates, resolutions and maintenance notices.",
        "Close subscribers",
        () => setSubsPage(null),
      )}
      {subsLoading ? (
        <div className="space-y-2" aria-busy="true">
          <div className="pg-skeleton h-10 w-full" />
          <div className="pg-skeleton h-10 w-full" />
        </div>
      ) : subsErr ? (
        <InlineError>{subsErr}</InlineError>
      ) : subs.length === 0 ? (
        <div className="rounded-[6px] border" style={lineBorder}>
          <EmptyState icon={Mail} title="No subscribers yet">
            Visitors can subscribe by email or webhook from the public page.
          </EmptyState>
        </div>
      ) : (
        <ul className="rounded-[6px] border" style={lineBorder}>
          {subs.map((s) => {
            const target =
              s.subscriber_type === "webhook"
                ? s.webhook_url || "Webhook"
                : s.email || "Email";
            return (
              <li
                key={s.id}
                className="flex items-center justify-between gap-3 border-t px-4 py-3 first:border-t-0"
                style={lineBorder}
              >
                <div className="min-w-0">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="pg-chip">{s.subscriber_type}</span>
                    <span className="truncate font-mono text-[14px]">
                      {target}
                    </span>
                  </div>
                  <div className="mt-1 text-[13px]" style={muted}>
                    Subscribed {formatWhen(s.created_at)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    askConfirm({
                      title: "Remove subscriber?",
                      body: (
                        <>
                          <span className="font-mono">{target}</span> stops
                          getting updates from /status/{p.slug}.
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
    const summaryUrl = domain
      ? `${base}/summary.json`
      : `${base}/status/${p.slug}/summary.json`;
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
      <section
        aria-label={`Embed and feeds for /status/${p.slug}`}
        className="space-y-4 px-4 py-5 sm:px-6"
      >
        {panelHeader(
          "Embed and feeds",
          <>
            Put the live status badge in a README or help center, or read the page from tools.
            {domain && (
              <>
                {" "}
                Links use the custom domain{" "}
                <span className="font-mono">{domain}</span>.
              </>
            )}
          </>,
          "Close embed and feeds",
          () => setEmbedPage(null),
        )}
        {unavailable ? (
          <p
            className="rounded-[4px] border px-3 py-2.5 text-[14px]"
            style={{
              borderColor: "var(--st-warn-line)",
              backgroundColor: "var(--st-warn-bg)",
              color: "var(--p-ink)",
            }}
          >
            {unavailable}
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <span className="pg-label mb-0">Preview</span>
            <img
              src={`/status/${p.slug}/badge.svg`}
              alt={`Status badge for ${p.title}`}
              className="h-5"
            />
          </div>
        )}
        <div className="grid gap-4 lg:grid-cols-2">
          <SnippetField id={`${idBase}-md`} label="Markdown" value={markdown} />
          <SnippetField id={`${idBase}-html`} label="HTML" value={html} />
        </div>
        <div className="grid gap-4 lg:grid-cols-3">
          <SnippetField id={`${idBase}-badge`} label="Badge image URL" value={badgeUrl} />
          <SnippetField id={`${idBase}-json`} label="JSON summary URL" value={summaryUrl} />
          <SnippetField id={`${idBase}-rss`} label="RSS feed URL" value={rssUrl} />
        </div>
      </section>
    );
  };

  /** The TXT record to publish and a Verify button, for a custom domain not yet verified. */
  const renderDomainVerification = (p: StatusPageItem) => {
    const busy = verifyingDomainId === p.id;
    const error = verifyDomainErr?.id === p.id ? verifyDomainErr.message : null;
    const idBase = `domain-${p.id}`;
    return (
      <div
        className="space-y-3 rounded-[4px] border px-3 py-3"
        style={{
          borderColor: "var(--st-warn-line)",
          backgroundColor: "var(--st-warn-bg)",
          color: "var(--p-ink)",
        }}
      >
        <p className="text-[14px]">
          <span className="font-mono">{p.custom_domain}</span> does not show this
          page until you prove you own it. Add this TXT record at your DNS provider,
          then verify. Visitors can use {`/status/${p.slug}`} meanwhile.
        </p>
        {p.custom_domain_record_name && p.custom_domain_record_value && (
          <div className="grid gap-3 lg:grid-cols-2">
            <SnippetField
              id={`${idBase}-name`}
              label="TXT record name"
              value={p.custom_domain_record_name}
            />
            <SnippetField
              id={`${idBase}-value`}
              label="TXT record value"
              value={p.custom_domain_record_value}
            />
          </div>
        )}
        <button
          type="button"
          onClick={() => handleVerifyDomain(p)}
          disabled={busy}
          aria-label={`Verify ${p.custom_domain}`}
          className="pg-btn pg-btn--secondary pg-btn--compact"
        >
          <RotateCw aria-hidden="true" className={`h-3.5 w-3.5${busy ? " animate-spin" : ""}`} />
          <span>{busy ? "Checking DNS…" : "Verify domain"}</span>
        </button>
        {error && <InlineError>{error}</InlineError>}
      </div>
    );
  };

  const renderPageRow = (p: StatusPageItem) => {
    const paletteMeta =
      COLOR_THEMES.find((c) => c.id === p.theme) ?? COLOR_THEMES[0];
    const layoutMeta =
      LAYOUT_THEMES.find((l) => l.id === p.layout_theme) ?? LAYOUT_THEMES[0];
    const barMeta =
      BAR_STYLES.find((b) => b.id === p.bar_style) ?? BAR_STYLES[0];
    const structureOpen = structurePage?.id === p.id;
    const editorOpen = editingPage?.id === p.id;
    const subsOpen = subsPage?.id === p.id;
    const embedOpen = embedPage?.id === p.id;
    const expanded = structureOpen || editorOpen || subsOpen || embedOpen;
    const panelId = `sp-panel-${p.id}`;
    const pathLabel = `/status/${p.slug}`;
    const locked = p.password_protected;
    const domainVerified = Boolean(p.custom_domain && p.custom_domain_verified_at);
    const activeBtn = {
      borderColor: "var(--p-accent)",
      color: "var(--p-accent)",
    };

    return (
      <li
        key={p.id}
        className="border-t first:border-t-0"
        style={lineBorder}
      >
        <div
          className="flex flex-col gap-4 p-4 sm:px-6 sm:py-5 xl:flex-row xl:items-center xl:justify-between"
          style={
            expanded ? { backgroundColor: "var(--p-hover)" } : undefined
          }
        >
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <h3 className="text-[16px] font-medium leading-snug">
                {p.title}
              </h3>
              <span
                className="pg-chip"
                style={p.published ? { color: "var(--p-ink)" } : undefined}
              >
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full"
                  style={{
                    backgroundColor: p.published
                      ? "var(--st-up)"
                      : "var(--p-muted)",
                  }}
                />
                {p.published ? "Published" : "Draft"}
              </span>
              {locked && (
                <span className="pg-chip" style={{ color: "var(--st-warn)" }}>
                  <Lock aria-hidden="true" className="h-3 w-3" />
                  Password protected
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <a
                href={pathLabel}
                target="_blank"
                rel="noreferrer"
                className="pg-link inline-flex min-w-0 items-center gap-1.5 break-all font-mono text-[13px]"
              >
                <span>{pathLabel}</span>
                <ExternalLink aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                <span className="sr-only">(opens in a new tab)</span>
              </a>
              {p.custom_domain &&
                (domainVerified ? (
                  <span className="inline-flex min-w-0 flex-wrap items-center gap-2">
                    <a
                      href={`https://${p.custom_domain}/`}
                      target="_blank"
                      rel="noreferrer"
                      className="pg-link inline-flex min-w-0 items-center gap-1.5 break-all font-mono text-[13px]"
                    >
                      <Globe aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                      <span className="sr-only">Custom domain:</span>
                      <span>{p.custom_domain}</span>
                      <span className="sr-only">(opens in a new tab)</span>
                    </a>
                    <span className="pg-chip" style={{ color: "var(--st-up)" }}>
                      Verified
                    </span>
                  </span>
                ) : (
                  <span
                    className="inline-flex min-w-0 items-center gap-1.5 break-all font-mono text-[13px]"
                    style={muted}
                  >
                    <Globe aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                    <span className="sr-only">Custom domain:</span>
                    <span>{p.custom_domain}</span>
                    <span className="pg-chip font-sans" style={{ color: "var(--st-warn)" }}>
                      Not verified
                    </span>
                  </span>
                ))}
            </div>
            {p.custom_domain && !domainVerified && renderDomainVerification(p)}
            {p.description && (
              <p className="line-clamp-2 text-[14px]" style={muted}>
                {p.description}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <span className="pg-chip">
                <Layers aria-hidden="true" className="h-3 w-3" />
                {layoutMeta.label} layout
              </span>
              <span className="pg-chip">
                <span
                  aria-hidden="true"
                  className="h-2.5 w-2.5 rounded-[2px] border"
                  style={{
                    backgroundColor: paletteMeta.bg,
                    borderColor: paletteMeta.accent,
                  }}
                />
                {paletteMeta.label}
              </span>
              <span className="pg-chip tabular-nums">
                {barMeta.label} · {p.bar_days ?? 90}d
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 xl:shrink-0">
            <Link
              to={pathLabel}
              className="pg-btn pg-btn--secondary pg-btn--compact max-sm:flex-1"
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
              onClick={() => openStructure(p)}
              aria-expanded={structureOpen}
              aria-controls={structureOpen ? panelId : undefined}
              aria-label={`Structure of ${pathLabel}`}
              className="pg-btn pg-btn--secondary pg-btn--compact max-sm:flex-1"
              style={structureOpen ? activeBtn : undefined}
            >
              <Layers aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Structure</span>
            </button>
            <button
              type="button"
              onClick={() => openEditor(p)}
              aria-expanded={editorOpen}
              aria-controls={editorOpen ? panelId : undefined}
              aria-label={`Theme & settings of ${pathLabel}`}
              className="pg-btn pg-btn--secondary pg-btn--compact max-sm:flex-1"
              style={editorOpen ? activeBtn : undefined}
            >
              <Palette aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Theme &amp; settings</span>
            </button>
            <Menu
              label={`More actions for ${pathLabel}`}
              triggerLabel={`More actions for ${pathLabel}`}
              triggerClassName="pg-icon-btn"
              triggerStyle={subsOpen || embedOpen ? activeBtn : undefined}
              align="end"
              items={[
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
                  onSelect: () =>
                    subsOpen ? setSubsPage(null) : openSubscribers(p),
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
                          {p.title} at{" "}
                          <span className="font-mono">{pathLabel}</span> stops
                          being available to visitors. This cannot be undone.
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
          <div id={panelId} className="border-t" style={lineBorder}>
            {structureOpen && renderStructureEditor(p)}
            {editorOpen && renderThemeEditor(editingPage ?? p)}
            {subsOpen && renderSubscribers(p)}
            {embedOpen && renderEmbed(p)}
          </div>
        )}
      </li>
    );
  };

  const renderPagesTab = () => (
    <div className="space-y-4">
      {notice && (
        <p
          role="status"
          className="flex items-center justify-between gap-3 text-[14px]"
          style={{ color: "var(--st-up)" }}
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss message"
            className="pg-icon-btn"
          >
            <X className="h-4 w-4" />
          </button>
        </p>
      )}

      {createOpen && renderCreateForm()}

      {!pagesLoaded ? (
        <ListSkeleton />
      ) : pagesErr && pages.length === 0 ? (
        <div className="pg-panel flex flex-wrap items-center justify-between gap-3 p-5">
          <InlineError>{pagesErr}</InlineError>
          <button
            type="button"
            onClick={load}
            className="pg-btn pg-btn--secondary pg-btn--compact"
          >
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
                <button
                  type="button"
                  onClick={() => setCreateOpen(true)}
                  className="pg-btn pg-btn--primary"
                >
                  <Plus aria-hidden="true" className="h-4 w-4" />
                  New status page
                </button>
              }
            >
              A status page shows your customers live availability for the
              monitors you choose, on its own URL or your domain.
            </EmptyState>
          </div>
        )
      ) : (
        <>
          {pagesErr && <InlineError>{pagesErr}</InlineError>}
          <ul className="pg-panel overflow-clip" aria-label="Status pages">
            {pages.map(renderPageRow)}
          </ul>
        </>
      )}
    </div>
  );

  const renderMaintenanceTab = () => (
    <div className="space-y-6">
      <form
        onSubmit={handleCreateMaintenance}
        aria-labelledby="mw-form-title"
        className="pg-panel space-y-5 p-4 sm:p-6"
      >
        <div>
          <h2 id="mw-form-title" className="pg-section-title text-[18px]">
            Schedule maintenance
          </h2>
          <p className="mt-1 text-[14px]" style={muted}>
            Suppresses incidents and alerts for the selected monitors during
            planned work, and announces the window on your status pages.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="md:col-span-2">
            <label htmlFor="mw-title" className="pg-label">
              Title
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
              Starts at <span className="font-normal" style={muted}>({LOCAL_TIME_ZONE})</span>
            </label>
            <input
              id="mw-start"
              type="datetime-local"
              required
              value={mwStart}
              onChange={(e) => setMwStart(e.target.value)}
              className="pg-input font-mono tabular-nums"
            />
          </div>
          <div>
            <label htmlFor="mw-end" className="pg-label">
              Ends at <span className="font-normal" style={muted}>({LOCAL_TIME_ZONE})</span>
            </label>
            <input
              id="mw-end"
              type="datetime-local"
              required
              value={mwEnd}
              onChange={(e) => setMwEnd(e.target.value)}
              className="pg-input font-mono tabular-nums"
            />
          </div>
          <div>
            <label htmlFor="mw-page" className="pg-label">
              Show on status page
            </label>
            <select
              id="mw-page"
              value={mwPageId}
              onChange={(e) => setMwPageId(e.target.value)}
              className="pg-select"
            >
              <option value="">All status pages</option>
              {pages.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title} (/status/{p.slug})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="mw-desc" className="pg-label">
              Notes for visitors and subscribers (optional)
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
        </div>

        {monitors.length > 0 && (
          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div id="mw-monitors-label" className="pg-label">
                Affected monitors
              </div>
              <div className="flex items-center gap-3">
                <span className="font-mono text-[13px] tabular-nums" style={muted}>
                  {mwMonitors.length === 0
                    ? mwPageId
                      ? "Monitors on this page"
                      : "All monitors"
                    : `${mwMonitors.length} of ${monitors.length}`}
                </span>
                {mwMonitors.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setMwMonitors([])}
                    className="pg-link text-[13px]"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
            <p id="mw-monitors-hint" className="mb-2.5 text-[13px]" style={muted}>
              {mwPageId
                ? "Leave all unselected to suppress the monitors shown on this status page."
                : "Leave all unselected to suppress every monitor in the organization."}
            </p>
            <div
              role="group"
              aria-labelledby="mw-monitors-label"
              aria-describedby="mw-monitors-hint"
              className="flex flex-wrap gap-2"
            >
              {monitors.map((m) => {
                const active = mwMonitors.includes(m.id);
                return (
                  <button
                    key={m.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleMwMonitor(m.id)}
                    className={`inline-flex min-h-[40px] items-center gap-2 rounded-[4px] border px-3 text-[14px] transition-colors ${
                      active
                        ? ""
                        : "hover:border-[color:var(--p-muted)] hover:text-[color:var(--p-ink)]"
                    }`}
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
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 rounded-full"
                      style={{
                        backgroundColor: active
                          ? "var(--st-info)"
                          : "var(--p-line-strong)",
                      }}
                    />
                    {m.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <CheckboxRow checked={mwNotify} onChange={setMwNotify}>
          Email status page subscribers about this window
        </CheckboxRow>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={mwSaving}
            className="pg-btn pg-btn--primary"
          >
            <span>{mwSaving ? "Scheduling..." : "Schedule maintenance"}</span>
            <ArrowGlyph />
          </button>
          {mwErr && <InlineError>{mwErr}</InlineError>}
          {!mwErr && mwNotice && (
            <span
              role="status"
              className="text-[14px]"
              style={{ color: "var(--st-up)" }}
            >
              {mwNotice}
            </span>
          )}
        </div>
      </form>

      <section aria-labelledby="mw-list-title" className="pg-panel overflow-hidden">
        <div
          className="flex flex-wrap items-baseline justify-between gap-2 border-b px-4 py-4 sm:px-6"
          style={lineBorder}
        >
          <h2 id="mw-list-title" className="pg-section-title text-[18px]">
            Maintenance windows
          </h2>
          {mwLoaded && maintenances.length > 0 && (
            <span className="font-mono text-[13px] tabular-nums" style={muted}>
              {activeWindowCount} upcoming or active · {maintenances.length}{" "}
              total
            </span>
          )}
        </div>
        {!mwLoaded ? (
          <div className="space-y-3 p-5" aria-busy="true">
            <div className="pg-skeleton h-4 w-56" />
            <div className="pg-skeleton h-3.5 w-80 max-w-full" />
            <div className="pg-skeleton h-4 w-48" />
          </div>
        ) : maintenances.length === 0 ? (
          <EmptyState icon={CalendarClock} title="No maintenance windows">
            Schedule one above to pause alerts during planned work and let
            visitors know ahead of time.
          </EmptyState>
        ) : (
          <ul>
            {sortedWindows.map(({ mw, state }) => {
              const page = mw.status_page_id
                ? pageById[mw.status_page_id]
                : undefined;
              return (
                <li
                  key={mw.id}
                  className="flex items-start justify-between gap-3 border-t px-4 py-4 first:border-t-0 sm:px-6"
                  style={lineBorder}
                >
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="text-[15px] font-medium"
                        style={
                          state === "finished" ? muted : undefined
                        }
                      >
                        {mw.title}
                      </span>
                      <WindowStatePill state={state} />
                    </div>
                    <div
                      className="font-mono text-[13px] tabular-nums"
                      style={muted}
                    >
                      {formatWhen(mw.starts_at)} to {formatWhen(mw.ends_at)}
                    </div>
                    {mw.description && (
                      <p className="text-[14px]" style={muted}>
                        {mw.description}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                      <span className="pg-chip">
                        {mw.monitor_ids.length === 0
                          ? "All monitors"
                          : `${mw.monitor_ids.length} monitor${mw.monitor_ids.length === 1 ? "" : "s"}`}
                      </span>
                      <span className="pg-chip">
                        {mw.status_page_id
                          ? page
                            ? `/status/${page.slug}`
                            : "One status page"
                          : "All status pages"}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      askConfirm({
                        title:
                          state === "finished"
                            ? "Delete maintenance window?"
                            : "Cancel maintenance window?",
                        body: (
                          <>
                            {mw.title} is removed from status pages
                            {state === "finished"
                              ? "."
                              : " and its monitors are no longer suppressed."}
                          </>
                        ),
                        actionLabel:
                          state === "finished"
                            ? "Delete window"
                            : "Cancel and delete",
                        run: () => handleDeleteMaintenance(mw.id),
                      })
                    }
                    aria-label={`Delete maintenance ${mw.title}`}
                    className="pg-icon-btn shrink-0"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );

  return (
    <div className="pg-enter space-y-6">
      <PageHeader
        title="Status pages"
        description="Public pages that show customers live availability, and maintenance windows that pause alerts during planned work."
        actions={
          tab === "pages" ? (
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
          ) : undefined
        }
      />

      <div
        role="tablist"
        aria-label="Status pages sections"
        className="pg-segmented"
        onKeyDown={onTabKey}
      >
        {(
          [
            ["pages", "Status pages", pagesLoaded ? pages.length : null],
            [
              "maintenance",
              "Maintenance",
              mwLoaded ? activeWindowCount : null,
            ],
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
              <span
                className="font-mono text-[12px] tabular-nums"
                style={muted}
              >
                {count}
              </span>
            )}
          </button>
        ))}
      </div>

      <div
        id={`sp-tabpanel-${tab}`}
        role="tabpanel"
        aria-labelledby={`sp-tab-${tab}`}
      >
        {tab === "pages" ? renderPagesTab() : renderMaintenanceTab()}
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
          <button
            type="button"
            onClick={runConfirm}
            disabled={confirmBusy}
            className="pg-btn pg-btn--danger"
          >
            {confirmBusy ? "Working..." : confirmReq?.actionLabel}
          </button>
        </div>
      </Dialog>
    </div>
  );
}
