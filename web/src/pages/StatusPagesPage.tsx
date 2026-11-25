import { ExternalLink, Globe, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { type MonitorItem, type StatusPageItem, api } from "../lib/api";

export function StatusPagesPage() {
  const [pages, setPages] = useState<StatusPageItem[]>([]);
  const [monitors, setMonitors] = useState<MonitorItem[]>([]);
  const [slug, setSlug] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [selectedMonitors, setSelectedMonitors] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    api<StatusPageItem[]>("/api/v1/status-pages").then(setPages).catch(() => {});
    api<MonitorItem[]>("/api/v1/monitors").then(setMonitors).catch(() => {});
  };
  useEffect(load, []);

  const toggleMonitor = (id: string) => {
    setSelectedMonitors((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api("/api/v1/status-pages", {
        method: "POST",
        body: JSON.stringify({
          slug,
          title,
          description: description.trim() || null,
          monitors: selectedMonitors.map((mid, idx) => ({
            monitor_id: mid,
            group_name: "Core Services",
            sort_order: idx,
          })),
        }),
      });
      setSlug("");
      setTitle("");
      setDescription("");
      setSelectedMonitors([]);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create status page");
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this status page?")) return;
    await api(`/api/v1/status-pages/${id}`, { method: "DELETE" });
    load();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Status Pages</h1>
        <p className="text-sm text-slate-400">
          Public status pages with 90-day uptime bars, embeddable SVG badges, RSS feeds, and email subscribers.
        </p>
      </div>

      <form
        onSubmit={handleCreate}
        className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/50 p-5"
      >
        <div className="text-sm font-semibold text-white">Create Public Status Page</div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <input
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Title (e.g. Acme Cloud Status)"
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
          <input
            type="text"
            required
            value={slug}
            onChange={(e) => setSlug(e.target.value.toLowerCase())}
            placeholder="Slug (e.g. acme)"
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Short description (optional)"
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
        </div>

        {monitors.length > 0 && (
          <div>
            <div className="mb-2 text-xs text-slate-400">
              Select monitors to display:
            </div>
            <div className="flex flex-wrap gap-2">
              {monitors.map((m) => {
                const active = selectedMonitors.includes(m.id);
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => toggleMonitor(m.id)}
                    className={`rounded-lg border px-3 py-1 text-xs transition ${
                      active
                        ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                        : "border-slate-700 bg-slate-950 text-slate-400 hover:text-white"
                    }`}
                  >
                    {m.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {error && <p className="text-xs text-rose-400">{error}</p>}

        <button
          type="submit"
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
        >
          <Plus className="h-4 w-4" /> Create Status Page
        </button>
      </form>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {pages.map((p) => (
          <div
            key={p.id}
            className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-900/40 p-5"
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Globe className="h-4 w-4 text-emerald-400" />
                  <span className="font-semibold text-white">{p.title}</span>
                </div>
                <button
                  type="button"
                  onClick={() => handleDelete(p.id)}
                  className="rounded p-1 text-slate-500 hover:text-rose-400"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
              {p.description && (
                <p className="mt-1 text-xs text-slate-400">{p.description}</p>
              )}
              <div className="mt-3 flex flex-wrap gap-2 text-xs">
                <Link
                  to={`/status/${p.slug}`}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-2.5 py-1 font-medium text-emerald-300 hover:bg-emerald-500/25"
                >
                  Open /status/{p.slug} <ExternalLink className="h-3 w-3" />
                </Link>
                <a
                  href={`/status/${p.slug}/badge.svg`}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-lg border border-slate-700 px-2.5 py-1 text-slate-300 hover:text-white"
                >
                  SVG Badge
                </a>
                <a
                  href={`/status/${p.slug}/rss.xml`}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-lg border border-slate-700 px-2.5 py-1 text-slate-300 hover:text-white"
                >
                  RSS
                </a>
                <a
                  href={`/status/${p.slug}/summary.json`}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-lg border border-slate-700 px-2.5 py-1 text-slate-300 hover:text-white"
                >
                  JSON
                </a>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
