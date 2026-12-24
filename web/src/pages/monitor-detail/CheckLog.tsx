import { Section } from "../../components/PageHeader";
import { StatusText, stateLabel } from "../../components/StatusBadge";
import { formatCount, formatDateTime, formatMs, plural, shortError } from "../../lib/format";
import { CHECK_STATE, type Check, type Json, PHASES, numOr, utcStamp } from "./shared";

/** Where a request spent its time: "DNS 15, TCP 27, TLS 51, First byte 87 ms". */
function phaseSummary(ch: Check): string {
  const parts = PHASES.flatMap(([key, label]) => {
    const ms = ch[`${key}_ms`];
    return ms != null && ms > 0 ? [`${label} ${Math.round(ms)}`] : [];
  });
  return parts.length ? `${parts.join(", ")} ms` : "";
}

/** What a successful result reported besides its latency: size, records, players, certificate. */
function resultSummary(meta: Json): string {
  const parts: string[] = [];
  const bytes = numOr(meta.body_bytes);
  if (bytes != null) parts.push(bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${formatCount(bytes)} B`);
  if (numOr(meta.players_online) != null) parts.push(plural(meta.players_online as number, "player"));
  if (Array.isArray(meta.records)) parts.push(plural(meta.records.length, "record"));
  if (numOr(meta.packet_loss_pct) != null) parts.push(`${meta.packet_loss_pct}% loss`);
  const days = numOr((meta.tls as Json | undefined)?.days_remaining) ?? numOr(meta.days_remaining);
  if (days != null) parts.push(`${meta.tls ? "certificate " : ""}${plural(days, "day")} left`);
  return parts.join(", ");
}

/** The latest results, newest first, in UTC like the probes' own logs. */
export function CheckLog({ checks, heartbeat }: { checks: Check[]; heartbeat: boolean }) {
  return (
    <Section
      id="checks-heading"
      title={heartbeat ? "Pushes" : "Check log"}
      aside={checks.length > 0 && <span className="pg-num">Latest {checks.length}, times in UTC</span>}
    >
      <div className="pg-panel overflow-hidden">
        {checks.length === 0 ? (
          <p className="px-5 py-5">
            {heartbeat ? "No push yet. The first one shows up here when it arrives." : "No checks yet. The first result arrives within one interval."}
          </p>
        ) : (
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable by keyboard
          <div className="max-h-[34rem] overflow-y-auto" tabIndex={0} role="region" aria-labelledby="checks-heading">
            <table className="pg-table cl" data-push={heartbeat}>
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Result</th>
                  {!heartbeat && <th scope="col">Region</th>}
                  {!heartbeat && (
                    <th scope="col" className="pg-right">
                      Response
                    </th>
                  )}
                  <th scope="col">Detail</th>
                </tr>
              </thead>
              <tbody>
                {checks.map((ch) => {
                  const state = CHECK_STATE[ch.status] ?? "pending";
                  return (
                    <tr key={ch.id}>
                      <td className="pg-num cl__time" title={formatDateTime(ch.checked_at)}>
                        {utcStamp(ch.checked_at)}
                      </td>
                      <td className="cl__state">
                        <StatusText state={state} label={ch.status_code != null ? `${stateLabel(state)}, ${ch.status_code}` : undefined} />
                      </td>
                      {!heartbeat && <td className="cl__region">{ch.region}</td>}
                      {!heartbeat && <td className="pg-num pg-right cl__ms">{formatMs(ch.latency_ms)}</td>}
                      <td className="cl__detail" title={ch.error ?? undefined}>
                        {ch.error ? shortError(ch.error) : (
                          <span className="pg-muted">
                            {[phaseSummary(ch), resultSummary(ch.metadata ?? {})].filter(Boolean).join("; ")}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Section>
  );
}
