import { AlertTriangle, CheckCircle2, Mail, Radio, Rss } from "lucide-react";
import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { StatusBadge } from "../components/StatusBadge";
import { type PublicStatusPayload, api } from "../lib/api";

export function PublicStatusPage() {
  const { slug } = useParams();
  const [data, setData] = useState<PublicStatusPayload | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [subscribed, setSubscribed] = useState(false);

  useEffect(() => {
    if (!slug) return;
    api<PublicStatusPayload>(`/api/v1/public/status/${slug}`)
      .then(setData)
      .catch((e) => setErr(e.message));
  }, [slug]);

  const handleSubscribe = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!slug || !email.trim()) return;
    await api(`/api/v1/public/status/${slug}/subscribe`, {
      method: "POST",
      body: JSON.stringify({ email }),
    });
    setSubscribed(true);
    setEmail("");
  };

  if (err) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-400">
        Status page not found.
      </div>
    );
  }
  if (!data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-400">
        Loading status page...
      </div>
    );
  }

  const bannerMap: Record<string, { bg: string; text: string; label: string }> = {
    operational: {
      bg: "border-emerald-500/30 bg-emerald-500/10",
      text: "text-emerald-300",
      label: "All Systems Operational",
    },
    degraded_performance: {
      bg: "border-amber-500/30 bg-amber-500/10",
      text: "text-amber-300",
      label: "Degraded System Performance",
    },
    under_maintenance: {
      bg: "border-indigo-500/30 bg-indigo-500/10",
      text: "text-indigo-300",
      label: "Scheduled Maintenance In Progress",
    },
    major_outage: {
      bg: "border-rose-500/30 bg-rose-500/10",
      text: "text-rose-300",
      label: "Major Service Outage",
    },
  };
  const banner = bannerMap[data.overall_status] ?? bannerMap.operational;

  // Group components by group_name
  const groups = data.components.reduce<Record<string, typeof data.components>>(
    (acc, comp) => {
      acc[comp.group_name] = acc[comp.group_name] || [];
      acc[comp.group_name].push(comp);
      return acc;
    },
    {},
  );

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <div className="mx-auto max-w-4xl px-6 py-12 space-y-8">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30">
              <Radio className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-2xl font-bold text-white">{data.title}</h1>
              {data.description && (
                <p className="text-sm text-slate-400">{data.description}</p>
              )}
            </div>
          </div>
          <a
            href={`/status/${data.slug}/rss.xml`}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 hover:text-white"
          >
            <Rss className="h-3.5 w-3.5 text-amber-400" /> RSS Feed
          </a>
        </div>

        {/* Overall Banner */}
        <div
          className={`flex items-center justify-between rounded-2xl border px-6 py-5 ${banner.bg}`}
        >
          <div className={`flex items-center gap-3 text-lg font-bold ${banner.text}`}>
            {data.overall_status === "operational" ? (
              <CheckCircle2 className="h-6 w-6" />
            ) : (
              <AlertTriangle className="h-6 w-6" />
            )}
            {banner.label}
          </div>
          <span className="text-xs text-slate-400">
            Updated {new Date(data.updated_at).toLocaleTimeString()}
          </span>
        </div>

        {/* Active Incidents */}
        {data.active_incidents.length > 0 && (
          <div className="space-y-3">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-rose-300">
              Active Incidents
            </h2>
            {data.active_incidents.map((inc) => (
              <div
                key={inc.id}
                className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-5"
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-white">{inc.title}</span>
                  <span className="rounded bg-rose-500/20 px-2 py-0.5 text-xs uppercase text-rose-300">
                    {inc.status}
                  </span>
                </div>
                {inc.cause && (
                  <p className="mt-2 text-sm text-slate-300">{inc.cause}</p>
                )}
                <p className="mt-2 text-xs text-slate-500">
                  Started {new Date(inc.started_at).toLocaleString()}
                </p>
              </div>
            ))}
          </div>
        )}

        {/* Component Groups */}
        {Object.entries(groups).map(([groupName, comps]) => (
          <div
            key={groupName}
            className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/40"
          >
            <div className="border-b border-slate-800 px-5 py-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
              {groupName}
            </div>
            <div className="divide-y divide-slate-800/80">
              {comps.map((c) => (
                <div key={c.monitor_id} className="space-y-2.5 px-5 py-4">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-white">{c.name}</span>
                    <div className="flex items-center gap-3">
                      <span className="text-xs text-slate-400">
                        {c.uptime_90d != null
                          ? `${c.uptime_90d.toFixed(2)}% uptime`
                          : "No history yet"}
                      </span>
                      <StatusBadge status={c.status} />
                    </div>
                  </div>
                  <div className="flex h-6 items-end gap-0.5">
                    {c.daily_bars.length === 0 ? (
                      <div className="h-full w-full rounded bg-slate-800/60" />
                    ) : (
                      c.daily_bars.map((b) => {
                        const cls =
                          b.uptime_pct >= 99.5
                            ? "bg-emerald-500"
                            : b.uptime_pct >= 95
                              ? "bg-amber-400"
                              : "bg-rose-500";
                        return (
                          <div
                            key={b.day}
                            title={`${new Date(b.day).toLocaleDateString()} — ${b.uptime_pct.toFixed(2)}%`}
                            className={`h-full flex-1 rounded-xs ${cls} opacity-85`}
                          />
                        );
                      })
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}

        {/* Subscribe Box */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-6">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Mail className="h-4 w-4 text-emerald-400" />
            Subscribe to Status Updates
          </div>
          {subscribed ? (
            <p className="mt-2 text-xs text-emerald-400">
              Subscribed! You will receive incident updates for {data.title}.
            </p>
          ) : (
            <form onSubmit={handleSubscribe} className="mt-3 flex gap-2">
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
              <button
                type="submit"
                className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
              >
                Subscribe
              </button>
            </form>
          )}
        </div>

        <footer className="text-center text-xs text-slate-600">
          Powered by PulseGrid
        </footer>
      </div>
    </div>
  );
}
