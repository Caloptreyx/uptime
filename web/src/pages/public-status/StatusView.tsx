import { Bell, Braces, ChevronDown, Code, EyeOff, Image, Lock, Moon, Rss, Sun } from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useId, useState } from "react";
import { BrandMark } from "../../components/BrandMark";
import { CopyButton } from "../../components/CopyButton";
import { IncidentProgress, IncidentStops } from "../../components/IncidentStops";
import { Menu } from "../../components/Menu";
import { StatusBadge, StatusGlyph, StatusText, type UiState, uiState } from "../../components/StatusBadge";
import { UptimeBars } from "../../components/UptimeBars";
import type { PublicComponentItem, PublicSectionItem, PublicStatusPayload } from "../../lib/api";
import { formatClockUtc, formatDateTime, inkOn, plural } from "../../lib/format";
import { formatDuration, relativeTime } from "../../lib/time";
import { Subscribe } from "./Subscribe";
import {
  type LogEntry,
  type Maint,
  PUBLIC_LABEL,
  type PublicIncident,
  type Summary,
  buildDayLog,
  dayShort,
  deriveSummary,
  orderMaintenance,
  pageSections,
  quietLabel,
  sectionState,
  severityLabel,
  severityState,
  utcWindow,
} from "./summary";
import "../../styles/public-status.css";

type Layout = "classic" | "signal" | "flat" | "spark";

const LAYOUTS: Layout[] = ["classic", "signal", "flat", "spark"];

const MAINT_LABEL: Record<Maint["state"], string> = {
  live: "In progress",
  scheduled: "Scheduled",
  completed: "Completed",
};

/** One component's daily history in the page's bar style, range and precision. */
type History = (c: PublicComponentItem, height: number, variant?: "calendar") => ReactNode;

interface SectionView {
  sec: PublicSectionItem;
  key: string;
  state: UiState;
  collapsed: boolean;
  panelId: string;
  toggle: () => void;
}

interface ViewProps {
  data: PublicStatusPayload;
  uid: string;
  summary: Summary;
  sections: SectionView[];
  maintenance: Maint[];
  history: History;
  pct: (v: number | null) => string;
  title: ReactNode;
  actions: ReactNode;
  log: ReactNode;
  footer: ReactNode;
  subscribe: ReactNode;
  badge: ReactNode;
}

/** Time in UTC with the visitor's own reading in the tooltip. */
function Clock({ iso }: { iso: string }) {
  return (
    <time dateTime={iso} title={formatDateTime(iso)} className="pg-num">
      {formatClockUtc(iso)}
    </time>
  );
}

/** A long text cut to its first sentence, with a button for the rest. */
function Cause({ text, className = "" }: { text: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const first = text.length > 170 ? text.match(/^(.{20,220}?[.!?])(\s|$)/)?.[1] : undefined;
  const cut = first !== undefined && first.length < text.trim().length;
  return (
    <p className={`[overflow-wrap:anywhere] ${className}`}>
      {open || !cut ? text : first}{" "}
      {cut && (
        <button type="button" className="pg-link" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? "Show less" : "Read more"}
        </button>
      )}
    </p>
  );
}

function StateText({ state, label }: { state: UiState; label?: string }) {
  return <StatusText state={state} label={label ?? PUBLIC_LABEL[state]} />;
}

/** Section name; a collapsible section's name is a button that covers its whole row. */
function SectionName({ view, className = "" }: { view: SectionView; className?: string }) {
  const { sec, collapsed, panelId, toggle } = view;
  return (
    <h3 className={`ps-secname ${className}`}>
      {sec.collapsible ? (
        <button type="button" aria-expanded={!collapsed} aria-controls={panelId} onClick={toggle}>
          <span className="truncate">{sec.name}</span>
          <ChevronDown aria-hidden="true" />
        </button>
      ) : (
        <span className="truncate">{sec.name}</span>
      )}
    </h3>
  );
}

/** Heading of a page part, hung from a heavy rule. */
function Part({ id, title, aside, children }: { id: string; title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="pg-section min-w-0">
      <div className="pg-section__head">
        <h2 id={id} className="pg-section-title">
          {title}
        </h2>
        {aside && <div className="pg-section__aside">{aside}</div>}
      </div>
      {children}
    </section>
  );
}

