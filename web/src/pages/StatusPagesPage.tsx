import {
  CalendarClock,
  ExternalLink,
  Globe,
  Lock,
  Mail,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowGlyph } from "../components/BrandMark";
import {
  type MaintenanceItem,
  type MonitorItem,
  type StatusPageItem,
  type SubscriberItem,
  api,
} from "../lib/api";

function toLocalDatetimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function StatusPagesPage() {
  const [pages, setPages] = useState<StatusPageItem[]>([]);
  const [monitors, setMonitors] = useState<MonitorItem[]>([]);
  const [maintenances, setMaintenances] = useState<MaintenanceItem[]>([]);

  // Create status page state
  const [slug, setSlug] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [customDomain, setCustomDomain] = useState("");
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [createPassword, setCreatePassword] = useState("");
  const [createPrecision, setCreatePrecision] = useState(2);
  const [selectedMonitors, setSelectedMonitors] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Customize / edit page state
  const [editingPage, setEditingPage] = useState<StatusPageItem | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [editDomain, setEditDomain] = useState("");
  const [editTheme, setEditTheme] = useState<"dark" | "light">("dark");
  const [editAccent, setEditAccent] = useState("");
  const [editLogo, setEditLogo] = useState("");
  const [editFooter, setEditFooter] = useState("");
  const [editCss, setEditCss] = useState("");
  const [editHidePowered, setEditHidePowered] = useState(false);
  const [editPassword, setEditPassword] = useState("");
  const [editClearPassword, setEditClearPassword] = useState(false);
  const [editPrecision, setEditPrecision] = useState(2);
  const [editErr, setEditErr] = useState<string | null>(null);
  const [editSaved, setEditSaved] = useState(false);

  // Subscribers drawer state
  const [subsPage, setSubsPage] = useState<StatusPageItem | null>(null);
  const [subs, setSubs] = useState<SubscriberItem[]>([]);

  // Maintenance window form state
  const [mwTitle, setMwTitle] = useState("");
  const [mwDesc, setMwDesc] = useState("");
  const [mwPageId, setMwPageId] = useState("");
  const [mwStart, setMwStart] = useState(() =>
    toLocalDatetimeInput(new Date(Date.now() + 15 * 60 * 1000)),
  );
  const [mwEnd, setMwEnd] = useState(() =>
    toLocalDatetimeInput(new Date(Date.now() + 75 * 60 * 1000)),
  );
  const [mwMonitors, setMwMonitors] = useState<string[]>([]);
  const [mwNotify, setMwNotify] = useState(true);
  const [mwErr, setMwErr] = useState<string | null>(null);

  const load = () => {
    api<StatusPageItem[]>("/api/v1/status-pages").then(setPages).catch(() => {});
    api<MonitorItem[]>("/api/v1/monitors").then(setMonitors).catch(() => {});
    api<MaintenanceItem[]>("/api/v1/maintenance")
      .then(setMaintenances)
      .catch(() => {});
  };
  useEffect(load, []);

  const toggleMonitor = (id: string) => {
    setSelectedMonitors((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const toggleMwMonitor = (id: string) => {
    setMwMonitors((prev) =>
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
          custom_domain: customDomain.trim() || null,
          theme,
          password: createPassword.trim() || null,
          uptime_precision: createPrecision,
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
      setCustomDomain("");
      setCreatePassword("");
      setCreatePrecision(2);
      setSelectedMonitors([]);
      load();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to create status page",
      );
    }
  };

  const openEditor = (p: StatusPageItem) => {
    setEditingPage(p);
    setEditTitle(p.title);
    setEditDesc(p.description ?? "");
    setEditDomain(p.custom_domain ?? "");
    setEditTheme(p.theme === "light" ? "light" : "dark");
    setEditAccent(p.accent_color ?? "");
    setEditLogo(p.logo_url ?? "");
    setEditFooter(p.footer_text ?? "");
    setEditCss(p.custom_css ?? "");
    setEditHidePowered(p.hide_powered_by);
    setEditPassword("");
    setEditClearPassword(false);
    setEditPrecision(p.uptime_precision ?? 2);
    setEditErr(null);
    setEditSaved(false);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPage) return;
    setEditErr(null);
    setEditSaved(false);
    try {
      const updated = await api<StatusPageItem>(
        `/api/v1/status-pages/${editingPage.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            title: editTitle,
            description: editDesc,
            custom_domain: editDomain,
            theme: editTheme,
            accent_color: editAccent,
            logo_url: editLogo,
            footer_text: editFooter,
            custom_css: editCss,
            hide_powered_by: editHidePowered,
            password: editPassword.trim() || null,
            clear_password: editClearPassword,
            uptime_precision: editPrecision,
          }),
        },
      );
      setEditingPage(updated);
      setEditPassword("");
      setEditClearPassword(false);
      setEditSaved(true);
      load();
    } catch (err) {
      setEditErr(err instanceof Error ? err.message : "Failed to update page");
    }
  };

  const openSubscribers = async (p: StatusPageItem) => {
    setSubsPage(p);
    try {
      const list = await api<SubscriberItem[]>(
        `/api/v1/status-pages/${p.id}/subscribers`,
      );
      setSubs(list);
    } catch {
      setSubs([]);
    }
  };

  const handleDeleteSubscriber = async (subId: string) => {
    if (!subsPage) return;
    await api(`/api/v1/status-pages/${subsPage.id}/subscribers/${subId}`, {
      method: "DELETE",
    });
    setSubs((prev) => prev.filter((s) => s.id !== subId));
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this status page?")) return;
    await api(`/api/v1/status-pages/${id}`, { method: "DELETE" });
    if (editingPage?.id === id) setEditingPage(null);
    if (subsPage?.id === id) setSubsPage(null);
    load();
  };

  const handleCreateMaintenance = async (e: React.FormEvent) => {
    e.preventDefault();
    setMwErr(null);
    try {
      await api("/api/v1/maintenance", {
        method: "POST",
        body: JSON.stringify({
          title: mwTitle,
          description: mwDesc.trim() || null,
          status_page_id: mwPageId || null,
          starts_at: new Date(mwStart).toISOString(),
          ends_at: new Date(mwEnd).toISOString(),
          monitor_ids: mwMonitors,
          notify_subscribers: mwNotify,
        }),
      });
      setMwTitle("");
      setMwDesc("");
      setMwMonitors([]);
      load();
    } catch (err) {
      setMwErr(
        err instanceof Error ? err.message : "Failed to schedule maintenance",
      );
    }
  };

  const handleDeleteMaintenance = async (id: string) => {
    if (!confirm("Cancel and delete this maintenance window?")) return;
    await api(`/api/v1/maintenance/${id}`, { method: "DELETE" });
    load();
  };

  const nowMs = Date.now();

  return (
    <div className="pg-enter space-y-6">
      <div>
        <h1 className="text-[28px] leading-[1.1] sm:text-[34px]">
          Status pages &amp; maintenance
        </h1>
        <p
          className="mt-1.5 text-[15px]"
          style={{ color: "var(--p-muted)" }}
        >
          Publish custom-domain status pages with tailored themes, schedule
          alert-suppressing maintenance windows, and notify email subscribers.
        </p>
      </div>

      {/* Create Status Page */}
      <form onSubmit={handleCreate} className="pg-panel space-y-5 p-6">
        <h2 className="text-[17px] font-medium">Create public status page</h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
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
            <label htmlFor="sp-domain" className="pg-label">
              Custom domain (optional)
            </label>
            <input
              id="sp-domain"
              type="text"
              value={customDomain}
              onChange={(e) => setCustomDomain(e.target.value.toLowerCase())}
              placeholder="status.example.com"
              className="pg-input font-mono"
            />
          </div>
          <div>
            <label htmlFor="sp-theme" className="pg-label">
              Default theme
            </label>
            <select
              id="sp-theme"
              value={theme}
              onChange={(e) => setTheme(e.target.value as "dark" | "light")}
              className="pg-input"
            >
              <option value="dark">Dark (forest)</option>
              <option value="light">Light</option>
            </select>
          </div>
          <div className="md:col-span-2">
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
          <div>
            <label htmlFor="sp-password" className="pg-label">
              Access password (optional)
            </label>
            <input
              id="sp-password"
              type="password"
              value={createPassword}
              onChange={(e) => setCreatePassword(e.target.value)}
              placeholder="Leave empty for public"
              className="pg-input"
            />
          </div>
          <div>
            <label htmlFor="sp-precision" className="pg-label">
              Uptime decimals
            </label>
            <select
              id="sp-precision"
              value={createPrecision}
              onChange={(e) => setCreatePrecision(Number(e.target.value))}
              className="pg-input"
            >
              <option value={0}>0 (99%)</option>
              <option value={1}>1 (99.9%)</option>
              <option value={2}>2 (99.95%)</option>
              <option value={3}>3 (99.950%)</option>
              <option value={4}>4 (99.9500%)</option>
            </select>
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

      {/* Status Pages List */}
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
                    style={{ color: p.accent_color || "var(--p-accent)" }}
                  />
                  <h3 className="text-[17px] font-medium">{p.title}</h3>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => openEditor(p)}
                    aria-label={`Customize ${p.title}`}
                    title="Customize domain, theme & password"
                    className="pg-icon-btn"
                  >
                    <SlidersHorizontal className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => openSubscribers(p)}
                    aria-label={`View subscribers for ${p.title}`}
                    title="Email & webhook subscribers"
                    className="pg-icon-btn"
                  >
                    <Mail className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(p.id)}
                    aria-label={`Delete status page ${p.title}`}
                    className="pg-icon-btn"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
              {p.description && (
                <p
                  className="mt-1.5 text-[14px]"
                  style={{ color: "var(--p-muted)" }}
                >
                  {p.description}
                </p>
              )}
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                {p.password_protected && (
                  <span
                    className="pg-chip inline-flex items-center gap-1"
                    style={{ color: "var(--st-warn)" }}
                  >
                    <Lock className="h-3 w-3" />
                    Password protected
                  </span>
                )}
                {p.custom_domain && (
                  <span className="pg-chip">{p.custom_domain}</span>
                )}
                <span className="pg-chip capitalize">{p.theme}</span>
                <span className="pg-chip font-mono">
                  {p.uptime_precision ?? 2}d precision
                </span>
                {p.accent_color && (
                  <span className="pg-chip inline-flex items-center gap-1.5">
                    <span
                      className="h-2.5 w-2.5 rounded-full"
                      style={{ backgroundColor: p.accent_color }}
                    />
                    {p.accent_color}
                  </span>
                )}
              </div>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <Link
                  to={`/status/${p.slug}`}
                  className="pg-btn pg-btn--primary pg-btn--compact"
                >
                  <span>Open /status/{p.slug}</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </Link>
                {!p.password_protected && (
                  <>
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
                  </>
                )}
              </div>
            </div>
          </article>
        ))}
      </div>

      {/* Custom Domain, Theme & Password Customization Panel */}
      {editingPage && (
        <form onSubmit={handleSaveEdit} className="pg-panel space-y-5 p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-[17px] font-medium">
                Customize &ldquo;{editingPage.title}&rdquo;
              </h2>
              <p className="mt-1 text-[14px]" style={{ color: "var(--p-muted)" }}>
                Point a CNAME record from your custom domain to this PulseGrid
                host; requests matching the Host header resolve automatically.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setEditingPage(null)}
              aria-label="Close customization panel"
              className="pg-icon-btn"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <label htmlFor="ed-title" className="pg-label">
                Title
              </label>
              <input
                id="ed-title"
                type="text"
                required
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                className="pg-input"
              />
            </div>
            <div>
              <label htmlFor="ed-domain" className="pg-label">
                Custom domain
              </label>
              <input
                id="ed-domain"
                type="text"
                value={editDomain}
                onChange={(e) => setEditDomain(e.target.value.toLowerCase())}
                placeholder="status.yourdomain.com"
                className="pg-input font-mono"
              />
            </div>
            <div>
              <label htmlFor="ed-theme" className="pg-label">
                Default theme
              </label>
              <select
                id="ed-theme"
                value={editTheme}
                onChange={(e) =>
                  setEditTheme(e.target.value as "dark" | "light")
                }
                className="pg-input"
              >
                <option value="dark">Dark</option>
                <option value="light">Light</option>
              </select>
            </div>

            <div>
              <label htmlFor="ed-accent" className="pg-label">
                Accent color hex (optional)
              </label>
              <input
                id="ed-accent"
                type="text"
                value={editAccent}
                onChange={(e) => setEditAccent(e.target.value)}
                placeholder="#c6f19d"
                className="pg-input font-mono"
              />
            </div>
            <div>
              <label htmlFor="ed-logo" className="pg-label">
                Logo image URL (optional)
              </label>
              <input
                id="ed-logo"
                type="url"
                value={editLogo}
                onChange={(e) => setEditLogo(e.target.value)}
                placeholder="https://example.com/logo.svg"
                className="pg-input"
              />
            </div>
            <div>
              <label htmlFor="ed-footer" className="pg-label">
                Footer text (optional)
              </label>
              <input
                id="ed-footer"
                type="text"
                value={editFooter}
                onChange={(e) => setEditFooter(e.target.value)}
                placeholder="© 2026 Caloptreyx Infrastructure"
                className="pg-input"
              />
            </div>
            <div>
              <label htmlFor="ed-precision" className="pg-label">
                Uptime decimal precision
              </label>
              <select
                id="ed-precision"
                value={editPrecision}
                onChange={(e) => setEditPrecision(Number(e.target.value))}
                className="pg-input"
              >
                <option value={0}>0 (99%)</option>
                <option value={1}>1 (99.9%)</option>
                <option value={2}>2 (99.95%)</option>
                <option value={3}>3 (99.950%)</option>
                <option value={4}>4 (99.9500%)</option>
              </select>
            </div>
            <div>
              <label htmlFor="ed-password" className="pg-label">
                {editingPage.password_protected
                  ? "Replace access password"
                  : "Set access password (Argon2id)"}
              </label>
              <input
                id="ed-password"
                type="password"
                value={editPassword}
                onChange={(e) => {
                  setEditPassword(e.target.value);
                  if (e.target.value) setEditClearPassword(false);
                }}
                placeholder={
                  editingPage.password_protected
                    ? "Leave blank to keep current"
                    : "Min 4 characters"
                }
                className="pg-input"
              />
            </div>
            <div className="flex items-end">
              {editingPage.password_protected && (
                <label className="flex min-h-[44px] items-center gap-2 text-[14px]">
                  <input
                    type="checkbox"
                    checked={editClearPassword}
                    onChange={(e) => {
                      setEditClearPassword(e.target.checked);
                      if (e.target.checked) setEditPassword("");
                    }}
                    className="h-4 w-4 accent-[#c6f19d]"
                  />
                  <span style={{ color: "var(--st-warn)" }}>
                    Remove password protection
                  </span>
                </label>
              )}
            </div>
            <div className="md:col-span-3">
              <label htmlFor="ed-desc" className="pg-label">
                Description
              </label>
              <input
                id="ed-desc"
                type="text"
                value={editDesc}
                onChange={(e) => setEditDesc(e.target.value)}
                className="pg-input"
              />
            </div>
            <div className="md:col-span-3">
              <label htmlFor="ed-css" className="pg-label">
                Custom CSS (optional)
              </label>
              <textarea
                id="ed-css"
                rows={3}
                value={editCss}
                onChange={(e) => setEditCss(e.target.value)}
                placeholder="header { border-bottom-width: 2px; }"
                className="pg-input min-h-[90px] py-2.5 font-mono text-[13px]"
              />
            </div>
          </div>

          <label className="flex items-center gap-2.5 text-[14px]">
            <input
              type="checkbox"
              checked={editHidePowered}
              onChange={(e) => setEditHidePowered(e.target.checked)}
              className="h-4 w-4 accent-[#c6f19d]"
            />
            <span style={{ color: "var(--p-muted)" }}>
              Hide &ldquo;Monitored with PulseGrid&rdquo; footer credit
            </span>
          </label>

          {editErr && (
            <p
              role="alert"
              className="text-[14px]"
              style={{ color: "var(--st-down)" }}
            >
              {editErr}
            </p>
          )}
          {editSaved && (
            <p
              role="status"
              className="text-[14px]"
              style={{ color: "var(--st-up)" }}
            >
              Status page customization saved.
            </p>
          )}

          <button type="submit" className="pg-btn pg-btn--primary">
            <span>Save customization</span>
            <ArrowGlyph />
          </button>
        </form>
      )}

      {/* Subscribers Viewer */}
      {subsPage && (
        <section className="pg-panel space-y-4 p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-[17px] font-medium">
                Subscribers — {subsPage.title} ({subs.length})
              </h2>
              <p className="mt-1 text-[14px]" style={{ color: "var(--p-muted)" }}>
                Email and HMAC-signed webhook subscribers receive incident
                open, update, resolution, and maintenance notifications.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSubsPage(null)}
              aria-label="Close subscribers panel"
              className="pg-icon-btn"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {subs.length === 0 ? (
            <p className="text-[14px]" style={{ color: "var(--p-muted)" }}>
              No subscribers yet.
            </p>
          ) : (
            <div
              className="divide-y rounded-[6px] border"
              style={{ borderColor: "var(--p-line)" }}
            >
              {subs.map((s) => {
                const target =
                  s.subscriber_type === "webhook"
                    ? s.webhook_url || "Webhook"
                    : s.email || "Email";
                return (
                  <div
                    key={s.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                    style={{ borderColor: "var(--p-line)" }}
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="pg-chip uppercase">
                          {s.subscriber_type}
                        </span>
                        <span className="truncate font-mono text-[14px]">
                          {target}
                        </span>
                      </div>
                      <div
                        className="mt-0.5 text-[12px]"
                        style={{ color: "var(--p-muted)" }}
                      >
                        Subscribed {new Date(s.created_at).toLocaleString()}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteSubscriber(s.id)}
                      aria-label={`Remove subscriber ${target}`}
                      className="pg-icon-btn"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Scheduled Maintenance Windows (Auto-Suppression) */}
      <section className="pg-panel space-y-5 p-6">
        <div className="flex items-center gap-2.5">
          <CalendarClock
            className="h-5 w-5"
            style={{ color: "var(--st-info)" }}
          />
          <div>
            <h2 className="text-[17px] font-medium">
              Scheduled maintenance windows
            </h2>
            <p className="text-[14px]" style={{ color: "var(--p-muted)" }}>
              Automatically suppresses false-positive incidents and alerts for
              selected monitors (or the entire organization) during planned work.
            </p>
          </div>
        </div>

        <form onSubmit={handleCreateMaintenance} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
            <div className="lg:col-span-2">
              <label htmlFor="mw-title" className="pg-label">
                Maintenance title
              </label>
              <input
                id="mw-title"
                type="text"
                required
                value={mwTitle}
                onChange={(e) => setMwTitle(e.target.value)}
                placeholder="Database primary kernel upgrade"
                className="pg-input"
              />
            </div>
            <div>
              <label htmlFor="mw-start" className="pg-label">
                Starts at
              </label>
              <input
                id="mw-start"
                type="datetime-local"
                required
                value={mwStart}
                onChange={(e) => setMwStart(e.target.value)}
                className="pg-input font-mono text-[13px]"
              />
            </div>
            <div>
              <label htmlFor="mw-end" className="pg-label">
                Ends at
              </label>
              <input
                id="mw-end"
                type="datetime-local"
                required
                value={mwEnd}
                onChange={(e) => setMwEnd(e.target.value)}
                className="pg-input font-mono text-[13px]"
              />
            </div>
            <div className="lg:col-span-2">
              <label htmlFor="mw-desc" className="pg-label">
                Notes for status page &amp; subscribers (optional)
              </label>
              <input
                id="mw-desc"
                type="text"
                value={mwDesc}
                onChange={(e) => setMwDesc(e.target.value)}
                placeholder="Expected 2-minute failover with zero data loss."
                className="pg-input"
              />
            </div>
            <div className="lg:col-span-2">
              <label htmlFor="mw-page" className="pg-label">
                Display on status page
              </label>
              <select
                id="mw-page"
                value={mwPageId}
                onChange={(e) => setMwPageId(e.target.value)}
                className="pg-input"
              >
                <option value="">All org status pages</option>
                {pages.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title} (/status/{p.slug})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {monitors.length > 0 && (
            <div>
              <div className="pg-label">
                Affected monitors (leave unselected to suppress all org
                monitors)
              </div>
              <div className="flex flex-wrap gap-2">
                {monitors.map((m) => {
                  const active = mwMonitors.includes(m.id);
                  return (
                    <button
                      key={m.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleMwMonitor(m.id)}
                      className="min-h-[36px] rounded-[4px] border px-3 text-[13px] font-medium transition"
                      style={{
                        borderColor: active
                          ? "var(--st-info-line)"
                          : "var(--p-line-strong)",
                        backgroundColor: active
                          ? "var(--st-info-bg)"
                          : "var(--p-bg)",
                        color: active ? "var(--st-info)" : "var(--p-muted)",
                      }}
                    >
                      {m.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <label className="flex items-center gap-2.5 text-[14px]">
            <input
              type="checkbox"
              checked={mwNotify}
              onChange={(e) => setMwNotify(e.target.checked)}
              className="h-4 w-4 accent-[#c6f19d]"
            />
            <span style={{ color: "var(--p-muted)" }}>
              Email status page subscribers about this maintenance window
            </span>
          </label>

          {mwErr && (
            <p
              role="alert"
              className="text-[14px]"
              style={{ color: "var(--st-down)" }}
            >
              {mwErr}
            </p>
          )}

          <button type="submit" className="pg-btn pg-btn--primary">
            <span>Schedule maintenance</span>
            <ArrowGlyph />
          </button>
        </form>

        {maintenances.length > 0 && (
          <div
            className="divide-y rounded-[6px] border"
            style={{ borderColor: "var(--p-line)" }}
          >
            {maintenances.map((mw) => {
              const startMs = new Date(mw.starts_at).getTime();
              const endMs = new Date(mw.ends_at).getTime();
              const state =
                nowMs >= startMs && nowMs <= endMs
                  ? "active"
                  : nowMs < startMs
                    ? "upcoming"
                    : "completed";
              return (
                <div
                  key={mw.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                  style={{ borderColor: "var(--p-line)" }}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[15px] font-medium">
                        {mw.title}
                      </span>
                      <span
                        className="rounded-[4px] border px-2 py-0.5 font-mono text-[12px] capitalize"
                        style={
                          state === "active"
                            ? {
                                color: "var(--st-info)",
                                borderColor: "var(--st-info-line)",
                                backgroundColor: "var(--st-info-bg)",
                              }
                            : state === "upcoming"
                              ? {
                                  color: "var(--st-warn)",
                                  borderColor: "var(--st-warn-line)",
                                  backgroundColor: "var(--st-warn-bg)",
                                }
                              : {
                                  color: "var(--p-muted)",
                                  borderColor: "var(--p-line)",
                                }
                        }
                      >
                        {state}
                      </span>
                      <span className="pg-chip">
                        {mw.monitor_ids.length === 0
                          ? "All monitors"
                          : `${mw.monitor_ids.length} monitor${mw.monitor_ids.length === 1 ? "" : "s"}`}
                      </span>
                    </div>
                    {mw.description && (
                      <p
                        className="mt-1 text-[13px]"
                        style={{ color: "var(--p-muted)" }}
                      >
                        {mw.description}
                      </p>
                    )}
                    <div
                      className="mt-1 font-mono text-[12px]"
                      style={{ color: "var(--p-muted)" }}
                    >
                      {new Date(mw.starts_at).toLocaleString()} —{" "}
                      {new Date(mw.ends_at).toLocaleString()}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteMaintenance(mw.id)}
                    aria-label={`Delete maintenance ${mw.title}`}
                    className="pg-icon-btn"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
