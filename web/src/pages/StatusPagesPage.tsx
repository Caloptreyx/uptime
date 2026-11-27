import { ExternalLink, Globe, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowGlyph } from "../components/BrandMark";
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
      setError(
        err instanceof Error ? err.message : "Failed to create status page",
      );
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this status page?")) return;
    await api(`/api/v1/status-pages/${id}`, { method: "DELETE" });
    load();
  };

  return (
    <div className="pg-enter space-y-6">
      <div>
        <h1 className="text-[28px] leading-[1.1] sm:text-[34px]">
          Status pages
        </h1>
        <p
          className="mt-1.5 text-[15px]"
          style={{ color: "var(--p-muted)" }}
        >
          Publish public status pages with 90-day uptime bars, SVG badges, RSS
          feeds, and email subscribers.
        </p>
      </div>

      <form onSubmit={handleCreate} className="pg-panel space-y-5 p-6">
        <h2 className="text-[17px] font-medium">Create public status page</h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <label htmlFor="sp-title" className="pg-label">
              Page title
            </label>
            <input
              id="sp-title"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Production Cloud Status"
              className="pg-input"
            />
          </div>
          <div>
            <label htmlFor="sp-slug" className="pg-label">
              URL slug
            </label>
            <input
              id="sp-slug"
              type="text"
              required
              value={slug}
              onChange={(e) => setSlug(e.target.value.toLowerCase())}
              placeholder="production"
              className="pg-input font-mono"
            />
          </div>
          <div>
            <label htmlFor="sp-desc" className="pg-label">
              Description (optional)
            </label>
            <input
              id="sp-desc"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Live availability for core services"
              className="pg-input"
            />
          </div>
        </div>

        {monitors.length > 0 && (
          <div>
            <div className="pg-label">Monitors to include</div>
            <div className="flex flex-wrap gap-2">
              {monitors.map((m) => {
                const active = selectedMonitors.includes(m.id);
                return (
                  <button
                    key={m.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleMonitor(m.id)}
                    className="min-h-[38px] rounded-[4px] border px-3 text-[13px] font-medium transition"
                    style={{
                      borderColor: active
                        ? "var(--st-up-line)"
                        : "var(--p-line-strong)",
                      backgroundColor: active
                        ? "var(--p-active)"
                        : "var(--p-bg)",
                      color: active ? "var(--p-accent)" : "var(--p-muted)",
                    }}
                  >
                    {m.name}
                  </button>
                );
              })}
            </div>
          </div>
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

        <button type="submit" className="pg-btn pg-btn--primary">
          <span>Create status page</span>
          <ArrowGlyph />
        </button>
      </form>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {pages.map((p) => (
          <article
            key={p.id}
            className="pg-card-interactive flex flex-col justify-between p-5"
          >
            <div>
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <Globe
                    className="h-4 w-4 shrink-0"
                    style={{ color: "var(--p-accent)" }}
                  />
                  <h3 className="text-[17px] font-medium">{p.title}</h3>
                </div>
                <button
                  type="button"
                  onClick={() => handleDelete(p.id)}
                  aria-label={`Delete status page ${p.title}`}
                  className="pg-icon-btn"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
              {p.description && (
                <p
                  className="mt-1.5 text-[14px]"
                  style={{ color: "var(--p-muted)" }}
                >
                  {p.description}
                </p>
              )}
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <Link
                  to={`/status/${p.slug}`}
                  className="pg-btn pg-btn--primary pg-btn--compact"
                >
                  <span>Open /status/{p.slug}</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </Link>
                <a
                  href={`/status/${p.slug}/badge.svg`}
                  target="_blank"
                  rel="noreferrer"
                  className="pg-btn pg-btn--secondary pg-btn--compact"
                >
                  SVG badge
                </a>
                <a
                  href={`/status/${p.slug}/rss.xml`}
                  target="_blank"
                  rel="noreferrer"
                  className="pg-btn pg-btn--secondary pg-btn--compact"
                >
                  RSS
                </a>
                <a
                  href={`/status/${p.slug}/summary.json`}
                  target="_blank"
                  rel="noreferrer"
                  className="pg-btn pg-btn--secondary pg-btn--compact font-mono"
                >
                  JSON
                </a>
              </div>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
