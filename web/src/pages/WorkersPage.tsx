import { Check, Copy, Globe2, MoreHorizontal, Server, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { ArrowGlyph } from "../components/BrandMark";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { Menu } from "../components/Menu";
import { PageHeader } from "../components/PageHeader";
import { type WorkerItem, api } from "../lib/api";
import { relativeTime } from "../lib/time";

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
        <pre
          aria-labelledby={`${id}-label`}
          className="min-w-0 flex-1 overflow-x-auto whitespace-pre rounded-[4px] border p-3 font-mono text-[13px] leading-[1.55]"
          style={{
            backgroundColor: "var(--p-bg)",
            borderColor: "var(--p-line)",
            color: "var(--p-ink)",
          }}
        >
          {value}
        </pre>
        <button
          type="button"
          aria-label={copied ? `${label} copied` : `Copy ${label.toLowerCase()}`}
          onClick={copy}
          className="pg-btn pg-btn--secondary h-11 w-11 shrink-0 p-0"
        >
          {copied ? (
            <Check className="h-4 w-4" style={{ color: "var(--p-accent)" }} />
          ) : (
            <Copy className="h-4 w-4" />
          )}
        </button>
      </div>
      {failed && (
        <p role="alert" className="mt-1.5 text-[13px]" style={{ color: "var(--st-down)" }}>
          Copy failed. Select the text and copy it by hand.
        </p>
      )}
      <span className="sr-only" aria-live="polite">
        {copied ? "Copied to clipboard" : ""}
      </span>
    </div>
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

  const online = workers?.filter((w) => w.online).length ?? 0;

  return (
    <div className="pg-enter space-y-6">
      <PageHeader
        title="Probes"
        description="Rust probe agents keep a WebSocket open to Uptime, pick up assignments in under a second and spool results to disk while offline."
        actions={
          <button type="button" onClick={openCreate} className="pg-btn pg-btn--primary">
            <span>Add probe</span>
            <ArrowGlyph />
          </button>
        }
      />

      <section aria-labelledby="probes-title" className="pg-panel overflow-hidden">
        <div
          className="flex flex-wrap items-baseline justify-between gap-2 border-b px-5 py-4"
          style={{ borderColor: "var(--p-line)" }}
        >
          <h2 id="probes-title" className="pg-section-title">
            Registered probes
          </h2>
          {workers && workers.length > 0 && (
            <span className="text-[13px]" style={{ color: "var(--p-muted)" }}>
              <span className="font-mono tabular-nums">{online}</span> of{" "}
              <span className="font-mono tabular-nums">{workers.length}</span> online
            </span>
          )}
        </div>

        {loadError && (
          <p role="alert" className="px-5 pt-4 text-[14px]" style={{ color: "var(--st-down)" }}>
            {loadError}
          </p>
        )}

        {workers === null ? (
          <ul aria-busy="true" aria-label="Loading probes">
            {[0, 1].map((i) => (
              <li
                key={i}
                className="flex items-center gap-4 border-b px-5 py-5 last:border-b-0"
                style={{ borderColor: "var(--p-line)" }}
              >
                <div className="pg-skeleton h-10 w-10" />
                <div className="flex-1 space-y-2">
                  <div className="pg-skeleton h-4 w-40" />
                  <div className="pg-skeleton h-3.5 w-72 max-w-full" />
                </div>
              </li>
            ))}
          </ul>
        ) : workers.length === 0 ? (
          <div className="p-4">
            <EmptyState
              icon={Server}
              title="No probes yet"
              action={
                <button type="button" onClick={openCreate} className="pg-btn pg-btn--primary">
                  Add probe
                </button>
              }
            >
              Add a probe, then run the generated Docker or binary command on any host. It
              connects back and starts checking your monitors from its region.
            </EmptyState>
          </div>
        ) : (
          <ul className="divide-y" style={{ borderColor: "var(--p-line)" }}>
            {workers.map((w) => {
              const canDelete = w.org_id !== null || isServerAdmin;
              const tone = w.online ? "up" : "muted";
              const stats: Array<{ label: string; value: string; mono?: boolean }> = [
                { label: "Hostname", value: w.hostname ?? "Not reported", mono: !!w.hostname },
                { label: "Version", value: w.version ? `v${w.version}` : "Unknown", mono: !!w.version },
                { label: "Active monitors", value: String(w.active_monitors), mono: true },
                { label: "Spooled results", value: String(w.spooled_results), mono: true },
                {
                  label: "Last seen",
                  value: w.last_seen_at ? relativeTime(w.last_seen_at) : "Never",
                },
              ];
              return (
                <li
                  key={w.id}
                  className="relative flex flex-col gap-4 px-5 py-4 lg:flex-row lg:items-center"
                  style={{ borderColor: "var(--p-line)" }}
                >
                  <div className={`flex min-w-0 items-start gap-3.5 lg:w-[300px] lg:shrink-0 lg:pr-0 ${canDelete ? "pr-12" : ""}`}>
                    <div
                      aria-hidden="true"
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[4px] border"
                      style={{
                        borderColor: tone === "up" ? "var(--st-up-line)" : "var(--p-line)",
                        backgroundColor: tone === "up" ? "var(--st-up-bg)" : "var(--p-bg)",
                        color: tone === "up" ? "var(--st-up)" : "var(--p-muted)",
                      }}
                    >
                      <Server className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-[15px] font-medium">{w.name}</span>
                        <span
                          className="inline-flex items-center gap-1.5 text-[13px] font-medium"
                          style={{ color: tone === "up" ? "var(--st-up)" : "var(--p-muted)" }}
                        >
                          <span
                            aria-hidden="true"
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: "currentColor" }}
                          />
                          {w.online ? "Online" : "Offline"}
                        </span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <span className="pg-chip">{w.region}</span>
                        {w.org_id === null && (
                          <span
                            className="inline-flex items-center gap-1 rounded-[4px] border px-2 py-0.5 text-[12px] font-medium"
                            style={{
                              color: "var(--st-warn)",
                              borderColor: "var(--st-warn-line)",
                              backgroundColor: "var(--st-warn-bg)",
                            }}
                          >
                            <Globe2 className="h-3 w-3" aria-hidden="true" /> Global
                          </span>
                        )}
                        <span
                          className="font-mono text-[12px]"
                          style={{ color: "var(--p-muted)" }}
                          title="Token prefix"
                        >
                          {w.token_prefix}...
                        </span>
                      </div>
                    </div>
                  </div>

                  <dl className="grid flex-1 grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 lg:grid-cols-5">
                    {stats.map((s) => (
                      <div key={s.label} className="min-w-0">
                        <dt className="text-[13px]" style={{ color: "var(--p-muted)" }}>
                          {s.label}
                        </dt>
                        <dd
                          className={`mt-0.5 truncate text-[14px] ${s.mono ? "font-mono tabular-nums" : ""}`}
                          title={s.label === "Last seen" && w.last_seen_at ? new Date(w.last_seen_at).toLocaleString() : s.value}
                        >
                          {s.value}
                        </dd>
                      </div>
                    ))}
                  </dl>

                  {canDelete && (
                    <div className="absolute right-3 top-3 lg:static">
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
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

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
                aria-describedby="probe-region-hint"
                className="pg-input font-mono"
              />
              <p id="probe-region-hint" className="mt-1.5 text-[13px]" style={{ color: "var(--p-muted)" }}>
                Lowercase letters, digits and hyphens, e.g. eu-central. Used for multi-region
                quorum, so probes in the same location share one.
              </p>
            </div>

            {isServerAdmin && (
              <label className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-[4px] border px-3.5 py-3 text-[14px]" style={{ borderColor: "var(--p-line)" }}>
                <input
                  type="checkbox"
                  checked={globalProbe}
                  onChange={(e) => setGlobalProbe(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[var(--p-action)]"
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
              <p role="alert" className="text-[14px]" style={{ color: "var(--st-down)" }}>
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
          <p role="alert" className="mb-3 text-[14px]" style={{ color: "var(--st-down)" }}>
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
