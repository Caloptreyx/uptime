import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Lock,
  Moon,
  Rss,
  Sun,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { ArrowGlyph, BrandMark } from "../components/BrandMark";
import { StatusBadge } from "../components/StatusBadge";
import {
  type DailyUptimeBar,
  type PublicComponentItem,
  type PublicSectionItem,
  type PublicStatusLockedPayload,
  type PublicStatusPayload,
  api,
} from "../lib/api";
import {
  isLightColorTheme,
  resolveDataThemeAttr,
} from "../lib/status-themes";

function barStatusBucket(uptimePct: number): "up" | "warn" | "down" {
  if (uptimePct >= 99.5) return "up";
  if (uptimePct >= 95) return "warn";
  return "down";
}

function bucketColor(bucket: "up" | "warn" | "down"): string {
  return bucket === "up"
    ? "var(--st-up)"
    : bucket === "warn"
      ? "var(--st-warn)"
      : "var(--st-down)";
}

function UptimeBarStrip({
  bars,
  barStyle,
  barDays,
  precision,
  label,
  compact = false,
}: {
  bars: DailyUptimeBar[];
  barStyle: string;
  barDays: number;
  precision: number;
  label: string;
  compact?: boolean;
}) {
  const heightCls = compact ? "h-5" : "h-7";

  if (bars.length === 0) {
    return (
      <div
        className={`${heightCls} w-full rounded-[2px]`}
        style={{ backgroundColor: "var(--p-surface-2)" }}
        role="img"
        aria-label={`Daily uptime history for ${label}`}
      />
    );
  }

  if (barStyle === "signal") {
    return (
      <div>
        <div
          className={`flex ${heightCls} w-full overflow-hidden rounded-[3px]`}
          role="img"
          aria-label={`Daily uptime history for ${label}`}
        >
          {bars.map((b, idx) => {
            const cur = barStatusBucket(b.uptime_pct);
            const prev =
              idx > 0 ? barStatusBucket(bars[idx - 1].uptime_pct) : cur;
            return (
              <div
                key={b.day}
                title={`${new Date(b.day).toLocaleDateString()} — ${b.uptime_pct.toFixed(precision)}% (${b.total_checks} checks, avg ${Math.round(b.avg_latency_ms)} ms)`}
                className="h-full flex-1 opacity-90 transition-opacity hover:opacity-100"
                style={{
                  backgroundColor: bucketColor(cur),
                  borderLeft:
                    idx > 0 && prev !== cur
                      ? "1.5px solid var(--p-bg)"
                      : undefined,
                }}
              />
            );
          })}
        </div>
        {!compact && (
          <div
            className="mt-1.5 flex justify-between font-mono text-[12px]"
            style={{ color: "var(--p-muted)" }}
          >
            <span>{Math.min(bars.length, barDays)} days ago</span>
            <span>Today</span>
          </div>
        )}
      </div>
    );
  }

  const gapCls = barStyle === "blocks" ? "gap-[1.5px]" : "gap-[2.5px]";
  const radiusCls = barStyle === "blocks" ? "rounded-[1px]" : "rounded-[2px]";

  return (
    <div>
      <div
        className={`flex ${heightCls} items-end ${gapCls}`}
        role="img"
        aria-label={`Daily uptime history for ${label}`}
      >
        {bars.map((b) => {
          const cur = barStatusBucket(b.uptime_pct);
          return (
            <div
              key={b.day}
              title={`${new Date(b.day).toLocaleDateString()} — ${b.uptime_pct.toFixed(precision)}% (${b.total_checks} checks, avg ${Math.round(b.avg_latency_ms)} ms)`}
              className={`h-full flex-1 ${radiusCls} opacity-85 transition-opacity hover:opacity-100`}
              style={{ backgroundColor: bucketColor(cur) }}
            />
          );
        })}
      </div>
      {!compact && (
        <div
          className="mt-1.5 flex justify-between font-mono text-[12px]"
          style={{ color: "var(--p-muted)" }}
        >
          <span>{Math.min(bars.length, barDays)} days ago</span>
          <span>Today</span>
        </div>
      )}
    </div>
  );
}

