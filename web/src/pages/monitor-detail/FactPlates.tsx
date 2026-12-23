import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { CopyButton } from "../../components/CopyButton";
import { StatusText, type UiState } from "../../components/StatusBadge";
import type { MonitorItem } from "../../lib/api";
import { capitalize, formatCount, formatDateTime, formatMs, plural, stripMinecraftFormatting } from "../../lib/format";
import { formatDuration, relativeTime } from "../../lib/time";
import { type FactRows, type Json, every, numOr, str } from "./shared";

function Plate({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="pg-panel" aria-label={title}>
      <div className="pg-panel__head">
        <h3 className="text-[18px]">{title}</h3>
        {aside}
      </div>
      <div className="pg-panel__body">{children}</div>
    </section>
  );
}

function Facts({ rows }: { rows: FactRows }) {
  return (
    <dl className="mon-facts">
      {rows
        .filter((r): r is [string, ReactNode] => Boolean(r))
        .map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
    </dl>
  );
}

/** "Cloudflare TLS Issuing ECC CA 3" out of a full distinguished name. */
function commonName(dn: string): string {
  return /CN=([^,]+)/.exec(dn)?.[1].trim() ?? dn;
}

function expiryState(days: number | null, warn: number): UiState {
  if (days == null) return "pending";
  if (days <= 0) return "down";
  return days <= warn ? "degraded" : "up";
}

const EXPIRY_LABEL: Partial<Record<UiState, string>> = { up: "Valid", degraded: "Expires soon", down: "Expired" };

function DaysLeft({ days, lifetime, state }: { days: number; lifetime: number; state: UiState }) {
  return (
    <>
      <p className="pg-fig__value">
        {formatCount(Math.max(days, 0))}
        <span className="pg-unit">{days === 1 ? "day left" : "days left"}</span>
      </p>
      <span className="pg-meter mb-4 mt-3" aria-hidden="true">
        <span
          style={{
            width: `${Math.max(2, Math.min(100, (Math.max(days, 0) / Math.max(lifetime, 1)) * 100))}%`,
            backgroundColor: state === "up" ? undefined : `var(--st-${state === "down" ? "down" : "warn"})`,
          }}
        />
      </span>
    </>
  );
}

export function CertificatePlate({ monitor: m, meta }: { monitor: MonitorItem; meta: Json }) {
  const c = m.config as Json;
  const isTls = m.monitor_type === "tls";
  const tls = (meta.tls as Json | undefined) ?? (isTls ? meta : undefined);
  const expires = m.ssl_expires_at ?? str(tls?.not_after);
  if (!expires) return null;
  const days =
    m.ssl_days_remaining ??
    numOr(tls?.days_remaining) ??
    Math.floor((new Date(expires).getTime() - Date.now()) / 86_400_000);
  const state = expiryState(days, (isTls ? numOr(c.warn_days) : numOr(c.check_tls_expiry_days)) ?? 14);
  const issued = str(tls?.not_before);
  const issuer = m.ssl_issuer ?? str(tls?.issuer);
  const subject = str(tls?.subject);
  const chain = numOr(tls?.chain_length);
  const alertAt = isTls
    ? `${numOr(c.warn_days) ?? 14} and ${numOr(c.critical_days) ?? 3} days left`
    : numOr(c.check_tls_expiry_days) != null && `${c.check_tls_expiry_days} days left`;
  return (
    <Plate title="Certificate" aside={<StatusText state={state} label={EXPIRY_LABEL[state] ?? "Unknown"} />}>
      <DaysLeft
        days={days}
        lifetime={issued ? (new Date(expires).getTime() - new Date(issued).getTime()) / 86_400_000 : 90}
        state={state}
      />
      <Facts
        rows={[
          ["Expires", formatDateTime(expires)],
          subject && ["Subject", <span key="v" title={subject}>{commonName(subject)}</span>],
          issuer && ["Issuer", <span key="v" title={issuer}>{commonName(issuer)}</span>],
          chain != null && ["Chain", plural(chain, "certificate")],
          alertAt && ["Alert at", alertAt],
        ]}
      />
    </Plate>
  );
}

export function DomainPlate({ monitor: m, meta }: { monitor: MonitorItem; meta: Json }) {
  if (m.monitor_type !== "rdap") return null;
  const c = m.config as Json;
  const expires = str(meta.expires_at);
  const days = numOr(meta.days_remaining);
  if (!expires && days == null) return null;
  const state = expiryState(days, numOr(c.warn_days) ?? 14);
  const statuses = Array.isArray(meta.rdap_status) ? (meta.rdap_status as unknown[]).map(String) : [];
  return (
    <Plate title="Domain registration" aside={<StatusText state={state} label={EXPIRY_LABEL[state] ?? "Unknown"} />}>
      {days != null && <DaysLeft days={days} lifetime={365} state={state} />}
      <Facts
        rows={[
          str(meta.domain) && ["Domain", String(meta.domain)],
          expires && ["Expires", formatDateTime(expires)],
          statuses.length > 0 && ["Registry status", capitalize(statuses.join(", "))],
          ["Alert at", `${numOr(c.warn_days) ?? 14} and ${numOr(c.critical_days) ?? 3} days left`],
        ]}
      />
    </Plate>
  );
}

/** What the last good result reported, for kinds that report more than a response time. */
export function ResultPlate({ type, meta }: { type: string; meta: Json }) {
  if (type === "dns") {
    const records = Array.isArray(meta.records) ? (meta.records as unknown[]).map(String) : [];
    if (records.length === 0) return null;
    return (
      <Plate title="Last answer" aside={str(meta.record_type) && <span className="pg-chip">{String(meta.record_type)}</span>}>
        <ul className="space-y-1.5">
          {records.map((r) => (
            <li key={r} className="break-all font-mono">
              {r}
            </li>
          ))}
        </ul>
      </Plate>
    );
  }
  if (type === "icmp") {
    const loss = numOr(meta.packet_loss_pct);
    const avg = numOr(meta.avg_ms);
    if (loss == null && avg == null) return null;
    return (
      <Plate title="Last ping">
        <Facts
          rows={[
            avg != null && ["Average round trip", formatMs(avg)],
            loss != null && ["Packet loss", `${loss.toFixed(loss % 1 ? 1 : 0)}%`],
            numOr(meta.count) != null && ["Packets sent", String(meta.count)],
          ]}
        />
      </Plate>
    );
  }
  if (type === "external_status" && (str(meta.summary) || str(meta.component))) {
    return (
      <Plate title="What the feed says">
        <Facts
          rows={[
            str(meta.summary) && ["Summary", String(meta.summary)],
            str(meta.component) && ["Component", String(meta.component)],
            str(meta.provider) && ["Provider", capitalize(String(meta.provider))],
          ]}
        />
      </Plate>
    );
  }
  return null;
}

export function GamePlate({ type, meta }: { type: string; meta: Json }) {
  const online = numOr(meta.players_online);
  const max = numOr(meta.players_max);
  const raw = str(meta.motd) ?? str(meta.hostname) ?? str(meta.name);
  return (
    <Plate title="Game server">
      <p className="pg-fig__value">
        {formatCount(online)}
        <span className="pg-unit">{max != null ? `of ${formatCount(max)} players` : "players"}</span>
      </p>
      {online != null && max != null && max > 0 && (
        <span className="pg-meter mt-3" aria-hidden="true">
          <span style={{ width: `${Math.max(1, Math.min(100, (online / max) * 100))}%` }} />
        </span>
      )}
      <div className="mt-4">
        <Facts
          rows={[
            raw && [type.startsWith("minecraft") ? "Message" : "Server name", stripMinecraftFormatting(raw)],
            str(meta.version) && ["Version", String(meta.version)],
            str(meta.map) && ["Map", String(meta.map)],
            str(meta.gamemode) && ["Game mode", String(meta.gamemode)],
            str(meta.edition) && ["Edition", String(meta.edition)],
            numOr(meta.bots) != null && ["Bots", formatCount(meta.bots as number)],
          ]}
        />
      </div>
    </Plate>
  );
}

export function SettingsPlate({
  monitor: m,
  channels,
  statusPages,
  regionCount,
}: {
  monitor: MonitorItem;
  channels: number;
  statusPages: number | undefined;
  regionCount: number;
}) {
  const c = m.config as Json;
  const heartbeat = m.monitor_type === "heartbeat";
  const codes =
    m.monitor_type.startsWith("http") && Array.isArray(c.expected_status_codes)
      ? (c.expected_status_codes as unknown[]).join(", ")
      : null;
  const degraded = numOr(c.degraded_latency_ms);
  return (
    <Plate
      title="How it is checked"
      aside={
        <Link to={`/monitors/${m.id}/edit`} className="pg-link">
          Edit
        </Link>
      }
    >
      <Facts
        rows={[
          heartbeat
            ? ["Push expected", `Every ${every(numOr(c.expected_interval_secs) ?? m.interval_secs)}`]
            : ["Interval", `Every ${every(m.interval_secs)}`],
          heartbeat && numOr(c.grace_secs) != null && ["Grace", every(c.grace_secs as number)],
          !heartbeat && ["Timeout", m.timeout_ms % 1000 ? formatMs(m.timeout_ms) : `${m.timeout_ms / 1000} s`],
          !heartbeat && ["Retries", m.retries === 0 ? "None" : String(m.retries)],
          ["Down after", `${plural(m.confirm_failures, "failure")} in a row`],
          !heartbeat && [
            "Quorum",
            regionCount > 0 ? `${m.quorum_min_regions} of ${plural(regionCount, "region")}` : plural(m.quorum_min_regions, "region"),
          ],
          !heartbeat && ["Regions", m.assigned_regions.length > 0 ? m.assigned_regions.join(", ") : "Every region"],
          codes && ["Expected status", codes],
          degraded != null && ["Degraded above", formatMs(degraded)],
          ["Alerts go to", channels === 0 ? "Every enabled channel" : plural(channels, "channel")],
          statusPages != null && ["Shown on", statusPages === 0 ? "No status page" : plural(statusPages, "status page")],
        ]}
      />
    </Plate>
  );
}

/** Where a heartbeat monitor listens, when the next push is due, and a command to copy. */
export function HeartbeatPlate({ monitor: m, url }: { monitor: MonitorItem; url: string | null }) {
  const c = m.config as Json;
  const expected = numOr(c.expected_interval_secs) ?? m.interval_secs;
  const grace = numOr(c.grace_secs) ?? 0;
  const last = m.last_heartbeat_at;
  const due = last ? new Date(last).getTime() + (expected + grace) * 1000 : null;
  const overdue = due != null && due < Date.now();
  const curl = url ? `curl -fsS -m 10 ${url}` : null;
  return (
    <section className="pg-panel grid gap-6 p-5 lg:grid-cols-[minmax(0,300px)_minmax(0,1fr)] lg:gap-10" aria-labelledby="hb-heading">
      <div>
        <h2 id="hb-heading" className="pg-section-title">
          {last ? `Last push ${relativeTime(last)}` : "No push yet"}
        </h2>
        <p className="pg-muted mt-1">
          Expected every {every(expected)}
          {grace > 0 && `, with ${every(grace)} of grace`}.
        </p>
        {due != null && (
          <p className="mt-2">
            {overdue ? (
              <StatusText state="down" label={`Overdue by ${formatDuration(Date.now() - due)}`} />
            ) : (
              <>Next one due by {formatDateTime(new Date(due).toISOString())}</>
            )}
          </p>
        )}
        {str(c.description) && <p className="mt-2">{String(c.description)}</p>}
      </div>
      {curl ? (
        <div className="min-w-0">
          <p>Call this from cron, systemd or CI after every successful run:</p>
          <div className="mt-2 flex items-center gap-2">
            <code className="pg-code min-w-0 flex-1 whitespace-nowrap">{curl}</code>
            <CopyButton value={curl} label="Copy curl command" />
          </div>
        </div>
      ) : (
        <p className="pg-muted">The push URL is not available for this monitor.</p>
      )}
    </section>
  );
}
