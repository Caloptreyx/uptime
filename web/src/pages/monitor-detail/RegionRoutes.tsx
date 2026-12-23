import { Section } from "../../components/PageHeader";
import { StatusGlyph, StatusText, type UiState, uiState } from "../../components/StatusBadge";
import type { MonitorDetail, RegionPercentileRow, WorkerItem } from "../../lib/api";
import { formatCount, formatDateTime, formatMs, formatPct, shortError } from "../../lib/format";
import { relativeTime } from "../../lib/time";
import { type Check, PHASES, type RegionState, expectedRegions, uptimeTone } from "./shared";

/**
 * One row per region: how its last check travelled (each phase as a stretch of the line between
 * two stops, as long as it took), and the region's figures for the last 24 hours.
 */
export function RegionRoutes({ detail: d, workers }: { detail: MonitorDetail; workers: WorkerItem[] }) {
  const m = d.monitor;
  const heartbeat = m.monitor_type === "heartbeat";
  const seen = new Set(d.regions.map((r) => r.region));
  const names = [
    ...new Set([...seen, ...d.region_percentiles.map((r) => r.region), ...expectedRegions(m, workers)]),
  ].sort((a, b) => Number(seen.has(b)) - Number(seen.has(a)) || a.localeCompare(b));
  if (names.length === 0) return null;
  const last = new Map<string, Check>();
  for (const ch of d.recent_checks) if (!last.has(ch.region)) last.set(ch.region, ch);
  const longest = Math.max(1, ...[...last.values()].map((ch) => ch.latency_ms));

  return (
    <Section
      id="regions-heading"
      title={heartbeat ? "Last push" : "Last check from each region"}
      aside={
        !heartbeat && (
          <span>
            {m.quorum_min_regions === 1
              ? "One failing region marks it down"
              : `${m.quorum_min_regions} failing regions mark it down`}
          </span>
        )
      }
    >
      <ul className="pg-panel overflow-hidden">
        {names.map((name) => (
          <Region
            key={name}
            name={name}
            state={d.regions.find((r) => r.region === name)}
            figures={d.region_percentiles.find((r) => r.region === name)}
            probes={workers.filter((w) => w.region === name && (w.org_id == null || w.org_id === m.org_id))}
            check={last.get(name)}
            longest={longest}
          />
        ))}
      </ul>
    </Section>
  );
}

function Region({
  name,
  state,
  figures,
  probes,
  check,
  longest,
}: {
  name: string;
  state: RegionState | undefined;
  figures: RegionPercentileRow | undefined;
  probes: WorkerItem[];
  check: Check | undefined;
  longest: number;
}) {
  const probeNames = probes.map((w) => (w.online ? w.name : `${w.name} (offline)`)).join(", ");

  // No result from this region: say why, in place of the figures.
  if (!state && !figures) {
    const online = probes.some((w) => w.online);
    const [ui, label, why]: [UiState, string, string] =
      probes.length === 0
        ? ["pending", "No probe", "No probe is registered in this region."]
        : !online
          ? [
              "paused",
              "Probe offline",
              probes.every((w) => !w.last_seen_at)
                ? `${probes.map((w) => w.name).join(", ")} never connected.`
                : `${probes.map((w) => w.name).join(", ")} is not connected.`,
            ]
          : ["pending", "No checks yet", "The probe picks this monitor up on its next sync."];
    return (
      <li className="rr">
        <div className="rr__name">
          <span className="font-semibold">{name === "heartbeat" ? "Push" : name}</span>
          <StatusText state={ui} label={label} />
        </div>
        <p className="pg-muted rr__route">{why}</p>
      </li>
    );
  }

  const ui = state ? uiState(state.status) : "pending";
  const error = ui === "down" || ui === "degraded" ? state?.last_error : null;
  const up = figures?.uptime_24h ?? null;
  return (
    <li className="rr">
      <div className="rr__name">
        <span>
          <span className="font-semibold">{name === "heartbeat" ? "Push" : name}</span>
          {probeNames && <span className="pg-muted block text-[14px]">{probeNames}</span>}
        </span>
        <StatusText state={ui} label={state ? undefined : "No state"} />
      </div>
      <div className="rr__route">
        {check ? <CheckRoute check={check} state={ui} longest={longest} /> : <p className="pg-muted">No recent check.</p>}
        {error && (
          <p className="mt-1.5 text-[14px] font-medium" style={{ color: `var(--st-${ui === "down" ? "down" : "warn"})` }} title={error}>
            {shortError(error)}
          </p>
        )}
      </div>
      <dl className="rr__figs pg-num">
        <div>
          <dt>Uptime</dt>
          <dd style={{ color: uptimeTone(up) }}>{formatPct(up)}</dd>
        </div>
        {(["p50", "p90", "p99"] as const).map((p) => (
          <div key={p}>
            <dt>{p}</dt>
            <dd>{formatMs(figures?.[`${p}_ms`])}</dd>
          </div>
        ))}
        <div>
          <dt>Checks</dt>
          <dd>{formatCount(figures?.checks_24h)}</dd>
        </div>
        <div>
          <dt>Checked</dt>
          <dd title={state ? formatDateTime(state.last_checked_at) : undefined}>
            {state ? relativeTime(state.last_checked_at) : "n/a"}
          </dd>
        </div>
      </dl>
    </li>
  );
}

/** The request as a line: probe, DNS, TCP, TLS, first byte, done. Stretches are to scale. */
function CheckRoute({ check: ch, state, longest }: { check: Check; state: UiState; longest: number }) {
  const phases = PHASES.map(([key, label, tint]) => ({ label, tint, ms: ch[`${key}_ms` as const] ?? 0 })).filter(
    (p) => p.ms > 0,
  );
  const known = phases.reduce((sum, p) => sum + p.ms, 0);
  const rest = ch.latency_ms - known;
  const failed = ch.status === 0;
  return (
    <div className="cr-row">
      <div
        className="cr"
        style={{ width: `${Math.max(phases.length ? 58 : 14, (ch.latency_ms / longest) * 100)}%` }}
        data-failed={failed}
      >
        {phases.map((p) => (
          <span key={p.label} className="cr__leg" style={{ flexGrow: p.ms, "--leg": p.tint } as React.CSSProperties}>
            <span>
              {p.label} <b>{Math.round(p.ms)}</b>
            </span>
          </span>
        ))}
        {(rest > known * 0.02 || phases.length === 0) && (
          <span
            className="cr__leg"
            style={{ flexGrow: Math.max(rest, 1), "--leg": phases.length ? "var(--mon-ph-rest)" : "var(--p-ink)" } as React.CSSProperties}
          >
            <span>{phases.length > 0 && rest > ch.latency_ms * 0.12 && `Body ${Math.round(rest)}`}</span>
          </span>
        )}
        <span className="cr__end">
          <StatusGlyph state={state === "pending" ? "up" : state} size={9} />
        </span>
      </div>
      <span className="pg-num shrink-0 font-semibold">{failed && ch.latency_ms === 0 ? "No answer" : formatMs(ch.latency_ms)}</span>
      <span className="sr-only">
        {phases.length > 0 && `Phases: ${phases.map((p) => `${p.label} ${formatMs(p.ms)}`).join(", ")}. `}
      </span>
    </div>
  );
}