function IncidentPlate({ incident: inc, uid }: { incident: PublicIncident; uid: string }) {
  const state = severityState(inc.severity);
  return (
    <article className="pg-panel ps-incident" aria-labelledby={`${uid}-inc-${inc.id}`} data-state={state}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <StatusBadge state={state} label={severityLabel(inc.severity)} />
        <span className="pg-muted">
          Since <Clock iso={inc.started_at} />, {relativeTime(inc.started_at)}
        </span>
      </div>
      <h3 id={`${uid}-inc-${inc.id}`} className="ps-incident__title">
        {inc.title}
      </h3>
      <IncidentStops status={inc.status} />
      {inc.cause && <Cause text={inc.cause} className="max-w-[80ch]" />}
    </article>
  );
}

function MaintenanceList({ items }: { items: Maint[] }) {
  return (
    <ul className="pg-panel overflow-hidden">
      {items.map(({ mw, state }) => (
        <li key={mw.id} className="ps-item">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <StateText state={state === "completed" ? "up" : "maintenance"} label={MAINT_LABEL[state]} />
            <span className="pg-muted pg-num" title={`${formatDateTime(mw.starts_at)} to ${formatDateTime(mw.ends_at)}`}>
              {utcWindow(mw.starts_at, mw.ends_at)}
            </span>
          </div>
          <h3 className="mt-1 text-[18px] leading-snug">{mw.title}</h3>
          {mw.description && <Cause text={mw.description} className="pg-muted mt-0.5" />}
        </li>
      ))}
    </ul>
  );
}

/** The last 30 days, newest first: days with incidents, and quiet stretches between them. */
function HistoryLog({ log }: { log: LogEntry[] }) {
  const line = (inc: PublicIncident) => (
    <div key={inc.id} className="min-w-0">
      <h3 className="text-[16px] leading-snug">{inc.title}</h3>
      {inc.cause && <Cause text={inc.cause} className="pg-muted" />}
      <StateText
        state="up"
        label={
          inc.resolved_at
            ? `Resolved after ${formatDuration(new Date(inc.resolved_at).getTime() - new Date(inc.started_at).getTime())}`
            : "Resolved"
        }
      />
    </div>
  );
  /** Same-titled incidents on one day (a flapping check) collapse into one entry. */
  const day = (incidents: PublicIncident[]) => {
    const groups = new Map<string, PublicIncident[]>();
    for (const inc of incidents) groups.set(inc.title, [...(groups.get(inc.title) ?? []), inc]);
    return [...groups.values()].map((g) =>
      g.length === 1 ? (
        line(g[0])
      ) : (
        <details key={g[0].id} className="min-w-0">
          <summary className="cursor-pointer font-semibold">
            {g[0].title}
            <span className="pg-muted font-normal">, {g.length} times</span>
          </summary>
          <div className="mt-2 space-y-3 border-l-4 border-[var(--p-line-strong)] pl-4">{g.map(line)}</div>
        </details>
      ),
    );
  };
  return (
    <ol className="pg-panel overflow-hidden">
      {log.map((e) => (
        <li key={e.kind === "day" ? e.day : e.from} className="ps-item ps-log">
          <span className="pg-num pg-muted">{e.kind === "day" ? dayShort(e.day) : quietLabel(e.from, e.to)}</span>
          {e.kind === "quiet" || e.incidents.length === 0 ? (
            <span className="pg-muted">No incidents</span>
          ) : (
            <div className="min-w-0 space-y-4">{day(e.incidents)}</div>
          )}
        </li>
      ))}
    </ol>
  );
}

/**
 * A loaded status page, drawn from its payload alone: the public page and the editor's preview both
 * render it. With `preview`, everything that talks to the server is inert.
 */