function sectionStatusBadge(status: string): string {
  switch (status) {
    case "major_outage":
      return "down";
    case "degraded_performance":
      return "degraded";
    case "under_maintenance":
      return "maintenance";
    default:
      return "up";
  }
}

export function PublicStatusPage({
  initialData,
  initialLocked,
}: {
  initialData?: PublicStatusPayload;
  initialLocked?: PublicStatusLockedPayload;
}) {
  const { slug: routeSlug } = useParams();
  const [data, setData] = useState<PublicStatusPayload | null>(
    initialData ?? null,
  );
  const [locked, setLocked] = useState<PublicStatusLockedPayload | null>(
    initialLocked ?? null,
  );
  const [err, setErr] = useState<string | null>(null);

  // Unlock gate state
  const [unlockPassword, setUnlockPassword] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const [unlockErr, setUnlockErr] = useState<string | null>(null);

  // Subscribe state (email or webhook)
  const [subMode, setSubMode] = useState<"email" | "webhook">("email");
  const [email, setEmail] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [subErr, setSubErr] = useState<string | null>(null);

  // Theme override + system preference tracking
  const [themeOverride, setThemeOverride] = useState<string | null>(null);
  const [systemPrefersLight, setSystemPrefersLight] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(prefers-color-scheme: light)").matches
      : false,
  );

  // Collapsed section map (sectionKey -> boolean)
  const [collapsedSections, setCollapsedSections] = useState<
    Record<string, boolean>
  >({});

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const listener = (e: MediaQueryListEvent) =>
      setSystemPrefersLight(e.matches);
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, []);

  const fetchBySlug = useCallback(async (slug: string) => {
    setErr(null);
    try {
      const res = await fetch(`/api/v1/public/status/${slug}`, {
        credentials: "include",
      });
      if (res.ok) {
        const payload = (await res.json()) as PublicStatusPayload;
        setLocked(null);
        setData(payload);
      } else if (res.status === 401) {
        const body = (await res.json()) as PublicStatusLockedPayload;
        if (body?.password_required) {
          setData(null);
          setLocked(body);
        } else {
          setErr("Unauthorized");
        }
      } else {
        setErr("Status page not found.");
      }
    } catch {
      setErr("Unable to load status page.");
    }
  }, []);

  useEffect(() => {
    if (initialData) {
      setData(initialData);
      setLocked(null);
      return;
    }
    if (initialLocked) {
      setLocked(initialLocked);
      return;
    }
    if (!routeSlug) return;
    fetchBySlug(routeSlug);
  }, [routeSlug, initialData, initialLocked, fetchBySlug]);

  // Initialize default collapsed state whenever page sections load
  useEffect(() => {
    if (!data?.sections) return;
    const init: Record<string, boolean> = {};
    for (const sec of data.sections) {
      const key = sec.id ?? sec.name;
      init[key] = sec.collapsible && sec.collapsed_by_default;
    }
    setCollapsedSections(init);
  }, [data?.slug, data?.sections]);

  // Apply custom document title and favicon when configured
  useEffect(() => {
    if (!data) return;
    document.title = data.title;
    if (!data.favicon_url) return;
    let link = document.querySelector<HTMLLinkElement>("link[rel='icon']");
    const prevHref = link?.href;
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
    }
    link.href = data.favicon_url;
    return () => {
      if (link && prevHref) link.href = prevHref;
    };
  }, [data]);

  const activeSlug = data?.slug ?? locked?.slug ?? routeSlug;
  const baseTheme = data?.theme ?? locked?.theme ?? "forest";
  const effectiveTheme = themeOverride ?? baseTheme;
  const dataThemeAttr = resolveDataThemeAttr(
    effectiveTheme,
    systemPrefersLight,
  );
  const currentlyLight = isLightColorTheme(
    dataThemeAttr ?? (effectiveTheme === "system" && systemPrefersLight ? "light" : "forest"),
  );

  const toggleLightDark = () => {
    if (currentlyLight) {
      setThemeOverride(
        !isLightColorTheme(baseTheme) && baseTheme !== "system"
          ? baseTheme
          : "forest",
      );
    } else {
      setThemeOverride(
        isLightColorTheme(baseTheme) ? baseTheme : "light",
      );
    }
  };

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSlug || !unlockPassword.trim()) return;
    setUnlockErr(null);
    setUnlocking(true);
    try {
      const res = await fetch(`/api/v1/public/status/${activeSlug}/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ password: unlockPassword }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setUnlockErr(body?.error || "Incorrect password");
        return;
      }
      setUnlockPassword("");
      await fetchBySlug(activeSlug);
    } catch {
      setUnlockErr("Network error while unlocking status page.");
    } finally {
      setUnlocking(false);
    }
  };

  const handleSubscribe = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSlug) return;
    setSubErr(null);
    setSubmitting(true);
    try {
      const payload =
        subMode === "webhook"
          ? {
              subscriber_type: "webhook",
              webhook_url: webhookUrl.trim(),
              webhook_secret: webhookSecret.trim() || undefined,
            }
          : {
              subscriber_type: "email",
              email: email.trim(),
            };
      await api(`/api/v1/public/status/${activeSlug}/subscribe`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setSubscribed(true);
      setEmail("");
      setWebhookUrl("");
      setWebhookSecret("");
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
        {err}
      </div>
    );
  }

  // Password-protected unlock gate
  if (locked && !data) {
    const gateStyle: React.CSSProperties = locked.accent_color
      ? ({
          backgroundColor: "var(--p-bg)",
          color: "var(--p-ink)",
          "--p-accent": locked.accent_color,
          "--p-action": locked.accent_color,
        } as React.CSSProperties)
      : { backgroundColor: "var(--p-bg)", color: "var(--p-ink)" };

    return (
      <div
        data-theme={dataThemeAttr}
        className="flex min-h-screen items-center justify-center px-5 py-12"
        style={gateStyle}
      >
        <main className="pg-panel w-full max-w-[440px] space-y-5 p-7">
          <div className="flex items-center gap-3">
            {locked.logo_url ? (
              <img
                src={locked.logo_url}
                alt={`${locked.title} logo`}
                className="h-7 w-7 rounded-[4px] object-contain"
              />
            ) : (
              <BrandMark size={26} />
            )}
            <div>
              <h1 className="text-[20px] font-medium leading-tight">
                {locked.title}
              </h1>
              <p className="text-[13px]" style={{ color: "var(--p-muted)" }}>
                Protected status page
              </p>
            </div>
          </div>

          <p className="text-[14px]" style={{ color: "var(--p-muted)" }}>
            Enter the access password to view live component status and incident
            history for {locked.title}.
          </p>

          <form onSubmit={handleUnlock} className="space-y-4">
            <div>
              <label htmlFor="sp-unlock-pw" className="pg-label">
                Access password
              </label>
              <input
                id="sp-unlock-pw"
                type="password"
                required
                autoFocus
                value={unlockPassword}
                onChange={(e) => setUnlockPassword(e.target.value)}
                placeholder="Enter password"
                className="pg-input"
              />
            </div>

            {unlockErr && (
              <p
                role="alert"
                className="text-[13px]"
                style={{ color: "var(--st-down)" }}
              >
                {unlockErr}
              </p>
            )}

            <button
              type="submit"
              disabled={unlocking}
              className="pg-btn pg-btn--primary w-full justify-center"
            >
              <Lock className="h-4 w-4" />
              <span>{unlocking ? "Verifying..." : "Unlock status page"}</span>
            </button>
          </form>
        </main>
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

  const precision = Math.max(0, Math.min(6, data.uptime_precision ?? 2));
  const layoutTheme = data.layout_theme || "classic";
  const barStyle = data.bar_style || "bars";
  const barDays = data.bar_days || 90;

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

  // Use structured sections from API (falling back to grouping components if needed)
  const sections: PublicSectionItem[] =
    data.sections && data.sections.length > 0
      ? data.sections
      : Object.entries(
          data.components.reduce<Record<string, PublicComponentItem[]>>(
            (acc, comp) => {
              acc[comp.group_name] = acc[comp.group_name] || [];
              acc[comp.group_name].push(comp);
              return acc;
            },
            {},
          ),
        ).map(([name, components], idx) => ({
          id: null,
          name,
          sort_order: idx,
          collapsible: data.sections_collapsible_default ?? true,
          collapsed_by_default: data.sections_collapsed_default ?? false,
          overall_status: "operational",
          uptime_pct: null,
          components,
        }));

  const toggleSection = (key: string) => {
    setCollapsedSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const accentStyle: React.CSSProperties = data.accent_color
    ? ({
        backgroundColor: "var(--p-bg)",
        color: "var(--p-ink)",
        "--p-accent": data.accent_color,
        "--p-action": data.accent_color,
      } as React.CSSProperties)
    : { backgroundColor: "var(--p-bg)", color: "var(--p-ink)" };

  const operationalCount = data.components.filter(
    (c) => c.status === "up",
  ).length;
  const uptimeValues = data.components
    .map((c) => c.uptime_90d)
    .filter((v): v is number => v != null);
  const avgOverallUptime =
    uptimeValues.length > 0
      ? uptimeValues.reduce((a, b) => a + b, 0) / uptimeValues.length
      : null;

  const containerWidth =
    layoutTheme === "spark" ? "max-w-[1040px]" : "max-w-[920px]";

  const renderIncidentsAndMaintenances = () => (
    <>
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
    </>
  );

  const renderSections = () => {
    if (sections.length === 0) {
      return (
        <div
          className="pg-panel p-8 text-center text-[14px]"
          style={{ color: "var(--p-muted)" }}
        >
          No monitors have been assigned to this status page yet.
        </div>
      );
    }

    // --- SIGNAL LAYOUT: Compact hierarchical dashboard with section rollups ---
    if (layoutTheme === "signal") {
      return (
        <div className="space-y-3">
          {sections.map((sec) => {
            const key = sec.id ?? sec.name;
            const collapsed = sec.collapsible && !!collapsedSections[key];
            return (
              <section
                key={key}
                className="overflow-hidden rounded-[6px] border"
                style={{
                  borderColor: "var(--p-line)",
                  backgroundColor: "var(--p-surface)",
                }}
              >
                <div
                  className={`flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 ${
                    sec.collapsible ? "cursor-pointer select-none" : ""
                  }`}
                  onClick={() => sec.collapsible && toggleSection(key)}
                >
                  <div className="flex items-center gap-2.5">
                    {sec.collapsible ? (
                      collapsed ? (
                        <ChevronRight
                          className="h-4 w-4"
                          style={{ color: "var(--p-muted)" }}
                        />
                      ) : (
                        <ChevronDown
                          className="h-4 w-4"
                          style={{ color: "var(--p-muted)" }}
                        />
                      )
                    ) : null}
                    <h2 className="text-[15px] font-medium">{sec.name}</h2>
                    <span className="pg-chip font-mono text-[11px]">
                      {sec.components.length}
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    {sec.uptime_pct != null && (
                      <span
                        className="font-mono text-[13px] tabular-nums"
                        style={{ color: "var(--p-muted)" }}
                      >
                        {sec.uptime_pct.toFixed(precision)}% uptime
                      </span>
                    )}
                    <StatusBadge status={sectionStatusBadge(sec.overall_status)} />
                  </div>
                </div>

                {!collapsed && (
                  <div
                    className="divide-y border-t"
                    style={{
                      borderColor: "var(--p-line)",
                      backgroundColor: "var(--p-bg)",
                    }}
                  >
                    {sec.components.map((c) => (
                      <div
                        key={c.monitor_id}
                        className="space-y-2 py-3 pl-9 pr-4"
                        style={{ borderColor: "var(--p-line)" }}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[14px] font-medium">
                            {c.name}
                          </span>
                          <div className="flex items-center gap-3">
                            <span
                              className="font-mono text-[12px] tabular-nums"
                              style={{ color: "var(--p-muted)" }}
                            >
                              {c.uptime_90d != null
                                ? `${c.uptime_90d.toFixed(precision)}%`
                                : "—"}
                            </span>
                            <StatusBadge status={c.status} />
                          </div>
                        </div>
                        <UptimeBarStrip
                          bars={c.daily_bars}
                          barStyle={barStyle}
                          barDays={barDays}
                          precision={precision}
                          label={c.name}
                          compact
                        />
                      </div>
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      );
    }

    // --- FLAT LAYOUT: Minimalist border-ruled layout with crisp 1px dividers ---
    if (layoutTheme === "flat") {
      return (
        <div className="space-y-8">
          {sections.map((sec) => {
            const key = sec.id ?? sec.name;
            const collapsed = sec.collapsible && !!collapsedSections[key];
            return (
              <section key={key} className="space-y-2">
                <div
                  className={`flex items-center justify-between border-b pb-2.5 ${
                    sec.collapsible ? "cursor-pointer select-none" : ""
                  }`}
                  style={{ borderColor: "var(--p-line-strong)" }}
                  onClick={() => sec.collapsible && toggleSection(key)}
                >
                  <div className="flex items-center gap-2">
                    {sec.collapsible &&
                      (collapsed ? (
                        <ChevronRight
                          className="h-4 w-4"
                          style={{ color: "var(--p-muted)" }}
                        />
                      ) : (
                        <ChevronDown
                          className="h-4 w-4"
                          style={{ color: "var(--p-muted)" }}
                        />
                      ))}
                    <h2 className="font-mono text-[13px] font-medium uppercase tracking-[0.06em]">
                      {sec.name}
                    </h2>
                  </div>
                  <span
                    className="font-mono text-[12px]"
                    style={{ color: "var(--p-muted)" }}
                  >
                    {sec.uptime_pct != null
                      ? `${sec.uptime_pct.toFixed(precision)}% · `
                      : ""}
                    {barDays}d
                  </span>
                </div>

                {!collapsed && (
                  <div
                    className="divide-y"
                    style={{ borderColor: "var(--p-line)" }}
                  >
                    {sec.components.map((c) => (
                      <div
                        key={c.monitor_id}
                        className="space-y-2 py-3.5"
                        style={{ borderColor: "var(--p-line)" }}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[14px] font-medium">
                            {c.name}
                          </span>
                          <div className="flex items-center gap-3">
                            <span
                              className="font-mono text-[12px] tabular-nums"
                              style={{ color: "var(--p-muted)" }}
                            >
                              {c.uptime_90d != null
                                ? `${c.uptime_90d.toFixed(precision)}%`
                                : "No history"}
                            </span>
                            <StatusBadge status={c.status} />
                          </div>
                        </div>
                        <UptimeBarStrip
                          bars={c.daily_bars}
                          barStyle={barStyle}
                          barDays={barDays}
                          precision={precision}
                          label={c.name}
                          compact
                        />
                      </div>
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      );
    }

    // --- SPARK LAYOUT: Compact 2-column grid per category ---
    if (layoutTheme === "spark") {
      return (
        <div className="space-y-6">
          {sections.map((sec) => {
            const key = sec.id ?? sec.name;
            const collapsed = sec.collapsible && !!collapsedSections[key];
            return (
              <section key={key} className="space-y-3">
                <div
                  className={`flex items-center justify-between ${
                    sec.collapsible ? "cursor-pointer select-none" : ""
                  }`}
                  onClick={() => sec.collapsible && toggleSection(key)}
                >
                  <div className="flex items-center gap-2">
                    {sec.collapsible &&
                      (collapsed ? (
                        <ChevronRight
                          className="h-4 w-4"
                          style={{ color: "var(--p-muted)" }}
                        />
                      ) : (
                        <ChevronDown
                          className="h-4 w-4"
                          style={{ color: "var(--p-muted)" }}
                        />
                      ))}
                    <h2 className="text-[16px] font-medium">{sec.name}</h2>
                  </div>
                  <div className="flex items-center gap-2.5">
                    {sec.uptime_pct != null && (
                      <span
                        className="font-mono text-[13px] tabular-nums"
                        style={{ color: "var(--p-muted)" }}
                      >
                        {sec.uptime_pct.toFixed(precision)}%
                      </span>
                    )}
                    <StatusBadge status={sectionStatusBadge(sec.overall_status)} />
                  </div>
                </div>

                {!collapsed && (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {sec.components.map((c) => (
                      <div
                        key={c.monitor_id}
                        className="pg-panel space-y-2.5 p-4"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-[14px] font-medium">
                            {c.name}
                          </span>
                          <StatusBadge status={c.status} />
                        </div>
                        <UptimeBarStrip
                          bars={c.daily_bars}
                          barStyle={barStyle}
                          barDays={barDays}
                          precision={precision}
                          label={c.name}
                          compact
                        />
                        <div
                          className="flex justify-between font-mono text-[12px]"
                          style={{ color: "var(--p-muted)" }}
                        >
                          <span>{barDays}-day uptime</span>
                          <span className="tabular-nums">
                            {c.uptime_90d != null
                              ? `${c.uptime_90d.toFixed(precision)}%`
                              : "—"}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      );
    }

    // --- CLASSIC LAYOUT (default) ---
    return (
      <div className="space-y-6">
        {sections.map((sec) => {
          const key = sec.id ?? sec.name;
          const collapsed = sec.collapsible && !!collapsedSections[key];
          return (
            <section key={key} className="pg-panel overflow-hidden">
              <div
                className={`flex items-center justify-between px-5 py-3.5 ${
                  !collapsed ? "border-b" : ""
                } ${sec.collapsible ? "cursor-pointer select-none" : ""}`}
                style={{ borderColor: "var(--p-line)" }}
                onClick={() => sec.collapsible && toggleSection(key)}
              >
                <div className="flex items-center gap-2">
                  {sec.collapsible &&
                    (collapsed ? (
                      <ChevronRight
                        className="h-4 w-4"
                        style={{ color: "var(--p-muted)" }}
                      />
                    ) : (
                      <ChevronDown
                        className="h-4 w-4"
                        style={{ color: "var(--p-muted)" }}
                      />
                    ))}
                  <h2 className="text-[16px] font-medium">{sec.name}</h2>
                </div>
                <div className="flex items-center gap-3">
                  {collapsed && (
                    <StatusBadge
                      status={sectionStatusBadge(sec.overall_status)}
                    />
                  )}
                  <span
                    className="font-mono text-[13px]"
                    style={{ color: "var(--p-muted)" }}
                  >
                    {barDays}-day history
                  </span>
                </div>
              </div>

              {!collapsed && (
                <div
                  className="divide-y"
                  style={{ borderColor: "var(--p-line)" }}
                >
                  {sec.components.map((c) => (
                    <div
                      key={c.monitor_id}
                      className="space-y-3 px-5 py-4"
                      style={{ borderColor: "var(--p-line)" }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <span className="text-[15px] font-medium">
                          {c.name}
                        </span>
                        <div className="flex items-center gap-3">
                          <span
                            className="font-mono text-[13px] tabular-nums"
                            style={{ color: "var(--p-muted)" }}
                          >
                            {c.uptime_90d != null
                              ? `${c.uptime_90d.toFixed(precision)}% uptime`
                              : "No history yet"}
                          </span>
                          <StatusBadge status={c.status} />
                        </div>
                      </div>

                      <UptimeBarStrip
                        bars={c.daily_bars}
                        barStyle={barStyle}
                        barDays={barDays}
                        precision={precision}
                        label={c.name}
                      />
                    </div>
                  ))}
                </div>
              )}
            </section>
          );
        })}
      </div>
    );
  };

  return (
    <div
      data-theme={dataThemeAttr}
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
          backgroundColor:
            layoutTheme === "flat" ? "var(--p-bg)" : "var(--p-surface)",
          borderColor: "var(--p-line)",
        }}
      >
        <div
          className={`mx-auto flex ${containerWidth} flex-wrap items-center justify-between gap-4 px-5 py-5 sm:px-8`}
        >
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
              <div className="flex items-center gap-2">
                <h1 className="text-[22px] leading-[1.15] tracking-[-0.03em]">
                  {data.title}
                </h1>
                {data.password_protected && (
                  <span className="pg-chip inline-flex items-center gap-1">
                    <Lock className="h-3 w-3" />
                    Private
                  </span>
                )}
              </div>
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
            {!data.password_protected && (
              <>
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
              </>
            )}
            <button
              type="button"
              onClick={toggleLightDark}
              aria-label={
                currentlyLight
                  ? "Switch to dark appearance"
                  : "Switch to light appearance"
              }
              className="pg-icon-btn border"
              style={{ borderColor: "var(--p-line-strong)" }}
            >
              {currentlyLight ? (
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
        className={`pg-enter mx-auto ${containerWidth} space-y-8 px-5 py-8 sm:px-8 sm:py-10`}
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

        {/* Spark layout KPI strip */}
        {layoutTheme === "spark" && (
          <section
            aria-label="Availability overview"
            className="grid grid-cols-2 gap-3 md:grid-cols-4"
          >
            <div className="pg-panel p-4">
              <div
                className="text-[12px] uppercase tracking-[0.05em]"
                style={{ color: "var(--p-muted)" }}
              >
                Operational
              </div>
              <div className="mt-1 font-mono text-[22px] font-medium tabular-nums">
                {operationalCount} / {data.components.length}
              </div>
            </div>
            <div className="pg-panel p-4">
              <div
                className="text-[12px] uppercase tracking-[0.05em]"
                style={{ color: "var(--p-muted)" }}
              >
                {barDays}-day average
              </div>
              <div
                className="mt-1 font-mono text-[22px] font-medium tabular-nums"
                style={{ color: "var(--st-up)" }}
              >
                {avgOverallUptime != null
                  ? `${avgOverallUptime.toFixed(precision)}%`
                  : "—"}
              </div>
            </div>
            <div className="pg-panel p-4">
              <div
                className="text-[12px] uppercase tracking-[0.05em]"
                style={{ color: "var(--p-muted)" }}
              >
                Active incidents
              </div>
              <div
                className="mt-1 font-mono text-[22px] font-medium tabular-nums"
                style={{
                  color:
                    data.active_incidents.length > 0
                      ? "var(--st-down)"
                      : "var(--p-ink)",
                }}
              >
                {data.active_incidents.length}
              </div>
            </div>
            <div className="pg-panel p-4">
              <div
                className="text-[12px] uppercase tracking-[0.05em]"
                style={{ color: "var(--p-muted)" }}
              >
                Maintenances
              </div>
              <div
                className="mt-1 font-mono text-[22px] font-medium tabular-nums"
                style={{ color: "var(--st-info)" }}
              >
                {data.maintenances.length}
              </div>
            </div>
          </section>
        )}

        {renderIncidentsAndMaintenances()}

        {renderSections()}

        {/* Subscribe to Updates (Email or Webhook) */}
        <section
          aria-labelledby="public-subscribe-heading"
          className="pg-panel space-y-4 p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2
                id="public-subscribe-heading"
                className="text-[17px] font-medium"
              >
                Subscribe to incident updates
              </h2>
              <p
                className="mt-1 text-[14px]"
                style={{ color: "var(--p-muted)" }}
              >
                Receive email or signed JSON webhook alerts when incidents open,
                update, or resolve on {data.title}.
              </p>
            </div>
            <div
              className="inline-flex rounded-[4px] border p-0.5"
              style={{
                borderColor: "var(--p-line)",
                backgroundColor: "var(--p-bg)",
              }}
            >
              <button
                type="button"
                onClick={() => {
                  setSubMode("email");
                  setSubscribed(false);
                  setSubErr(null);
                }}
                className="rounded-[3px] px-3 py-1 text-[13px] font-medium transition"
                style={{
                  backgroundColor:
                    subMode === "email" ? "var(--p-surface-2)" : "transparent",
                  color:
                    subMode === "email" ? "var(--p-accent)" : "var(--p-muted)",
                }}
              >
                Email
              </button>
              <button
                type="button"
                onClick={() => {
                  setSubMode("webhook");
                  setSubscribed(false);
                  setSubErr(null);
                }}
                className="rounded-[3px] px-3 py-1 text-[13px] font-medium transition"
                style={{
                  backgroundColor:
                    subMode === "webhook"
                      ? "var(--p-surface-2)"
                      : "transparent",
                  color:
                    subMode === "webhook"
                      ? "var(--p-accent)"
                      : "var(--p-muted)",
                }}
              >
                Webhook
              </button>
            </div>
          </div>

          {subscribed ? (
            <div
              role="status"
              className="rounded-[4px] border px-4 py-3 text-[14px]"
              style={{
                borderColor: "var(--st-up-line)",
                backgroundColor: "var(--st-up-bg)",
                color: "var(--st-up)",
              }}
            >
              Subscribed. Future incident notices will be delivered via{" "}
              {subMode === "webhook" ? "JSON webhook" : "email"}.
            </div>
          ) : subMode === "email" ? (
            <form
              onSubmit={handleSubscribe}
              className="flex flex-col gap-3 sm:flex-row sm:items-end"
            >
              <div className="flex-1">
                <label htmlFor="sub-email" className="pg-label">
                  Email address
                </label>
                <input
                  id="sub-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@company.com"
                  className="pg-input"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="pg-btn pg-btn--primary"
              >
                <span>{submitting ? "Subscribing" : "Subscribe"}</span>
                <ArrowGlyph />
              </button>
            </form>
          ) : (
            <form onSubmit={handleSubscribe} className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="sub-webhook-url" className="pg-label">
                    Webhook URL (HTTPS)
                  </label>
                  <input
                    id="sub-webhook-url"
                    type="url"
                    required
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    placeholder="https://ops.example.com/pulsegrid-events"
                    className="pg-input font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="sub-webhook-secret" className="pg-label">
                    HMAC signing secret (optional)
                  </label>
                  <input
                    id="sub-webhook-secret"
                    type="text"
                    value={webhookSecret}
                    onChange={(e) => setWebhookSecret(e.target.value)}
                    placeholder="X-PulseGrid-Signature header key"
                    className="pg-input font-mono"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="pg-btn pg-btn--primary"
              >
                <span>
                  {submitting ? "Subscribing" : "Subscribe webhook"}
                </span>
                <ArrowGlyph />
              </button>
            </form>
          )}
          {subErr && (
            <p
              role="alert"
              className="text-[13px]"
              style={{ color: "var(--st-down)" }}
            >
              {subErr}
            </p>
          )}
        </section>

        {/* Recent Incidents */}
        {data.recent_incidents.length > 0 && (
          <section
            aria-labelledby="public-past-incidents"
            className="space-y-3"
          >
            <h2 id="public-past-incidents" className="text-[18px] font-medium">
              Past incidents (30 days)
            </h2>
            <div className="pg-panel divide-y overflow-hidden">
              {data.recent_incidents.map((inc) => (
                <article
                  key={inc.id}
                  className="p-5"
                  style={{ borderColor: "var(--p-line)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-[15px] font-medium">{inc.title}</h3>
                    <span
                      className="font-mono text-[13px]"
                      style={{ color: "var(--st-up)" }}
                    >
                      Resolved
                    </span>
                  </div>
                  {inc.cause && (
                    <p
                      className="mt-1.5 text-[14px]"
                      style={{ color: "var(--p-muted)" }}
                    >
                      {inc.cause}
                    </p>
                  )}
                  <p
                    className="mt-2 font-mono text-[12px]"
                    style={{ color: "var(--p-muted)" }}
                  >
                    {new Date(inc.started_at).toLocaleString()} —{" "}
                    {inc.resolved_at
                      ? new Date(inc.resolved_at).toLocaleString()
                      : ""}
                  </p>
                </article>
              ))}
            </div>
          </section>
        )}

        <footer
          className="space-y-2 border-t pt-6 text-center text-[13px]"
          style={{ borderColor: "var(--p-line)", color: "var(--p-muted)" }}
        >
          {data.footer_text && <p>{data.footer_text}</p>}
          {!data.hide_powered_by && (
            <div className="flex items-center justify-center gap-2">
              <BrandMark size={16} />
              <span>Monitored with PulseGrid</span>
            </div>
          )}
        </footer>
      </main>
    </div>
  );
}
