import { Check, Copy, Globe2, Plus, Server, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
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
      setError(err instanceof Error ? err.message : "Failed to create worker");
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
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Distributed Probes</h1>
        <p className="text-sm text-slate-400">
          Lightweight Rust probes connected over persistent WebSockets with sub-second assignment sync and disk spooling.
        </p>
      </div>

      {/* Enroll New Worker */}
      <form
        onSubmit={handleCreate}
        className="rounded-xl border border-slate-800 bg-slate-900/50 p-5 space-y-4"
      >
        <div className="text-sm font-semibold text-white">Enroll New Probe</div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Probe name (e.g. fra-edge-1)"
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
          <input
            type="text"
            required
            value={region}
            onChange={(e) => setRegion(e.target.value)}
            placeholder="Region (e.g. eu-central)"
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
          {isServerAdmin && (
            <label className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-200">
              <input
                type="checkbox"
                checked={globalProbe}
                onChange={(e) => setGlobalProbe(e.target.checked)}
              />
              Global shared probe (all orgs)
            </label>
          )}
          <button
            type="submit"
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
          >
            <Plus className="h-4 w-4" /> Generate Token
          </button>
        </div>
        {error && <p className="text-xs text-rose-400">{error}</p>}
      </form>

      {/* One-time Enrollment Instructions */}
      {created && (
        <div className="space-y-3 rounded-xl border border-emerald-500/40 bg-emerald-500/5 p-5">
          <div className="text-sm font-semibold text-emerald-300">
            Probe "{created.worker.name}" created — save this token now (shown once)
          </div>
          <div>
            <div className="mb-1 text-xs text-slate-400">Docker Run Command</div>
            <div className="flex items-start gap-2">
              <pre className="flex-1 overflow-x-auto rounded-lg bg-slate-950 p-3 font-mono text-xs text-slate-200">
                {created.docker_command}
              </pre>
              <button
                type="button"
                onClick={() => copyText("docker", created.docker_command)}
                className="rounded-lg border border-slate-700 bg-slate-900 p-2 text-slate-300"
              >
                {copied === "docker" ? (
                  <Check className="h-4 w-4 text-emerald-400" />
                ) : (
                  <Copy className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>
          <div>
            <div className="mb-1 text-xs text-slate-400">Standalone Binary Command</div>
            <div className="flex items-start gap-2">
              <pre className="flex-1 overflow-x-auto rounded-lg bg-slate-950 p-3 font-mono text-xs text-slate-200">
                {created.cli_command}
              </pre>
              <button
                type="button"
                onClick={() => copyText("cli", created.cli_command)}
                className="rounded-lg border border-slate-700 bg-slate-900 p-2 text-slate-300"
              >
                {copied === "cli" ? (
                  <Check className="h-4 w-4 text-emerald-400" />
                ) : (
                  <Copy className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fleet Table */}
      <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/40 divide-y divide-slate-800/80">
        {workers.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            No probe workers registered yet.
          </div>
        ) : (
          workers.map((w) => (
            <div
              key={w.id}
              className="flex flex-wrap items-center justify-between gap-4 px-5 py-4"
            >
              <div className="flex items-center gap-3">
                <div
                  className={`flex h-9 w-9 items-center justify-center rounded-lg border ${
                    w.online
                      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                      : "border-slate-800 bg-slate-900 text-slate-500"
                  }`}
                >
                  <Server className="h-4 w-4" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-white">{w.name}</span>
                    <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-xs text-sky-300">
                      {w.region}
                    </span>
                    {w.org_id === null && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase text-amber-300">
                        <Globe2 className="h-3 w-3" /> Global
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 text-xs text-slate-500">
                    Token {w.token_prefix}… · Active monitors: {w.active_monitors} · Spooled:{" "}
                    {w.spooled_results}
                    {w.version ? ` · v${w.version}` : ""}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-4">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                    w.online
                      ? "bg-emerald-500/10 text-emerald-300"
                      : "bg-slate-800 text-slate-400"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      w.online ? "bg-emerald-400 animate-pulse" : "bg-slate-500"
                    }`}
                  />
                  {w.online ? "Connected" : "Offline"}
                </span>
                {(w.org_id !== null || isServerAdmin) && (
                  <button
                    type="button"
                    onClick={() => handleDelete(w.id)}
                    className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
