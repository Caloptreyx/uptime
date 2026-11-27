import { Check, Copy, Globe2, Server, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { ArrowGlyph } from "../components/BrandMark";
import { type WorkerItem, api } from "../lib/api";

interface CreatedWorkerResp {
  worker: WorkerItem;
  token: string;
  docker_command: string;
  cli_command: string;
}

export function WorkersPage({
  isServerAdmin,
  liveTick,
}: {
  isServerAdmin: boolean;
  liveTick: number;
}) {
  const [workers, setWorkers] = useState<WorkerItem[]>([]);
  const [name, setName] = useState("");
  const [region, setRegion] = useState("us-east");
  const [globalProbe, setGlobalProbe] = useState(false);
  const [created, setCreated] = useState<CreatedWorkerResp | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    api<WorkerItem[]>("/api/v1/workers").then(setWorkers).catch(() => {});
  };
  useEffect(load, [liveTick]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const resp = await api<CreatedWorkerResp>("/api/v1/workers", {
        method: "POST",
        body: JSON.stringify({ name, region, global: globalProbe }),
      });
      setCreated(resp);
      setName("");
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create probe");
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Revoke and delete this probe worker?")) return;
    await api(`/api/v1/workers/${id}`, { method: "DELETE" });
    load();
  };

  const copyText = (key: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopied(key);
    setTimeout(() => setCopied(null), 1800);
  };

  return (
    <div className="pg-enter space-y-6">
      <div>
        <h1 className="text-[28px] leading-[1.1] sm:text-[34px]">
          Distributed probes
        </h1>
        <p
          className="mt-1.5 text-[15px]"
          style={{ color: "var(--p-muted)" }}
        >
          Rust probe agents connected over persistent WebSockets with sub-second
          assignment sync and disk spooling.
        </p>
      </div>

      {/* Enroll New Worker */}
      <form onSubmit={handleCreate} className="pg-panel space-y-4 p-6">
        <h2 className="text-[17px] font-medium">Enroll new probe</h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <label htmlFor="probe-name" className="pg-label">
              Probe name
            </label>
            <input
              id="probe-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="fra-edge-1"
              className="pg-input font-mono"
            />
          </div>
          <div>
            <label htmlFor="probe-region" className="pg-label">
              Region identifier
            </label>
            <input
              id="probe-region"
              type="text"
              required
              value={region}
              onChange={(e) => setRegion(e.target.value)}
              placeholder="eu-central"
              className="pg-input font-mono"
            />
          </div>
          <div className="flex items-end">
            <button type="submit" className="pg-btn pg-btn--primary w-full">
              <span>Generate token</span>
              <ArrowGlyph />
            </button>
          </div>
        </div>

        {isServerAdmin && (
          <label
            className="inline-flex min-h-[40px] cursor-pointer items-center gap-2.5 rounded-[4px] border px-3.5 text-[14px]"
            style={{
              borderColor: "var(--st-warn-line)",
              backgroundColor: "var(--st-warn-bg)",
              color: "var(--st-warn)",
            }}
          >
            <input
              type="checkbox"
              checked={globalProbe}
              onChange={(e) => setGlobalProbe(e.target.checked)}
            />
            <span>Global shared probe (available to all organizations)</span>
          </label>
        )}

        {error && (
          <p
            role="alert"
            className="text-[14px]"
            style={{ color: "var(--st-down)" }}
          >
            {error}
          </p>
        )}
      </form>

      {/* One-time Enrollment Instructions */}
      {created && (
        <section
          className="space-y-4 rounded-[8px] border p-6"
          style={{
            borderColor: "var(--st-up-line)",
            backgroundColor: "var(--st-up-bg)",
          }}
        >
          <h2
            className="text-[16px] font-medium"
            style={{ color: "var(--st-up)" }}
          >
            Probe “{created.worker.name}” enrolled — store this token now (shown
            once)
          </h2>

          <div>
            <div className="pg-label">Docker run command</div>
            <div className="flex items-start gap-2">
              <pre
                className="flex-1 overflow-x-auto rounded-[4px] border p-3.5 font-mono text-[13px]"
                style={{
                  backgroundColor: "var(--p-bg)",
                  borderColor: "var(--p-line)",
                  color: "var(--p-ink)",
                }}
              >
                {created.docker_command}
              </pre>
              <button
                type="button"
                aria-label="Copy Docker command"
                onClick={() => copyText("docker", created.docker_command)}
                className="pg-btn pg-btn--secondary h-11 w-11 p-0"
              >
                {copied === "docker" ? (
                  <Check
                    className="h-4 w-4"
                    style={{ color: "var(--p-accent)" }}
                  />
                ) : (
                  <Copy className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>

          <div>
            <div className="pg-label">Standalone binary command</div>
            <div className="flex items-start gap-2">
              <pre
                className="flex-1 overflow-x-auto rounded-[4px] border p-3.5 font-mono text-[13px]"
                style={{
                  backgroundColor: "var(--p-bg)",
                  borderColor: "var(--p-line)",
                  color: "var(--p-ink)",
                }}
              >
                {created.cli_command}
              </pre>
              <button
                type="button"
                aria-label="Copy standalone binary command"
                onClick={() => copyText("cli", created.cli_command)}
                className="pg-btn pg-btn--secondary h-11 w-11 p-0"
              >
                {copied === "cli" ? (
                  <Check
                    className="h-4 w-4"
                    style={{ color: "var(--p-accent)" }}
                  />
                ) : (
                  <Copy className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Fleet Ledger */}
      <section
        aria-label="Registered probes"
        className="pg-panel divide-y overflow-hidden"
        style={{ borderColor: "var(--p-line)" }}
      >
        {workers.length === 0 ? (
          <div
            className="px-6 py-12 text-center text-[15px]"
            style={{ color: "var(--p-muted)" }}
          >
            No probe workers registered yet.
          </div>
        ) : (
          workers.map((w) => (
            <div
              key={w.id}
              className="flex flex-wrap items-center justify-between gap-4 px-5 py-4"
              style={{ borderColor: "var(--p-line)" }}
            >
              <div className="flex items-center gap-3.5">
                <div
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[4px] border"
                  style={{
                    borderColor: w.online
                      ? "var(--st-up-line)"
                      : "var(--p-line)",
                    backgroundColor: w.online
                      ? "var(--st-up-bg)"
                      : "var(--p-bg)",
                    color: w.online ? "var(--st-up)" : "var(--p-muted)",
                  }}
                >
                  <Server className="h-4 w-4" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[15px] font-medium">{w.name}</span>
                    <span className="pg-chip">{w.region}</span>
                    {w.org_id === null && (
                      <span
                        className="inline-flex items-center gap-1 rounded-[4px] border px-2 py-0.5 font-mono text-[12px]"
                        style={{
                          color: "var(--st-warn)",
                          borderColor: "var(--st-warn-line)",
                          backgroundColor: "var(--st-warn-bg)",
                        }}
                      >
                        <Globe2 className="h-3 w-3" /> Global
                      </span>
                    )}
                  </div>
                  <div
                    className="mt-1 font-mono text-[12px]"
                    style={{ color: "var(--p-muted)" }}
                  >
                    Token {w.token_prefix}… · Active monitors:{" "}
                    {w.active_monitors} · Spooled: {w.spooled_results}
                    {w.version ? ` · v${w.version}` : ""}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-3">
                <span
                  className="inline-flex items-center gap-2 rounded-[4px] border px-2.5 py-1 text-[13px] font-medium"
                  style={{
                    color: w.online ? "var(--st-up)" : "var(--p-muted)",
                    borderColor: w.online
                      ? "var(--st-up-line)"
                      : "var(--p-line)",
                    backgroundColor: w.online
                      ? "var(--st-up-bg)"
                      : "var(--p-hover)",
                  }}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{
                      backgroundColor: w.online
                        ? "var(--st-up)"
                        : "var(--p-muted)",
                    }}
                    aria-hidden="true"
                  />
                  {w.online ? "Connected" : "Offline"}
                </span>
                {(w.org_id !== null || isServerAdmin) && (
                  <button
                    type="button"
                    onClick={() => handleDelete(w.id)}
                    aria-label={`Revoke probe ${w.name}`}
                    className="pg-icon-btn"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </section>
    </div>
  );
}
