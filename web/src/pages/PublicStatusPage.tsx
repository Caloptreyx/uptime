import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Moon,
  Rss,
  Sun,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { ArrowGlyph, BrandMark } from "../components/BrandMark";
import { StatusBadge } from "../components/StatusBadge";
import { type PublicStatusPayload, api } from "../lib/api";

export function PublicStatusPage({
  initialData,
}: {
  initialData?: PublicStatusPayload;
}) {
  const { slug: routeSlug } = useParams();
  const [data, setData] = useState<PublicStatusPayload | null>(
    initialData ?? null,
  );
  const [err, setErr] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [subErr, setSubErr] = useState<string | null>(null);
  const [themeOverride, setThemeOverride] = useState<"dark" | "light" | null>(
    null,
  );

  useEffect(() => {
    if (initialData) {
      setData(initialData);
      return;
    }
    if (!routeSlug) return;
    api<PublicStatusPayload>(`/api/v1/public/status/${routeSlug}`)
      .then(setData)
      .catch((e) => setErr(e.message));
  }, [routeSlug, initialData]);

  const activeSlug = data?.slug ?? routeSlug;
  const activeTheme =
    themeOverride ?? (data?.theme === "light" ? "light" : "dark");

  const handleSubscribe = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSlug || !email.trim()) return;
    setSubErr(null);
    setSubmitting(true);
    try {
      await api(`/api/v1/public/status/${activeSlug}/subscribe`, {
        method: "POST",
        body: JSON.stringify({ email }),
      });
      setSubscribed(true);
      setEmail("");
    } catch (e) {
      setSubErr(e instanceof Error ? e.message : "Could not subscribe");
    } finally {
      setSubmitting(false);
    }
  };

  if (err) {
    return (
      <div
        className="flex min-h-screen items-center justify-center px-6 text-[15px]"
        style={{ backgroundColor: "var(--p-bg)", color: "var(--p-muted)" }}
      >
        Status page not found.
      </div>
    );
  }

  if (!data) {
    return (
      <div
        className="flex min-h-screen items-center justify-center gap-3 px-6 text-[15px]"
        style={{ backgroundColor: "var(--p-bg)", color: "var(--p-muted)" }}
      >
        <BrandMark size={22} />
        <span>Loading status page</span>
      </div>
    );
  }

  const bannerMap: Record<
    string,
    { color: string; bg: string; border: string; label: string }
  > = {
    operational: {
      color: "var(--st-up)",
      bg: "var(--st-up-bg)",
      border: "var(--st-up-line)",
      label: "All systems operational",
    },
    degraded_performance: {
      color: "var(--st-warn)",
      bg: "var(--st-warn-bg)",
      border: "var(--st-warn-line)",
      label: "Degraded system performance",
    },
    under_maintenance: {
      color: "var(--st-info)",
      bg: "var(--st-info-bg)",
      border: "var(--st-info-line)",
      label: "Scheduled maintenance in progress",
    },
    major_outage: {
      color: "var(--st-down)",
      bg: "var(--st-down-bg)",
      border: "var(--st-down-line)",
      label: "Major service outage",
    },
  };
  const banner = bannerMap[data.overall_status] ?? bannerMap.operational;

  const groups = data.components.reduce<
    Record<string, typeof data.components>
  >((acc, comp) => {
    acc[comp.group_name] = acc[comp.group_name] || [];
    acc[comp.group_name].push(comp);
    return acc;
  }, {});

  const accentStyle: React.CSSProperties = data.accent_color
    ? ({
        backgroundColor: "var(--p-bg)",
        color: "var(--p-ink)",
        "--p-accent": data.accent_color,
        "--p-action": data.accent_color,
      } as React.CSSProperties)
    : { backgroundColor: "var(--p-bg)", color: "var(--p-ink)" };

  return (
    <div
      data-theme={activeTheme === "light" ? "light" : undefined}
      className="min-h-screen"
      style={accentStyle}
    >
      {data.custom_css && <style>{data.custom_css}</style>}

      <a className="pg-skip-link" href="#status-main">
        Skip to content
      </a>

      {/* Header bar */}
      <header
        className="border-b"
        style={{
          backgroundColor: "var(--p-surface)",
          borderColor: "var(--p-line)",
        }}
      >
        <div className="mx-auto flex max-w-[920px] flex-wrap items-center justify-between gap-4 px-5 py-5 sm:px-8">
          <div className="flex items-center gap-3">
            {data.logo_url ? (
              <img
                src={data.logo_url}
                alt={`${data.title} logo`}
                className="h-7 w-7 rounded-[4px] object-contain"
              />
            ) : (
              <BrandMark size={28} />
            )}
            <div>
              <h1 className="text-[22px] leading-[1.15] tracking-[-0.03em]">
                {data.title}
              </h1>
              {data.description && (
                <p
                  className="mt-0.5 text-[14px]"
                  style={{ color: "var(--p-muted)" }}
                >
                  {data.description}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <a
              href={`/status/${data.slug}/rss.xml`}
              className="pg-btn pg-btn--secondary pg-btn--compact"
            >
              <Rss className="h-3.5 w-3.5" />
              <span>RSS</span>
            </a>
            <a
              href={`/status/${data.slug}/summary.json`}
              className="pg-btn pg-btn--secondary pg-btn--compact font-mono"
            >
              JSON
            </a>
            <button
              type="button"
              onClick={() =>
                setThemeOverride(activeTheme === "light" ? "dark" : "light")
              }
              aria-label={
                activeTheme === "light"
                  ? "Switch to dark appearance"
                  : "Switch to light appearance"
              }
              className="pg-icon-btn border"
              style={{ borderColor: "var(--p-line-strong)" }}
            >
              {activeTheme === "light" ? (
                <Moon className="h-4 w-4" />
              ) : (
                <Sun className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>
      </header>

      <main
        id="status-main"
        className="pg-enter mx-auto max-w-[920px] space-y-8 px-5 py-8 sm:px-8 sm:py-10"
      >
        {/* Overall status headline band */}
        <section
          aria-label="Current overall status"
          className="flex flex-wrap items-center justify-between gap-4 rounded-[8px] border px-6 py-5"
          style={{
            backgroundColor: banner.bg,
            borderColor: banner.border,
          }}
        >
          <div
            className="flex items-center gap-3 text-[20px] font-medium tracking-[-0.02em]"
            style={{ color: banner.color }}
          >
            {data.overall_status === "operational" ? (
              <CheckCircle2 className="h-5 w-5 shrink-0" />
            ) : (
              <AlertTriangle className="h-5 w-5 shrink-0" />
            )}
            <span>{banner.label}</span>
          </div>
          <span
            className="font-mono text-[13px] tabular-nums"
            style={{ color: "var(--p-muted)" }}
          >
            Updated {new Date(data.updated_at).toLocaleTimeString()}
          </span>
        </section>

        {/* Active Incidents */}
        {data.active_incidents.length > 0 && (
          <section
            aria-labelledby="public-active-incidents"
            className="space-y-3"
          >
            <h2
              id="public-active-incidents"
              className="text-[18px] font-medium"
              style={{ color: "var(--st-down)" }}
            >
              Active incidents
            </h2>
            <div
              className="divide-y overflow-hidden rounded-[8px] border"
              style={{
                borderColor: "var(--st-down-line)",
                backgroundColor: "var(--st-down-bg)",
              }}
            >
              {data.active_incidents.map((inc) => (
                <article
                  key={inc.id}
                  className="p-5"
                  style={{ borderColor: "var(--st-down-line)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-[16px] font-medium">{inc.title}</h3>
                    <span
                      className="rounded-[4px] border px-2 py-0.5 font-mono text-[12px] capitalize"
                      style={{
                        color: "var(--st-down)",
                        borderColor: "var(--st-down-line)",
                      }}
                    >
                      {inc.status}
                    </span>
                  </div>
                  {inc.cause && (
                    <p
                      className="mt-2 text-[15px] leading-[1.55]"
                      style={{ color: "var(--p-ink)" }}
                    >
                      {inc.cause}
                    </p>
                  )}
                  <p
                    className="mt-2 font-mono text-[13px]"
                    style={{ color: "var(--p-muted)" }}
                  >
                    Started {new Date(inc.started_at).toLocaleString()}
                  </p>
                </article>
              ))}
            </div>
          </section>
        )}

        {/* Scheduled Maintenances */}
        {data.maintenances && data.maintenances.length > 0 && (
          <section aria-labelledby="public-maintenance" className="space-y-3">
            <h2
              id="public-maintenance"
              className="flex items-center gap-2 text-[18px] font-medium"
              style={{ color: "var(--st-info)" }}
            >
              <CalendarClock className="h-4 w-4" />
              Scheduled maintenance
            </h2>
            <div
              className="divide-y overflow-hidden rounded-[8px] border"
              style={{
                borderColor: "var(--st-info-line)",
                backgroundColor: "var(--st-info-bg)",
              }}
            >
              {data.maintenances.map((mw) => (
                <div key={mw.id} className="p-5">
                  <div className="text-[16px] font-medium">{mw.title}</div>
                  {mw.description && (
                    <p
                      className="mt-1 text-[14px]"
                      style={{ color: "var(--p-muted)" }}
                    >
                      {mw.description}
                    </p>
                  )}
                  <div
                    className="mt-2 font-mono text-[13px]"
                    style={{ color: "var(--st-info)" }}
                  >
                    {new Date(mw.starts_at).toLocaleString()} —{" "}
                    {new Date(mw.ends_at).toLocaleString()}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Component Groups with 90-day uptime bars */}
        {Object.entries(groups).map(([groupName, comps]) => (
          <section key={groupName} className="pg-panel overflow-hidden">
            <div
              className="flex items-center justify-between border-b px-5 py-3.5"
              style={{ borderColor: "var(--p-line)" }}
            >
              <h2 className="text-[16px] font-medium">{groupName}</h2>
              <span
                className="font-mono text-[13px]"
                style={{ color: "var(--p-muted)" }}
              >
                90-day history
              </span>
            </div>

            <div
              className="divide-y"
              style={{ borderColor: "var(--p-line)" }}
            >
              {comps.map((c) => (
                <div
                  key={c.monitor_id}
                  className="space-y-3 px-5 py-4"
                  style={{ borderColor: "var(--p-line)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="text-[15px] font-medium">{c.name}</span>
                    <div className="flex items-center gap-3">
                      <span
                        className="font-mono text-[13px] tabular-nums"
                        style={{ color: "var(--p-muted)" }}
                      >
                        {c.uptime_90d != null
                          ? `${c.uptime_90d.toFixed(2)}% uptime`
                          : "No history yet"}
                      </span>
                      <StatusBadge status={c.status} />
                    </div>
                  </div>

                  <div>
                    <div
                      className="flex h-7 items-end gap-[2px]"
                      role="img"
                      aria-label={`Daily uptime history for ${c.name}`}
                    >
                      {c.daily_bars.length === 0 ? (
                        <div
                          className="h-full w-full rounded-[2px]"
                          style={{ backgroundColor: "var(--p-surface-2)" }}
                        />
                      ) : (
                        c.daily_bars.map((b) => {
                          const bg =
                            b.uptime_pct >= 99.5
                              ? "var(--st-up)"
                              : b.uptime_pct >= 95
                                ? "var(--st-warn)"
                                : "var(--st-down)";
                          return (
                            <div
                              key={b.day}
                              title={`${new Date(b.day).toLocaleDateString()} — ${b.uptime_pct.toFixed(2)}% (${b.total_checks} checks, avg ${Math.round(b.avg_latency_ms)} ms)`}
                              className="h-full flex-1 rounded-[2px] opacity-85 transition-opacity hover:opacity-100"
                              style={{ backgroundColor: bg }}
                            />
                          );
                        })
                      )}
                    </div>
                    {c.daily_bars.length > 0 && (
                      <div
                        className="mt-1.5 flex justify-between font-mono text-[12px]"
                        style={{ color: "var(--p-muted)" }}
                      >
                        <span>{c.daily_bars.length} days ago</span>
                        <span>Today</span>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        ))}

        {/* Recent Incidents History */}
        {data.recent_incidents && data.recent_incidents.length > 0 && (
          <section
            aria-labelledby="public-recent-incidents"
            className="pg-panel overflow-hidden"
          >
            <div
              className="border-b px-5 py-3.5"
              style={{ borderColor: "var(--p-line)" }}
            >
              <h2
                id="public-recent-incidents"
                className="text-[16px] font-medium"
              >
                Recent incidents
              </h2>
            </div>
            <div
              className="divide-y"
              style={{ borderColor: "var(--p-line)" }}
            >
              {data.recent_incidents.slice(0, 6).map((inc) => (
                <div
                  key={inc.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5"
                  style={{ borderColor: "var(--p-line)" }}
                >
                  <div className="min-w-0">
                    <div className="text-[15px] font-medium">{inc.title}</div>
                    {inc.cause && (
                      <div
                        className="mt-0.5 text-[13px]"
                        style={{ color: "var(--p-muted)" }}
                      >
                        {inc.cause}
                      </div>
                    )}
                  </div>
                  <div
                    className="flex items-center gap-3 font-mono text-[12px]"
                    style={{ color: "var(--p-muted)" }}
                  >
                    <span className="capitalize">{inc.status}</span>
                    <span>{new Date(inc.started_at).toLocaleDateString()}</span>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Subscribe form */}
        <section className="pg-panel p-6">
          <h2 className="text-[17px] font-medium">
            Subscribe to incident updates
          </h2>
          <p
            className="mt-1 text-[14px]"
            style={{ color: "var(--p-muted)" }}
          >
            Receive email notifications when incidents open or resolve on{" "}
            {data.title}.
          </p>

          {subscribed ? (
            <p
              role="status"
              className="mt-4 rounded-[4px] border px-4 py-3 text-[14px]"
              style={{
                color: "var(--st-up)",
                borderColor: "var(--st-up-line)",
                backgroundColor: "var(--st-up-bg)",
              }}
            >
              Subscribed. You will receive incident updates for {data.title}.
            </p>
          ) : (
            <form
              onSubmit={handleSubscribe}
              className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end"
            >
              <div className="flex-1">
                <label htmlFor="status-sub-email" className="pg-label">
                  Email address
                </label>
                <input
                  id="status-sub-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@company.example"
                  className="pg-input"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="pg-btn pg-btn--primary"
              >
                <span>{submitting ? "Subscribing..." : "Subscribe"}</span>
                {!submitting && <ArrowGlyph />}
              </button>
            </form>
          )}
          {subErr && (
            <p
              role="alert"
              className="mt-2 text-[13px]"
              style={{ color: "var(--st-down)" }}
            >
              {subErr}
            </p>
          )}
        </section>

        <footer
          className="flex flex-wrap items-center justify-between gap-2 border-t pt-6 text-[13px]"
          style={{
            borderColor: "var(--p-line)",
            color: "var(--p-muted)",
          }}
        >
          <span>{data.footer_text || data.title}</span>
          {!data.hide_powered_by && <span>Monitored with PulseGrid</span>}
        </footer>
      </main>
    </div>
  );
}
