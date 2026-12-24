import { MoreHorizontal, Pause, Pencil, Play, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { CopyButton } from "../components/CopyButton";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { KindBullet } from "../components/KindBullet";
import { Menu } from "../components/Menu";
import { Notice } from "../components/Notice";
import { PageHeader, Section } from "../components/PageHeader";
import { StatusBadge, StatusGlyph, type UiState, stateLabel, uiState } from "../components/StatusBadge";
import { UptimeBars } from "../components/UptimeBars";
import { type DailyUptimeBar, type MonitorDetail, type MonitorItem, type WorkerItem, api } from "../lib/api";
import { capitalize, formatCount, formatDateTime, formatMs, formatPct, plural, shortError } from "../lib/format";
import { useMonitorData } from "../lib/monitor-data";
import { groupMonitors } from "../lib/monitor-groups";
import { getMonitorTypeMeta } from "../lib/monitor-types";
import { formatDuration, relativeTime } from "../lib/time";
import { CheckLog } from "./monitor-detail/CheckLog";
import {
  CertificatePlate,
  DomainPlate,
  GamePlate,
  HeartbeatPlate,
  ResultPlate,
  SettingsPlate,
} from "./monitor-detail/FactPlates";
import { RegionRoutes } from "./monitor-detail/RegionRoutes";
import { ResponseChart } from "./monitor-detail/ResponseChart";
import { GAME_TYPES, type Json, expectedRegions, msParts, targetOf, uptimeTone } from "./monitor-detail/shared";
import "../styles/monitor-detail.css";

const TRIGGER_COOLDOWN_MS = 10_000;

export function MonitorDetailPage({ liveTick }: { liveTick: number }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const shared = useMonitorData();
  const [detail, setDetail] = useState<MonitorDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [workers, setWorkers] = useState<WorkerItem[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [notice, setNotice] = useState<{ text: string; failed?: boolean } | null>(null);
  const [coolingDown, setCoolingDown] = useState(false);
  const cooldownTimer = useRef<number | undefined>(undefined);

  const load = () => {
    if (!id) return;
    api<MonitorDetail>(`/api/v1/monitors/${id}?limit=80`)
      .then((d) => {
        setDetail(d);
        setLoadError(null);
      })
      .catch((err: unknown) =>
        setLoadError(err instanceof Error ? err.message : "Could not load this monitor"),
      );
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: id and liveTick drive the reload
  useEffect(load, [id, liveTick]);

  // Another monitor is another page: drop the last one's messages.
  // biome-ignore lint/correctness/useExhaustiveDependencies: id drives the reset
  useEffect(() => {
    setNotice(null);
    setLoadError(null);
    setCoolingDown(false);
    window.clearTimeout(cooldownTimer.current);
  }, [id]);

  useEffect(() => {
    api<WorkerItem[]>("/api/v1/workers")
      .then(setWorkers)
      .catch(() => setWorkers([]));
  }, []);

  useEffect(() => () => window.clearTimeout(cooldownTimer.current), []);

  // A previous monitor's data never shows under a new id.
  const d = detail && detail.monitor.id === id ? detail : null;

  if (!d) {
    if (!loadError) return <DetailSkeleton />;
    const notFound = /404|not found/i.test(loadError);
    return (
      <div className="space-y-6">
        <PageHeader title={notFound ? "Monitor not found" : "Monitor did not load"} />
        <div className="pg-panel" role="alert">
          {notFound ? (
            <EmptyState
              title="No monitor has this address"
              action={
                <Link to="/monitors" className="pg-btn pg-btn--primary">
                  See all monitors
                </Link>
              }
            >
              It may have been deleted, or it belongs to another organization.
            </EmptyState>
          ) : (
            <EmptyState
              title={capitalize(loadError)}
              action={
                <button type="button" onClick={load} className="pg-btn pg-btn--primary">
                  Try again
                </button>
              }
            >
              Check that the server is reachable.
            </EmptyState>
          )}
        </div>
      </div>
    );
  }

  const m = d.monitor;
  const state = uiState(m.status, m.paused);
  const isHeartbeat = m.monitor_type === "heartbeat";

  // The freshest non-empty result metadata across regions.
  const latest: Json =
    [...d.regions]
      .filter((r) => Object.keys(r.last_metadata ?? {}).length > 0)
      .sort((a, b) => b.last_checked_at.localeCompare(a.last_checked_at))[0]?.last_metadata ??
    d.recent_checks.find((ch) => Object.keys(ch.metadata ?? {}).length > 0)?.metadata ??
    {};

  const startCooldown = () => {
    setCoolingDown(true);
    window.clearTimeout(cooldownTimer.current);
    cooldownTimer.current = window.setTimeout(() => setCoolingDown(false), TRIGGER_COOLDOWN_MS);
  };

  const togglePause = async () => {
    try {
      await api(`/api/v1/monitors/${m.id}`, { method: "PATCH", body: JSON.stringify({ paused: !m.paused }) });
      setNotice({ text: m.paused ? "Checks resumed." : "Checks paused. No alerts until you resume them." });
      load();
      shared.reload();
    } catch (err) {
      setNotice({ text: err instanceof Error ? capitalize(err.message) : "Could not update the monitor.", failed: true });
    }
  };

  const checkNow = async () => {
    try {
      await api(`/api/v1/monitors/${m.id}/trigger`, { method: "POST" });
      setNotice({ text: "Check queued. The result shows up below within a few seconds." });
      startCooldown();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      // 429: a check was requested less than 10 s ago. 409: paused, or no probe runs it.
      if (/just requested|try again|429/i.test(msg)) startCooldown();
      setNotice({ text: msg ? `${capitalize(msg)}.` : "Could not queue the check.", failed: true });
    }
  };

  const remove = async () => {
    setDeleting(true);
    try {
      await api(`/api/v1/monitors/${m.id}`, { method: "DELETE" });
      shared.reload();
      navigate("/monitors");
    } catch (err) {
      setNotice({ text: err instanceof Error ? capitalize(err.message) : "Could not delete the monitor.", failed: true });
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  const listed = shared.monitors?.find((x) => x.id === m.id);

  return (
    <div className="mon-scope space-y-6">
      <GroupLine current={m} />

      <section className="pg-board" data-tone={state} aria-labelledby="monitor-name">
        <div className="mb-head">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
              <StatusBadge
                state={state}
                label={
                  state === "paused" || state === "pending"
                    ? undefined
                    : `${stateLabel(state)} for ${formatDuration(Date.now() - new Date(m.status_since).getTime())}`
                }
              />
              <Context monitor={m} url={d.heartbeat_url} />
            </div>
            <h1 id="monitor-name" className="mb-name">
              {m.name}
            </h1>
          </div>
          <div className="mb-actions flex flex-wrap items-center gap-2">
            {!isHeartbeat && !m.paused && (
              <button
                type="button"
                onClick={checkNow}
                disabled={coolingDown}
                title={coolingDown ? "A check was just queued. You can run another in a few seconds." : undefined}
                className="pg-btn pg-btn--primary"
              >
                <RefreshCw aria-hidden="true" className={coolingDown ? "animate-spin [animation-duration:2s]" : ""} />
                {coolingDown ? "Check queued" : "Check now"}
              </button>
            )}
            <button type="button" onClick={togglePause} className={`pg-btn ${m.paused ? "pg-btn--primary" : "pg-btn--secondary"}`}>
              {m.paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
              {m.paused ? "Resume" : "Pause"}
            </button>
            <Link to={`/monitors/${m.id}/edit`} className="pg-btn pg-btn--secondary">
              <Pencil aria-hidden="true" />
              Edit
            </Link>
            <Menu
              label={`More actions for ${m.name}`}
              triggerLabel="More actions"
              triggerClassName="pg-icon-btn"
              align="end"
              items={[{ label: "Delete monitor", icon: Trash2, danger: true, onSelect: () => setConfirmDelete(true) }]}
            >
              <MoreHorizontal aria-hidden="true" />
            </Menu>
          </div>
        </div>
        <Trouble detail={d} state={state} />
        <Figures detail={d} latest={latest} />
      </section>

      {notice && (
        <Notice tone={notice.failed ? "down" : undefined} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Notice>
      )}

      {isHeartbeat && <HeartbeatPlate monitor={m} url={d.heartbeat_url} />}

      <div className="space-y-9 pt-3">
        {!isHeartbeat && (
          <ResponseChart detail={d} history={shared.history.get(m.id)} historyStart={shared.historyStart} />
        )}
        <NinetyDays bars={d.daily_bars} name={m.name} />
        {!isHeartbeat && <RegionRoutes detail={d} workers={workers} />}
        <Section id="setup-heading" title="Setup">
          <div className="mon-plates">
            <SettingsPlate
              monitor={m}
              channels={d.channel_ids.length}
              statusPages={listed?.status_page_count ?? m.status_page_count}
              regionCount={expectedRegions(m, workers).length}
            />
            <CertificatePlate monitor={m} meta={latest} />
            <DomainPlate monitor={m} meta={latest} />
            <ResultPlate type={m.monitor_type} meta={latest} />
            {GAME_TYPES.includes(m.monitor_type) && Object.keys(latest).length > 0 && (
              <GamePlate type={m.monitor_type} meta={latest} />
            )}
          </div>
        </Section>
        <CheckLog checks={d.recent_checks} heartbeat={isHeartbeat} />
      </div>

      <Dialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={`Delete ${m.name}?`}
        description="Its history, region states and places on status pages go with it. This cannot be undone. To stop checks for a while, pause it."
      >
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={() => setConfirmDelete(false)} className="pg-btn pg-btn--secondary">
            Keep monitor
          </button>
          <button type="button" onClick={remove} disabled={deleting} className="pg-btn pg-btn--danger">
            {deleting ? "Deleting" : "Delete monitor"}
          </button>
        </div>
      </Dialog>
    </div>
  );
}

/** The monitors of the same group as stops on one line: where you are, and one tap to a neighbour. */
function GroupLine({ current }: { current: MonitorItem }) {
  const { monitors, groups } = useMonitorData();
  const ref = useRef<HTMLOListElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new monitor or list moves the current stop
  useEffect(() => {
    const here = ref.current?.querySelector<HTMLElement>("[aria-current]")?.parentElement;
    if (ref.current && here) ref.current.scrollLeft = here.offsetLeft - ref.current.clientWidth / 2 + here.offsetWidth / 2;
  }, [current.id, monitors !== null]);
  const group = groupMonitors(monitors ?? [], groups).find((g) => g.monitors.some((x) => x.id === current.id));
  if (!group || group.monitors.length < 2) return null;
  const stops = [...group.monitors].sort((a, b) => a.name.localeCompare(b.name));
  return (
    <nav aria-label={`Monitors in ${group.name}`} className="gl">
      <span className="gl__name">{group.name}</span>
      <ol ref={ref} className="gl__line">
        {stops.map((x) => {
          const s = uiState(x.status, x.paused);
          return (
            <li key={x.id}>
              <Link to={`/monitors/${x.id}`} aria-current={x.id === current.id ? "page" : undefined}>
                <span className="gl__stop">
                  <StatusGlyph state={s} size={9} />
                </span>
                {x.name}
                <span className="sr-only">, {stateLabel(s)}</span>
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** Kind, target, tags and the last check, on one line above the name. */
function Context({ monitor: m, url }: { monitor: MonitorItem; url: string | null }) {
  const target = targetOf(m, url);
  return (
    <div className="mb-context">
      <span className="inline-flex items-center gap-2 font-semibold">
        <KindBullet type={m.monitor_type} />
        {getMonitorTypeMeta(m.monitor_type).label}
      </span>
      {target && (
        <span className="inline-flex min-w-0 max-w-full items-center gap-1">
          <code className="min-w-0 truncate" title={target.text}>
            {target.verb && <b className="font-semibold">{target.verb} </b>}
            {target.text}
          </code>
          {m.monitor_type === "heartbeat" && <CopyButton value={target.text} label="Copy push URL" />}
        </span>
      )}
      {m.tags.map((t) => (
        <span key={t} className="pg-chip">
          {t}
        </span>
      ))}
      {m.last_checked_at && (
        <span className="pg-muted" title={formatDateTime(m.last_checked_at)}>
          {m.monitor_type === "heartbeat" ? "Pushed" : "Checked"} {relativeTime(m.last_checked_at)}
        </span>
      )}
    </div>
  );
}

/** Down, degraded or paused: since when, how wide, and the cause in plain words with the raw error. */
function Trouble({ detail, state }: { detail: MonitorDetail; state: UiState }) {
  if (state === "paused")
    return <p className="mb-trouble">Probes skip this monitor and it raises no alerts until you resume it.</p>;
  if (state !== "down" && state !== "degraded") return null;
  const failing = detail.regions.filter((r) => r.status === "down" || r.status === "degraded");
  const counts = new Map<string, number>();
  for (const e of [
    ...failing.map((r) => r.last_error),
    ...detail.recent_checks.filter((ch) => ch.status === 0 || ch.status === 2).map((ch) => ch.error),
  ])
    if (e) counts.set(e, (counts.get(e) ?? 0) + 1);
  // The most common error across failing regions.
  const cause = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const short = cause ? shortError(cause) : null;
  return (
    <div className="mb-trouble">
      {short && <p className="mb-cause">{short}</p>}
      <p>
        Since {formatDateTime(detail.monitor.status_since)}
        {detail.regions.length > 0 && `, in ${failing.length} of ${plural(detail.regions.length, "region")}`}.
      </p>
      {cause && short !== capitalize(cause.trim().replace(/\.$/, "")) && (
        <details className="mt-2">
          <summary className="pg-link">Full error</summary>
          <pre className="mt-2 whitespace-pre-wrap text-[14px] [overflow-wrap:anywhere]">{cause}</pre>
        </details>
      )}
    </div>
  );
}

function Figures({ detail: d, latest }: { detail: MonitorDetail; latest: Json }) {
  const heartbeat = d.monitor.monitor_type === "heartbeat";
  const checks = d.region_percentiles.reduce((sum, r) => sum + r.checks_24h, 0);
  const pct = (v: number | null): [string, string] => (v == null ? ["n/a", ""] : [v.toFixed(2), "%"]);
  const players = typeof latest.players_online === "number" ? latest.players_online : null;
  const figures: Array<[label: string, value: [string, string], tone?: string, note?: string]> = [
    ["Uptime, 24 hours", pct(d.uptime_24h), uptimeTone(d.uptime_24h)],
    ["Uptime, 30 days", pct(d.uptime_30d), uptimeTone(d.uptime_30d)],
    ...(heartbeat
      ? []
      : ([
          ["Median response", msParts(d.p50_latency_24h), undefined, `${formatMs(d.avg_latency_24h)} on average`],
          ["90% are under", msParts(d.p90_latency_24h), undefined, `95% under ${formatMs(d.p95_latency_24h)}`],
          ["99% are under", msParts(d.p99_latency_24h)],
        ] as typeof figures)),
    ...(players != null
      ? ([["Players online", [formatCount(players), typeof latest.players_max === "number" ? `of ${formatCount(latest.players_max)}` : ""]]] as Array<
          [string, [string, string]]
        >)
      : []),
    [heartbeat ? "Pushes, 24 hours" : "Checks, 24 hours", [formatCount(checks), ""]],
  ];
  return (
    <dl className="mb-figs">
      {figures.map(([label, [value, unit], tone, note]) => (
        <div key={label} className="pg-fig flex flex-col-reverse justify-end">
          <dt className="pg-fig__label">
            {label}
            {note && <span className="block">{note}</span>}
          </dt>
          <dd className="pg-fig__value" style={tone ? { color: tone } : undefined}>
            {value}
            {unit && <span className="pg-unit">{unit}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function NinetyDays({ bars, name }: { bars: DailyUptimeBar[]; name: string }) {
  // One slot per UTC day for the last 90 days; days without checks stay empty.
  const byDay = new Map(bars.map((b) => [b.day.slice(0, 10), b]));
  const now = new Date();
  const days = Array.from({ length: 90 }, (_, i): DailyUptimeBar => {
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (89 - i))).toISOString();
    return (
      byDay.get(day.slice(0, 10)) ?? { day, total_checks: 0, up_checks: 0, down_checks: 0, uptime_pct: 0, avg_latency_ms: 0 }
    );
  });
  const checked = days.filter((b) => b.total_checks > 0);
  const total = checked.reduce((s, b) => s + b.total_checks, 0);
  const up = checked.reduce((s, b) => s + b.up_checks, 0);
  return (
    <Section
      id="days-heading"
      title="Last 90 days"
      aside={
        total > 0 && (
          <span className="pg-num">
            {formatPct((up / total) * 100)} up over {plural(checked.length, "day")}, days in UTC
          </span>
        )
      }
    >
      <div className="pg-panel p-5">
        {checked.length === 0 ? (
          <p>Waiting for the first check results.</p>
        ) : (
          <UptimeBars bars={days} barStyle="bars" barDays={90} precision={2} label={name} height={56} axis detailed />
        )}
      </div>
    </Section>
  );
}

function DetailSkeleton() {
  return (
    <div className="space-y-6" role="status" aria-label="Loading monitor">
      <div className="pg-board">
        <div className="mb-head">
          <div className="w-full space-y-4">
            <div className="pg-skeleton h-6 w-72 max-w-full" />
            <div className="pg-skeleton h-16 w-[min(480px,100%)]" />
          </div>
        </div>
        <div className="mb-figs">
          {Array.from({ length: 6 }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton blocks
            <div key={i} className="pg-skeleton h-12" />
          ))}
        </div>
      </div>
      <div className="pg-panel p-5">
        <div className="pg-skeleton h-72" />
      </div>
      <div className="pg-panel p-5">
        <div className="pg-skeleton h-16" />
      </div>
    </div>
  );
}
