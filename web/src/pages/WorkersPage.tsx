import { Check, ChevronDown, Copy, MoreHorizontal, RotateCw, Server, Trash2 } from "lucide-react";
import { type FormEvent, Fragment, useEffect, useMemo, useState } from "react";
import { ArrowGlyph } from "../components/BrandMark";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { Menu } from "../components/Menu";
import { PageHeader } from "../components/PageHeader";
import { StatusGlyph, type UiState } from "../components/StatusBadge";
import { type WorkerItem, api } from "../lib/api";
import { formatCount, formatDateTime } from "../lib/format";
import { getMonitorTypeMeta } from "../lib/monitor-types";
import { formatDuration, relativeTime } from "../lib/time";
import "../styles/ops.css";

interface CreatedWorkerResp {
  worker: WorkerItem;
  token: string;
  docker_command: string;
  cli_command: string;
}

function CopyBlock({ id, label, value }: { id: string; label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setFailed(false);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setFailed(true);
    }
  };
  return (
    <div>
      <div id={`${id}-label`} className="pg-label">
        {label}
      </div>
      <div className="flex items-start gap-2">
        <pre aria-labelledby={`${id}-label`} className="ops-code">
          {value}
        </pre>
        <button
          type="button"
          aria-label={copied ? `${label} copied` : `Copy ${label.toLowerCase()}`}
          onClick={copy}
          className="pg-icon-btn shrink-0"
        >
          {copied ? (
            <Check className="h-4 w-4" style={{ color: "var(--p-accent)" }} />
          ) : (
            <Copy className="h-4 w-4" />
          )}
        </button>
      </div>
      {failed && (
        <p role="alert" className="pg-field-error">
          Copy failed. Select the text and copy it by hand.
        </p>
      )}
      <span className="sr-only" aria-live="polite">
        {copied ? "Copied to clipboard" : ""}
      </span>
    </div>
  );
}

/** Connection state of one probe: a glyph, a word and since when. */
function probeState(w: WorkerItem, now: number): { state: UiState; word: string; since: string; tip?: string } {
  if (w.online) {
    return {
      state: "up",
      word: "Online",
      since: w.last_seen_at ? `seen ${relativeTime(w.last_seen_at)}` : "",
      tip: w.last_seen_at ? `Last seen ${formatDateTime(w.last_seen_at)}` : undefined,
    };
  }
  if (w.last_seen_at) {
    return {
      state: "down",
      word: "Offline",
      since: `for ${formatDuration(now - new Date(w.last_seen_at).getTime())}`,
      tip: `Last seen ${formatDateTime(w.last_seen_at)}`,
    };
  }
  return {
    state: "pending",
    word: "Never connected",
    since: `added ${relativeTime(w.created_at)}`,
    tip: `Added ${formatDateTime(w.created_at)}`,
  };
}

function ProbeState({ w, now, twoLine }: { w: WorkerItem; now: number; twoLine?: boolean }) {
  const s = probeState(w, now);
  return (
    <span
      className={twoLine ? "grid gap-0.5" : "inline-flex flex-wrap items-center gap-x-2"}
      title={s.tip}
    >
      <span className="pg-state" data-state={s.state}>
        <StatusGlyph state={s.state} />
        {s.word}
      </span>
      {s.since && (
        <span className="text-[12px]" style={{ color: "var(--p-muted)" }}>
          {s.since}
        </span>
      )}
    </span>
  );
}

interface Region {
  name: string;
  probes: WorkerItem[];
  online: number;
  monitors: number;
  spooled: number;
  lastSeen: string | null;
}

function regionMark(r: Region): { state: UiState; label: string } {
  if (r.online === r.probes.length) return { state: "up", label: "Online" };
  if (r.online > 0) return { state: "degraded", label: `${r.online} of ${r.probes.length} online` };
  if (r.lastSeen) return { state: "down", label: "Offline" };
  return { state: "pending", label: "Never connected" };
}

function capabilityLabel(c: string) {
  return getMonitorTypeMeta(c).label;
}

function Capabilities({ w }: { w: WorkerItem }) {
  return (
    <ul className="flex flex-wrap gap-1.5">
      {w.capabilities.map((c) => (
        <li key={c} className="pg-chip">
          {capabilityLabel(c)}
        </li>
      ))}
    </ul>
  );
}