export function StatusView({
  data,
  theme,
  onToggleTheme,
  preview,
}: {
  data: PublicStatusPayload;
  /** Resolved palette id for `data-theme`. */
  theme: string;
  onToggleTheme?: { light: boolean; run: () => void };
  preview?: boolean;
}) {
  const uid = useId();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const layout = LAYOUTS.find((l) => l === data.layout_theme) ?? "classic";

  // Default collapsed state for sections; refreshes keep whatever the visitor toggled.
  useEffect(() => {
    setCollapsed((prev) => {
      const next: Record<string, boolean> = {};
      for (const sec of data.sections ?? []) {
        const key = sec.id ?? sec.name;
        next[key] = key in prev ? prev[key] : sec.collapsible && sec.collapsed_by_default;
      }
      return next;
    });
  }, [data.sections]);

  const now = Date.now();
  const precision = Math.max(0, Math.min(6, data.uptime_precision ?? 2));
  const maintenance = orderMaintenance(data.maintenances, now);
  const live = maintenance.filter((m) => m.state === "live").map((m) => m.mw);
  const summary = deriveSummary(data, live);
  const sections = pageSections(data).map((sec, i): SectionView => {
    const key = sec.id ?? sec.name;
    return {
      sec,
      key,
      state: sectionState(sec),
      collapsed: sec.collapsible && !!collapsed[key],
      panelId: `${uid}-section-${i}`,
      toggle: () => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] })),
    };
  });
  const feeds = !data.password_protected && !data.preview;
  const badgeHref = `/status/${data.slug}/badge.svg`;

  const jumpTo = (id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "center" });
    el.focus({ preventScroll: true });
  };

  const title = (
    <div className="flex min-w-0 items-center gap-3.5">
      {data.logo_url ? (
        <img src={data.logo_url} alt="" className="h-11 w-11 shrink-0 object-contain" />
      ) : (
        <BrandMark size={40} />
      )}
      <div className="min-w-0">
        <h1 className="ps-title">
          {data.title}
          {data.password_protected && <Lock className="ml-2 inline h-4 w-4 align-[-1px]" aria-label="Password protected" />}
        </h1>
        {data.description && <p className="ps-description">{data.description}</p>}
      </div>
    </div>
  );

  const actions = (
    <div className="ps-actions" inert={preview}>
      {feeds && (
        <Menu
          label="Feeds"
          align="end"
          minWidth={230}
          triggerClassName="pg-btn pg-btn--secondary"
          items={[
            { label: "RSS feed", icon: Rss, href: `/status/${data.slug}/rss.xml` },
            { label: "JSON summary", icon: Braces, href: `/status/${data.slug}/summary.json` },
            { label: "Badge (SVG)", icon: Image, href: badgeHref },
            { separator: true },
            { label: "Badge code", icon: Code, onSelect: () => jumpTo(`${uid}-badge`) },
          ]}
        >
          Feeds
          <ChevronDown aria-hidden="true" />
        </Menu>
      )}
      {onToggleTheme && (
        <button
          type="button"
          onClick={onToggleTheme.run}
          aria-label="Dark mode"
          aria-pressed={!onToggleTheme.light}
          title={onToggleTheme.light ? "Switch to dark mode" : "Switch to light mode"}
          className="pg-icon-btn"
        >
          {onToggleTheme.light ? <Moon aria-hidden="true" /> : <Sun aria-hidden="true" />}
        </button>
      )}
      {!data.preview && (
        <button type="button" onClick={() => jumpTo(`${uid}-subscribe`)} className="pg-btn pg-btn--primary">
          <Bell aria-hidden="true" />
          Get updates
        </button>
      )}
    </div>
  );

  const origin = window.location.origin;
  const snippets = [
    ["Markdown", `[![${data.title} status](${origin}${badgeHref})](${origin}/status/${data.slug})`],
    ["HTML", `<a href="${origin}/status/${data.slug}"><img src="${origin}${badgeHref}" alt="${data.title} status"></a>`],
  ];

  const props: ViewProps = {
    data,
    uid,
    summary,
    sections,
    maintenance,
    title,
    actions,
    pct: (v) => (v == null ? "No data" : `${v.toFixed(precision)}%`),
    history: (c, height, variant) => (
      <UptimeBars
        bars={c.daily_bars}
        label={c.name}
        height={height}
        variant={variant}
        barStyle={data.bar_style || "bars"}
        barDays={data.bar_days || 90}
        precision={precision}
      />
    ),
    log: (
      <Part id={`${uid}-history`} title="Past incidents" aside="Last 30 days">
        <HistoryLog log={buildDayLog(data.recent_incidents, 30, 0, now)} />
      </Part>
    ),
    subscribe: !data.preview && (
      <section aria-labelledby={`${uid}-subscribe`} className="pg-panel p-5 sm:p-6" inert={preview}>
        <Subscribe data={data} headingId={`${uid}-subscribe`} />
      </section>
    ),
    badge: feeds && (
      <section aria-labelledby={`${uid}-badge`} className="pg-panel space-y-4 p-5 sm:p-6" inert={preview}>
        <div>
          <h2 id={`${uid}-badge`} tabIndex={-1} className="pg-section-title outline-none">
            Status badge
          </h2>
          <p className="pg-muted mt-1">The live state of this page, for a README or a help centre.</p>
        </div>
        {!preview && <img src={badgeHref} alt={`${data.title} status badge`} height={24} className="h-6 w-auto" />}
        {snippets.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <p className="pg-label">{label}</p>
            <div className="flex items-center gap-2">
              <code className="pg-code min-w-0 flex-1 whitespace-nowrap">{value}</code>
              <CopyButton value={value} label={`Copy ${label} badge code`} />
            </div>
          </div>
        ))}
      </section>
    ),
    footer: (data.footer_text || !data.hide_powered_by) && (
      <footer className="ps-footer">
        {data.footer_text && <p>{data.footer_text}</p>}
        {!data.hide_powered_by && <PoweredBy />}
      </footer>
    ),
  };

  const accent = data.accent_color
    ? ({
        "--p-accent": data.accent_color,
        "--p-action": data.accent_color,
        "--p-action-ink": inkOn(data.accent_color),
      } as CSSProperties)
    : undefined;

  const Page = { classic: Board, signal: Departures, flat: Poster, spark: LineMap }[layout];
  return (
    <div data-theme={theme} data-layout={layout} data-tone={summary.state} className="ps-root" style={accent}>
      {data.custom_css && <style>{data.custom_css}</style>}
      <a className="pg-skip-link" href="#status-main">
        Skip to content
      </a>
      {data.preview && !preview && (
        <p role="status" className="ps-draft">
          <EyeOff aria-hidden="true" />
          <b className="font-semibold">Not published.</b> Only members of this organization see this preview. Visitors get
          a page-not-found error.
        </p>
      )}
      <Page {...props} />
    </div>
  );
}

