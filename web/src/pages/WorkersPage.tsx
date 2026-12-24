import { MoreHorizontal, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { useConfirm } from "../components/Confirm";
import { CopyField } from "../components/CopyField";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { Menu } from "../components/Menu";
import { Notice } from "../components/Notice";
import { PageHeader } from "../components/PageHeader";
import { StatusGlyph, StatusText, type UiState } from "../components/StatusBadge";
import { type WorkerItem, api } from "../lib/api";
import { formatCount, formatDateTime, plural } from "../lib/format";
import { getMonitorTypeMeta } from "../lib/monitor-types";
import { formatDuration, relativeTime } from "../lib/time";
import "../styles/probes.css";

interface CreatedProbe {
  worker: WorkerItem;
  token: string;
  docker_command: string;
  cli_command: string;
}

/** Connection state of one probe: a state, a word and since when. */
function probeState(w: WorkerItem, now: number): { state: UiState; text: string; title: string } {
  if (w.online) {
    return {
      state: "up",
      text: w.last_seen_at ? `Online, seen ${relativeTime(w.last_seen_at)}` : "Online",
      title: w.last_seen_at ? `Last seen ${formatDateTime(w.last_seen_at)}` : "",
    };
  }
  if (w.last_seen_at) {
    return {
      state: "down",
      text: `Offline for ${formatDuration(now - new Date(w.last_seen_at).getTime())}`,
      title: `Last seen ${formatDateTime(w.last_seen_at)}`,
    };
  }
  return { state: "pending", text: "Never connected", title: `Added ${formatDateTime(w.created_at)}` };
}

interface Region {
  name: string;
  probes: WorkerItem[];
}

function regionState({ probes }: Region): { state: UiState; label: string } {
  const online = probes.filter((w) => w.online).length;
  if (online === probes.length) return { state: "up", label: "Checking" };
  if (online > 0) return { state: "degraded", label: `${online} of ${probes.length} probes online` };
  if (probes.some((w) => w.last_seen_at)) return { state: "down", label: "No probe online" };
  return { state: "pending", label: "Waiting for its first probe" };
}

/** Where checks leave from: one plate per region, its probes as stops on the region's line. */
export function WorkersPage({ isServerAdmin, liveTick }: { isServerAdmin: boolean; liveTick: number }) {
  const [workers, setWorkers] = useState<WorkerItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [ask, confirmDialog] = useConfirm();

  const load = () => {
    api<WorkerItem[]>("/api/v1/workers")
      .then((rows) => {
        setWorkers(rows);
        setError(null);
      })
      .catch((err: unknown) => {
        setWorkers((prev) => prev ?? []);
        setError(err instanceof Error ? err.message : "Could not load the probes");
      });
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: a live event reloads the list
  useEffect(load, [liveTick]);

  const regions = useMemo<Region[]>(() => {
    const byName = new Map<string, WorkerItem[]>();
    for (const w of workers ?? []) {
      const list = byName.get(w.region);
      if (list) list.push(w);
      else byName.set(w.region, [w]);
    }
    return [...byName]
      .map(([name, probes]) => ({ name, probes }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [workers]);

  const online = workers?.filter((w) => w.online).length ?? 0;
  const now = Date.now();
  const add = (
    <button type="button" onClick={() => setAdding(true)} className="pg-btn pg-btn--primary">
      Add probe
    </button>
  );

  return (
    <div className="space-y-7">
      <PageHeader
        title="Probes"
        description={
          workers && workers.length > 0
            ? `${online} of ${plural(workers.length, "probe")} online in ${plural(regions.length, "region")}. A probe that loses the connection keeps checking and sends its results later.`
            : "Small agents that run your checks from wherever you place them."
        }
        actions={workers !== null && workers.length > 0 && add}
      />

      {error && (
        <Notice
          tone="down"
          action={
            <button type="button" onClick={load} className="pg-btn pg-btn--secondary pg-btn--compact">
              Try again
            </button>
          }
        >
          {error}
        </Notice>
      )}

      {workers === null ? (
        <div className="space-y-3" role="status" aria-label="Loading probes">
          <div className="pg-skeleton h-36" />
          <div className="pg-skeleton h-36" />
        </div>
      ) : workers.length === 0 ? (
        !error && (
          <div className="pg-panel">
            <EmptyState title="No probe is running" action={add}>
              Add one, then start it with a single command on any host. It connects back and checks your monitors from
              its region.
            </EmptyState>
          </div>
        )
      ) : (
        <ul className="space-y-3">
          {regions.map((r) => {
            const at = regionState(r);
            return (
              <li key={r.name} className="pg-panel rg">
                <div className="rg__sign">
                  <h2 className="rg__name">{r.name}</h2>
                  <StatusText state={at.state} label={at.label} className="!whitespace-normal" />
                </div>
                <ul className="rg__probes">
                  {r.probes.map((w) => {
                    const s = probeState(w, now);
                    return (
                      <li key={w.id} className="rg__probe" data-state={s.state}>
                        <span className="rg__stop">
                          <StatusGlyph state={s.state} size={12} />
                        </span>
                        <div className="rg__who">
                          <h3 className="flex flex-wrap items-center gap-x-2 text-[18px] leading-tight">
                            {w.name}
                            {w.org_id === null && <span className="pg-chip">Shared</span>}
                          </h3>
                          <p title={s.title}>{s.text}</p>
                        </div>
                        <dl className="rg__facts">
                          <div>
                            <dt>Monitors</dt>
                            <dd>{formatCount(w.active_monitors)}</dd>
                          </div>
                          <div>
                            <dt>Unsent results</dt>
                            <dd style={w.spooled_results > 0 ? { color: "var(--st-warn)" } : undefined}>
                              {formatCount(w.spooled_results)}
                            </dd>
                          </div>
                          <div>
                            <dt>Version</dt>
                            <dd>{w.version ?? "Unknown"}</dd>
                          </div>
                        </dl>
                        <details className="rg__more">
                          <summary className="pg-link">Details</summary>
                          <dl className="mt-3 grid gap-x-8 gap-y-3 sm:grid-cols-3">
                            <div>
                              <dt className="pg-muted">Host</dt>
                              <dd className="[overflow-wrap:anywhere]">{w.hostname ?? "Not reported"}</dd>
                            </div>
                            <div>
                              <dt className="pg-muted">Token</dt>
                              <dd className="font-mono">{w.token_prefix}...</dd>
                            </div>
                            <div>
                              <dt className="pg-muted">Added</dt>
                              <dd>{formatDateTime(w.created_at)}</dd>
                            </div>
                            <div className="sm:col-span-3">
                              <dt className="pg-muted">Checks it can run</dt>
                              <dd className="mt-1 flex flex-wrap gap-1.5">
                                {w.capabilities.length === 0
                                  ? "Not reported"
                                  : w.capabilities.map((c) => (
                                      <span key={c} className="pg-chip">
                                        {getMonitorTypeMeta(c).label}
                                      </span>
                                    ))}
                              </dd>
                            </div>
                          </dl>
                        </details>
                        {(w.org_id !== null || isServerAdmin) && (
                          <Menu
                            label={`Actions for ${w.name}`}
                            triggerLabel={`More actions for ${w.name}`}
                            triggerClassName="pg-icon-btn rg__menu"
                            align="end"
                            items={[
                              {
                                label: "Revoke probe",
                                icon: Trash2,
                                danger: true,
                                onSelect: () =>
                                  ask({
                                    title: `Revoke ${w.name}?`,
                                    body: "Its token stops working, so it disconnects and runs no more checks. This cannot be undone.",
                                    action: "Revoke probe",
                                    run: async () => {
                                      await api(`/api/v1/workers/${w.id}`, { method: "DELETE" });
                                      load();
                                    },
                                  }),
                              },
                            ]}
                          >
                            <MoreHorizontal aria-hidden="true" />
                          </Menu>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </li>
            );
          })}
        </ul>
      )}

      <AddProbeDialog
        open={adding}
        onClose={() => setAdding(false)}
        onAdded={load}
        regions={regions.map((r) => r.name)}
        isServerAdmin={isServerAdmin}
      />
      {confirmDialog}
    </div>
  );
}

/** Name and place a probe; the same dialog then shows its token and start commands, once. */
function AddProbeDialog({
  open,
  onClose,
  onAdded,
  regions,
  isServerAdmin,
}: {
  open: boolean;
  onClose: () => void;
  onAdded: () => void;
  regions: string[];
  isServerAdmin: boolean;
}) {
  const [name, setName] = useState("");
  const [region, setRegion] = useState("us-east");
  const [shared, setShared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedProbe | null>(null);

  const close = () => {
    setCreated(null);
    setError(null);
    onClose();
  };

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      setCreated(
        await api<CreatedProbe>("/api/v1/workers", {
          method: "POST",
          body: JSON.stringify({ name, region, global: shared }),
        }),
      );
      setName("");
      setShared(false);
      onAdded();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the probe");
    } finally {
      setBusy(false);
    }
  };

  if (created) {
    return (
      <Dialog
        open={open}
        onClose={close}
        sticky
        title={`Start ${created.worker.name}`}
        description="Run one of these commands on the host. Uptime shows the token this once; a lost token means a new probe."
        width={720}
      >
        <div className="space-y-4">
          <CopyField label="With Docker" value={created.docker_command} />
          <CopyField label="As a binary" value={created.cli_command} />
          <CopyField label="Token on its own" value={created.token} />
          <div className="flex justify-end">
            <button type="button" onClick={close} className="pg-btn pg-btn--primary">
              I saved the token
            </button>
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onClose={close} title="Add probe" description="Next you get the command that starts it.">
      <form onSubmit={create} className="space-y-4">
        <div>
          <label htmlFor="probe-name" className="pg-label">
            Name
          </label>
          <input
            id="probe-name"
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="fra-edge-1"
            className="pg-input"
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
            className="pg-input"
          />
          <datalist id="probe-region-options">
            {regions.map((r) => (
              <option key={r} value={r} />
            ))}
          </datalist>
          <p id="probe-region-hint" className="pg-hint">
            Probes in one place share a region. Monitors can ask several regions to agree before they alert.
          </p>
        </div>
        {isServerAdmin && (
          <label className="flex min-h-[44px] cursor-pointer items-start gap-3">
            <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} className="pg-check mt-0.5" />
            <span>
              Share it with every organization
              <span className="pg-muted block">All organizations on this server can run checks on it.</span>
            </span>
          </label>
        )}
        {error && (
          <p role="alert" className="pg-field-error">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={close} className="pg-btn pg-btn--secondary">
            Cancel
          </button>
          <button type="submit" disabled={busy} className="pg-btn pg-btn--primary">
            {busy ? "Creating" : "Create probe"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