export function WorkersPage({
  isServerAdmin,
  liveTick,
}: {
  isServerAdmin: boolean;
  liveTick: number;
}) {
  const [workers, setWorkers] = useState<WorkerItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [region, setRegion] = useState("us-east");
  const [globalProbe, setGlobalProbe] = useState(false);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreatedWorkerResp | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<WorkerItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  const load = () => {
    api<WorkerItem[]>("/api/v1/workers")
      .then((rows) => {
        setWorkers(rows);
        setLoadError(null);
      })
      .catch((err) => {
        setWorkers((prev) => prev ?? []);
        setLoadError(err instanceof Error ? err.message : "Could not load probes");
      });
  };
  useEffect(load, [liveTick]);

  const openCreate = () => {
    setCreated(null);
    setError(null);
    setCreateOpen(true);
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setCreating(true);
    try {
      const resp = await api<CreatedWorkerResp>("/api/v1/workers", {
        method: "POST",
        body: JSON.stringify({ name, region, global: globalProbe }),
      });
      setCreated(resp);
      setName("");
      setGlobalProbe(false);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create probe");
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async () => {
    if (!toDelete) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api(`/api/v1/workers/${toDelete.id}`, { method: "DELETE" });
      setToDelete(null);
      load();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Could not revoke the probe");
    } finally {
      setDeleting(false);
    }
  };

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const regions = useMemo<Region[]>(() => {
    const byName = new Map<string, Region>();
    for (const w of workers ?? []) {
      const r = byName.get(w.region) ?? {
        name: w.region,
        probes: [],
        online: 0,
        monitors: 0,
        spooled: 0,
        lastSeen: null,
      };
      r.probes.push(w);
      if (w.online) r.online += 1;
      r.monitors += w.active_monitors;
      r.spooled += w.spooled_results;
      if (w.last_seen_at && (!r.lastSeen || w.last_seen_at > r.lastSeen)) r.lastSeen = w.last_seen_at;
      byName.set(w.region, r);
    }
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [workers]);

  const online = workers?.filter((w) => w.online).length ?? 0;
  const now = Date.now();
  const empty = workers !== null && workers.length === 0;

  const actionsFor = (w: WorkerItem) =>
    (w.org_id !== null || isServerAdmin) && (
      <Menu
        label={`Actions for probe ${w.name}`}
        triggerLabel={`More actions for ${w.name}`}
        triggerClassName="pg-icon-btn"
        align="end"
        items={[
          {
            label: "Revoke probe",
            icon: Trash2,
            danger: true,
            onSelect: () => {
              setDeleteError(null);
              setToDelete(w);
            },
          },
        ]}
      >
        <MoreHorizontal className="h-4 w-4" />
      </Menu>
    );

  const capsToggle = (w: WorkerItem, controls: string) =>
    w.capabilities.length === 0 ? (
      <span style={{ color: "var(--p-muted)" }}>Not reported</span>
    ) : (
      <button
        type="button"
        className="ops-disclose"
        aria-expanded={expanded.has(w.id)}
        aria-controls={controls}
        title={w.capabilities.map(capabilityLabel).join(", ")}
        onClick={() => toggle(w.id)}
      >
        <span className="pg-num">{w.capabilities.length}</span>
        <span>{w.capabilities.length === 1 ? "kind" : "kinds"}</span>
        <ChevronDown aria-hidden="true" />
      </button>
    );

  const probeExtra = (w: WorkerItem) => (
    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-8">
      <div className="min-w-0">
        <div className="mb-1.5 text-[12px]" style={{ color: "var(--p-muted)" }}>
          Check kinds it runs
        </div>
        <Capabilities w={w} />
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-[13px] sm:grid-cols-[repeat(2,auto)]">
        <dt style={{ color: "var(--p-muted)" }}>Spooled results</dt>
        <dt style={{ color: "var(--p-muted)" }}>Added</dt>
        <dd className="pg-num">{formatCount(w.spooled_results)}</dd>
        <dd className="tabular-nums">{formatDateTime(w.created_at)}</dd>
      </dl>
    </div>
  );

  return (
    <div className="pg-enter space-y-5">
      <PageHeader
        title="Probes"
        description="Rust probe agents keep a WebSocket open to Uptime, pick up assignments in under a second and spool results to disk while offline."
        actions={
          !empty && (
            <button type="button" onClick={openCreate} className="pg-btn pg-btn--primary">
              <span>Add probe</span>
              <ArrowGlyph />
            </button>
          )
        }
      />

      {loadError && (
        <div
          className="pg-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3"
          style={{ borderColor: "var(--st-down-line)" }}
        >
          <p role="alert" className="text-[13.5px]" style={{ color: "var(--st-down)" }}>
            {loadError}
          </p>
          <button type="button" onClick={load} className="pg-btn pg-btn--secondary pg-btn--compact">
            <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      )}

      {workers === null ? (
        <div aria-busy="true" aria-label="Loading probes" className="space-y-5">
          <div className="pg-panel overflow-hidden">
            <div className="pg-panel__head">
              <div className="pg-skeleton h-4 w-24" />
            </div>
            <div className="ops-cells">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="space-y-2.5 p-4">
                  <div className="pg-skeleton h-4 w-28" />
                  <div className="pg-skeleton h-3.5 w-40" />
                  <div className="pg-skeleton h-3.5 w-32" />
                </div>
              ))}
            </div>
          </div>
          <div className="pg-panel overflow-hidden">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="flex items-center gap-6 border-b px-4 py-3 last:border-b-0"
                style={{ borderColor: "var(--p-line)" }}
              >
                <div className="pg-skeleton h-4 w-28" />
                <div className="pg-skeleton h-4 w-24" />
                <div className="pg-skeleton hidden h-4 w-40 sm:block" />
              </div>
            ))}
          </div>
        </div>
      ) : empty ? (
        <section aria-label="Registered probes" className="pg-panel">
          <EmptyState
            icon={Server}
            title="No probes yet"
            action={
              <button type="button" onClick={openCreate} className="pg-btn pg-btn--primary">
                <span>Add probe</span>
                <ArrowGlyph />
              </button>
            }
          >
            Add a probe, then run the generated Docker or binary command on any host. It connects
            back and starts checking your monitors from its region.
          </EmptyState>
        </section>
      ) : (
        <>
          {/* Regions overview */}
          <section aria-labelledby="regions-title" className="pg-panel overflow-hidden">
            <div className="pg-panel__head">
              <h2 id="regions-title" className="pg-section-title">
                Regions
              </h2>
              <span className="text-[12.5px]" style={{ color: "var(--p-muted)" }}>
                <span className="pg-num">{regions.length}</span>{" "}
                {regions.length === 1 ? "region" : "regions"},{" "}
                <span className="pg-num">{online}</span> of{" "}
                <span className="pg-num">{workers.length}</span> probes online
              </span>
            </div>
            <ul className="ops-cells">
              {regions.map((r) => {
                const mark = regionMark(r);
                return (
                  <li key={r.name} className="space-y-3 px-4 py-3.5">
                    <div className="flex items-center justify-between gap-3">
                      <span className="pg-num truncate text-[14px] font-medium">{r.name}</span>
                      <span className="pg-state" data-state={mark.state}>
                        <StatusGlyph state={mark.state} />
                        {mark.label}
                      </span>
                    </div>
                    <dl className="grid grid-cols-3 gap-2">
                      <div className="min-w-0">
                        <dt className="text-[12px]" style={{ color: "var(--p-muted)" }}>
                          Monitors
                        </dt>
                        <dd className="pg-num text-[15px]">{formatCount(r.monitors)}</dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-[12px]" style={{ color: "var(--p-muted)" }}>
                          Spooled
                        </dt>
                        <dd
                          className="pg-num text-[15px]"
                          style={r.spooled > 0 ? { color: "var(--st-warn)" } : undefined}
                        >
                          {formatCount(r.spooled)}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-[12px]" style={{ color: "var(--p-muted)" }}>
                          Last seen
                        </dt>
                        <dd
                          className="truncate text-[13px] leading-[22px]"
                          title={r.lastSeen ? formatDateTime(r.lastSeen) : undefined}
                        >
                          {r.lastSeen ? relativeTime(r.lastSeen) : "Never"}
                        </dd>
                      </div>
                    </dl>
                    <ul className="space-y-1 border-t pt-2.5" style={{ borderColor: "var(--p-line)" }}>
                      {r.probes.map((w) => {
                        const s = probeState(w, now);
                        return (
                          <li
                            key={w.id}
                            className="flex items-center justify-between gap-2 text-[12.5px]"
                            title={`${s.word}${s.since ? `, ${s.since}` : ""}`}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <StatusGlyph state={s.state} size={8} />
                              <span className="pg-num truncate">{w.name}</span>
                              <span className="sr-only">{s.word}</span>
                            </span>
                            <span className="pg-num shrink-0" style={{ color: "var(--p-muted)" }}>
                              {w.version ? `v${w.version}` : "no version"}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </li>
                );
              })}
            </ul>
          </section>

          {/* Probe table */}
          <section aria-labelledby="probes-title" className="pg-panel overflow-hidden">
            <div className="pg-panel__head">
              <h2 id="probes-title" className="pg-section-title">
                Registered probes
              </h2>
              <span className="pg-num text-[12.5px]" style={{ color: "var(--p-muted)" }}>
                {workers.length}
              </span>
            </div>

            <table className="pg-table hidden whitespace-nowrap lg:table">
              <thead>
                <tr>
                  <th scope="col">Probe</th>
                  <th scope="col">State</th>
                  <th scope="col">Region</th>
                  <th scope="col">Version</th>
                  <th scope="col" className="text-right">
                    Monitors
                  </th>
                  <th scope="col">Capabilities</th>
                  <th scope="col">Token</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {workers.map((w) => {
                  const st = probeState(w, now).state;
                  const open = expanded.has(w.id);
                  return (
                    <Fragment key={w.id}>
                      <tr
                        className={
                          st === "down" ? "ops-row-tint-down" : st === "pending" ? "ops-row-tint-pending" : undefined
                        }
                      >
                        <td className="py-2">
                          <span className="flex items-center gap-2">
                            <span className="pg-num font-medium">{w.name}</span>
                            <span className="pg-chip">{w.org_id === null ? "Global" : "Workspace"}</span>
                          </span>
                          <span
                            className={`mt-0.5 block max-w-[220px] truncate text-[12px] ${w.hostname ? "pg-num" : ""}`}
                            style={{ color: "var(--p-muted)" }}
                            title={w.hostname ? `Hostname ${w.hostname}` : undefined}
                          >
                            {w.hostname ?? "Hostname not reported"}
                          </span>
                        </td>
                        <td className="py-2">
                          <ProbeState w={w} now={now} twoLine />
                        </td>
                        <td className="pg-num">{w.region}</td>
                        <td className="pg-num">
                          {w.version ? `v${w.version}` : <span style={{ color: "var(--p-muted)" }}>Unknown</span>}
                        </td>
                        <td className="pg-num text-right">{formatCount(w.active_monitors)}</td>
                        <td>{capsToggle(w, `probe-more-${w.id}`)}</td>
                        <td>
                          <span className="pg-num" style={{ color: "var(--p-muted)" }} title="Token prefix">
                            {w.token_prefix}...
                          </span>
                        </td>
                        <td className="w-[52px] text-right">{actionsFor(w)}</td>
                      </tr>
                      {open && (
                        <tr id={`probe-more-${w.id}`}>
                          <td colSpan={8} className="py-3" style={{ height: "auto", background: "var(--p-surface-2)" }}>
                            {probeExtra(w)}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>

            {/* Stacked records below 1024px */}
            <ul className="lg:hidden">
              {workers.map((w) => (
                <li key={w.id} className="ops-record">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="pg-num text-[14px] font-medium">{w.name}</span>
                        <span className="pg-chip">{w.org_id === null ? "Global" : "Workspace"}</span>
                      </div>
                      <ProbeState w={w} now={now} />
                    </div>
                    {actionsFor(w)}
                  </div>
                  <dl>
                    <div>
                      <dt>Region</dt>
                      <dd className="pg-num">{w.region}</dd>
                    </div>
                    <div>
                      <dt>Version</dt>
                      <dd className={w.version ? "pg-num" : ""}>{w.version ? `v${w.version}` : "Unknown"}</dd>
                    </div>
                    <div>
                      <dt>Active monitors</dt>
                      <dd className="pg-num">{formatCount(w.active_monitors)}</dd>
                    </div>
                    <div>
                      <dt>Hostname</dt>
                      <dd className={w.hostname ? "pg-num" : ""}>{w.hostname ?? "Not reported"}</dd>
                    </div>
                    <div>
                      <dt>Token</dt>
                      <dd className="pg-num">{w.token_prefix}...</dd>
                    </div>
                  </dl>
                  <div>
                    <span className="text-[12px]" style={{ color: "var(--p-muted)" }}>
                      Capabilities{" "}
                    </span>
                    {capsToggle(w, `probe-more-stack-${w.id}`)}
                  </div>
                  {expanded.has(w.id) && (
                    <div id={`probe-more-stack-${w.id}`} className="pg-panel-subtle p-3">
                      {probeExtra(w)}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title={created ? `Probe ${created.worker.name} added` : "Add probe"}
        description={
          created
            ? "Copy the token or a run command now. Uptime shows the token once; after you close this you need a new probe to get another."
            : "Uptime generates a one-time enrollment token and the command to start the probe."
        }
        width={created ? 640 : undefined}
      >
        {created ? (
          <div className="space-y-4">
            <CopyBlock id="probe-token" label="Enrollment token" value={created.token} />
            <CopyBlock id="probe-docker" label="Docker run command" value={created.docker_command} />
            <CopyBlock id="probe-cli" label="Standalone binary command" value={created.cli_command} />
            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="pg-btn pg-btn--primary"
              >
                I saved the token
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleCreate} className="space-y-4">
            <div>
              <label htmlFor="probe-name" className="pg-label">
                Probe name
              </label>
              <input
                id="probe-name"
                type="text"
                required
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="fra-edge-1"
                className="pg-input font-mono"
              />
            </div>
            <div>
              <label htmlFor="probe-region" className="pg-label">
                Region
              </label>
              <input
                id="probe-region"
                type="text"
                required
                value={region}
                onChange={(e) => setRegion(e.target.value.toLowerCase().replace(/\s+/g, "-"))}
                pattern="[a-z0-9._\-]+"
                maxLength={48}
                title="Lowercase letters, digits, hyphens, underscores or dots, e.g. eu-central"
                placeholder="eu-central"
                list="probe-region-options"
                aria-describedby="probe-region-hint"
                className="pg-input font-mono"
              />
              <datalist id="probe-region-options">
                {regions.map((r) => (
                  <option key={r.name} value={r.name} />
                ))}
              </datalist>
              <p id="probe-region-hint" className="pg-hint">
                Lowercase letters, digits and hyphens, e.g. eu-central. Used for multi-region
                quorum, so probes in the same location share one.
              </p>
            </div>

            {isServerAdmin && (
              <label
                className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-[var(--r-md)] border px-3.5 py-3 text-[14px]"
                style={{ borderColor: "var(--p-line)" }}
              >
                <input
                  type="checkbox"
                  checked={globalProbe}
                  onChange={(e) => setGlobalProbe(e.target.checked)}
                  className="pg-check mt-0.5"
                />
                <span>
                  <span className="block font-medium">Global shared probe</span>
                  <span className="block text-[13px]" style={{ color: "var(--p-muted)" }}>
                    Every organization on this instance can run checks on it.
                  </span>
                </span>
              </label>
            )}

            {error && (
              <p role="alert" className="text-[13.5px]" style={{ color: "var(--st-down)" }}>
                {error}
              </p>
            )}

            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="pg-btn pg-btn--secondary"
              >
                Cancel
              </button>
              <button type="submit" disabled={creating} className="pg-btn pg-btn--primary">
                {creating ? "Generating..." : "Generate token"}
              </button>
            </div>
          </form>
        )}
      </Dialog>

      <Dialog
        open={toDelete !== null}
        onClose={() => setToDelete(null)}
        title="Revoke probe"
        description={
          toDelete
            ? `${toDelete.name} loses its token, disconnects and stops running checks. This cannot be undone.`
            : undefined
        }
      >
        {deleteError && (
          <p role="alert" className="mb-3 text-[13.5px]" style={{ color: "var(--st-down)" }}>
            {deleteError}
          </p>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={() => setToDelete(null)} className="pg-btn pg-btn--secondary">
            Cancel
          </button>
          <button type="button" onClick={handleDelete} disabled={deleting} className="pg-btn pg-btn--danger">
            {deleting ? "Revoking..." : "Revoke probe"}
          </button>
        </div>
      </Dialog>
    </div>
  );
}