export function PoweredBy() {
  return (
    <p className="inline-flex items-center gap-2">
      <BrandMark size={18} />
      Powered by Uptime
    </p>
  );
}

function NoComponents() {
  return (
    <p className="pg-panel px-5 py-5">
      This page does not list any service yet. Live status and history appear here once the team adds them.
    </p>
  );
}

function Counts({ summary, data }: { summary: Summary; data: PublicStatusPayload }) {
  return (
    <>
      {summary.active > 0 && (
        <span className="pg-num">
          {summary.up} of {summary.active} up
        </span>
      )}
      <span>
        Updated <Clock iso={data.updated_at} />
      </span>
    </>
  );
}

/* ---------- Board (classic): one large state sign, then everything under it ---------- */

function Board({ data, uid, summary, sections, maintenance, history, pct, title, actions, log, footer, subscribe, badge }: ViewProps) {
  return (
    <div className="ps-wrap max-w-[1180px]">
      <header className="ps-header">
        {title}
        {actions}
      </header>
      <main id="status-main" className="space-y-10">
        <section aria-label="Current status" className="ps-field ps-sign">
          <p className="ps-sign__headline">{summary.headline}</p>
          <p className="ps-sign__detail">{summary.detail}</p>
          <p className="ps-sign__counts">
            <Counts summary={summary} data={data} />
          </p>
        </section>

        {data.active_incidents.length > 0 && (
          <Part id={`${uid}-active`} title={plural(data.active_incidents.length, "open incident")}>
            <div className="space-y-3">
              {data.active_incidents.map((inc) => (
                <IncidentPlate key={inc.id} incident={inc} uid={uid} />
              ))}
            </div>
          </Part>
        )}

        <Part id={`${uid}-components`} title="Components" aside={`Last ${data.bar_days || 90} days, days in UTC`}>
          {data.components.length === 0 ? (
            <NoComponents />
          ) : (
            <div className="space-y-3">
              {sections.map((s) => (
                <section key={s.key} className="pg-panel" aria-label={s.sec.name}>
                  <div className="ps-section">
                    <SectionName view={s} />
                    <StateText state={s.state} />
                    {s.sec.uptime_pct != null && <span className="pg-num">{pct(s.sec.uptime_pct)}</span>}
                  </div>
                  <ul id={s.panelId} hidden={s.collapsed}>
                    {s.sec.components.map((c) => (
                      <li key={c.monitor_id} className="ps-row">
                        <span className="ps-row__name">{c.name}</span>
                        <span className="ps-row__bars">{history(c, 30)}</span>
                        <span className="ps-row__pct pg-num">{pct(c.uptime_90d)}</span>
                        <span className="ps-row__state">
                          <StateText state={uiState(c.status)} />
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </Part>

        <div className="ps-two">
          {maintenance.length > 0 && (
            <Part id={`${uid}-maint`} title="Maintenance">
              <MaintenanceList items={maintenance} />
            </Part>
          )}
          {log}
        </div>
        <div className="ps-two">
          {subscribe}
          {badge}
        </div>
      </main>
      {footer}
    </div>
  );
}

/* ---------- Departures (signal): one black board with a dense row per component ---------- */

function Departures({ data, summary, sections, maintenance, history, pct, title, actions, log, footer, subscribe, badge }: ViewProps) {
  return (
    <div className="ps-wrap max-w-[1180px]">
      <header className="ps-header">
        {title}
        {actions}
      </header>
      <main id="status-main" className="space-y-10">
        <section aria-label="Current status" className="pg-board" data-tone={summary.state}>
          <div className="dp-head">
            <p className="dp-head__state">{summary.short}</p>
            <p className="dp-head__counts">
              <Counts summary={summary} data={data} />
            </p>
            <p className="dp-head__detail">
              {summary.headline}. {summary.detail}
            </p>
          </div>

          {(data.active_incidents.length > 0 || maintenance.length > 0) && (
            <ul aria-label="Incidents and maintenance">
              {data.active_incidents.map((inc) => (
                <li key={inc.id} className="dp-event">
                  <StatusBadge state={severityState(inc.severity)} label={severityLabel(inc.severity)} />
                  <div className="min-w-0">
                    <h2 className="dp-event__title">{inc.title}</h2>
                    {inc.cause && <Cause text={inc.cause} className="pg-muted" />}
                  </div>
                  <span className="dp-event__progress">
                    <IncidentProgress status={inc.status} />
                  </span>
                  <span className="pg-muted">
                    since <Clock iso={inc.started_at} />
                  </span>
                </li>
              ))}
              {maintenance.map(({ mw, state }) => (
                <li key={mw.id} className="dp-event">
                  <StateText state={state === "completed" ? "up" : "maintenance"} label={MAINT_LABEL[state]} />
                  <div className="min-w-0">
                    <h2 className="dp-event__title">{mw.title}</h2>
                    {mw.description && <Cause text={mw.description} className="pg-muted" />}
                  </div>
                  <span className="dp-event__when pg-num pg-muted">{utcWindow(mw.starts_at, mw.ends_at)}</span>
                </li>
              ))}
            </ul>
          )}

          {data.components.length === 0
            ? null
            : sections.map((s) => (
                <section key={s.key} aria-label={s.sec.name}>
                  <div className="dp-section">
                    <SectionName view={s} />
                    <span className="pg-num">
                      {s.sec.components.filter((c) => c.status === "up").length} of {s.sec.components.length} up
                    </span>
                    {s.sec.uptime_pct != null && <span className="pg-num">{pct(s.sec.uptime_pct)}</span>}
                  </div>
                  <ul id={s.panelId} hidden={s.collapsed}>
                    {s.sec.components.map((c) => (
                      <li key={c.monitor_id} className="dp-row">
                        <span className="dp-row__name">{c.name}</span>
                        <span className="dp-row__bars">{history(c, 18)}</span>
                        <span className="dp-row__pct pg-num">{pct(c.uptime_90d)}</span>
                        <span className="dp-row__state">
                          <StateText state={uiState(c.status)} />
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
        </section>
        {log}
        <div className="ps-two">
          {subscribe}
          {badge}
        </div>
      </main>
      {footer}
    </div>
  );
}

/* ---------- Poster (flat): a full-height poster in the state colour, the facts beside it ---------- */

function Poster({ data, uid, summary, sections, maintenance, history, pct, title, actions, log, footer, subscribe, badge }: ViewProps) {
  return (
    <div className="nt">
      <header className="nt-poster ps-field">
        {title}
        <div className="nt-poster__state">
          <p className="nt-poster__headline">{summary.headline}</p>
          <p className="nt-poster__detail">{summary.detail}</p>
        </div>
        <p className="ps-sign__counts">
          <Counts summary={summary} data={data} />
        </p>
      </header>
      <main id="status-main" className="nt-body">
        {actions}
        {data.active_incidents.map((inc) => (
          <IncidentPlate key={inc.id} incident={inc} uid={uid} />
        ))}
        {data.components.length === 0 ? (
          <NoComponents />
        ) : (
          sections.map((s) => (
            <section key={s.key} aria-label={s.sec.name} className="pg-section">
              <div className="nt-section">
                <SectionName view={s} />
                <StateText state={s.state} />
              </div>
              <ul id={s.panelId} hidden={s.collapsed}>
                {s.sec.components.map((c) => (
                  <li key={c.monitor_id} className="nt-row">
                    <span className="nt-row__name">{c.name}</span>
                    <StateText state={uiState(c.status)} />
                    <span className="nt-row__bars">{history(c, 26)}</span>
                    <span className="pg-num pg-muted">{pct(c.uptime_90d)}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
        {maintenance.length > 0 && (
          <Part id={`${uid}-maint`} title="Maintenance">
            <MaintenanceList items={maintenance} />
          </Part>
        )}
        {log}
        {subscribe}
        {badge}
        {footer}
      </main>
    </div>
  );
}

/* ---------- Line map (spark): every section is a line, every component a stop ---------- */

function LineMap({ data, uid, summary, sections, maintenance, history, pct, title, actions, log, footer, subscribe, badge }: ViewProps) {
  return (
    <div className="ps-wrap max-w-[1120px]">
      <header className="ps-header">
        {title}
        {actions}
      </header>
      <main id="status-main" className="space-y-10">
        <section aria-label="Current status" className="lm-state">
          <span className="lm-state__stop">
            <StatusGlyph state={summary.state} size={26} />
          </span>
          <div className="min-w-0">
            <p className="lm-state__headline">{summary.headline}</p>
            <p className="mt-2 max-w-[64ch] text-[17px]">{summary.detail}</p>
            <p className="ps-sign__counts pg-muted">
              <Counts summary={summary} data={data} />
            </p>
          </div>
        </section>

        {data.active_incidents.length > 0 && (
          <div className="ps-two">
            {data.active_incidents.map((inc) => (
              <IncidentPlate key={inc.id} incident={inc} uid={uid} />
            ))}
          </div>
        )}

        {data.components.length === 0 ? (
          <NoComponents />
        ) : (
          <div className="lm-lines">
            {sections.map((s) => (
              <section key={s.key} aria-label={s.sec.name} className="pg-panel lm-line">
                <div className="lm-line__head">
                  <SectionName view={s} />
                  {s.sec.uptime_pct != null && <span className="pg-num pg-muted">{pct(s.sec.uptime_pct)}</span>}
                </div>
                <ul id={s.panelId} hidden={s.collapsed}>
                  {s.sec.components.map((c) => {
                    const state = uiState(c.status);
                    return (
                      <li key={c.monitor_id} className="lm-stop">
                        <span className="lm-stop__mark">
                          <StatusGlyph state={state} size={12} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                            <span className="lm-stop__name">{c.name}</span>
                            <span className="pg-num pg-muted">{pct(c.uptime_90d)}</span>
                          </div>
                          <StatusText state={state} label={PUBLIC_LABEL[state]} />
                          <div className="mt-2.5">{history(c, 0, "calendar")}</div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
        <ul className="lm-legend" aria-label="What the daily marks mean">
          <li>
            <StatusGlyph state="up" /> 99.5% or more
          </li>
          <li>
            <StatusGlyph state="degraded" /> 95% to 99.5%
          </li>
          <li>
            <StatusGlyph state="down" /> Below 95%
          </li>
          <li>
            <StatusGlyph state="pending" /> No checks
          </li>
          <li>One mark per day, oldest first, days in UTC</li>
        </ul>

        <div className="ps-two">
          {maintenance.length > 0 && (
            <Part id={`${uid}-maint`} title="Maintenance">
              <MaintenanceList items={maintenance} />
            </Part>
          )}
          {log}
        </div>
        <div className="ps-two">
          {subscribe}
          {badge}
        </div>
      </main>
      {footer}
    </div>
  );
}
