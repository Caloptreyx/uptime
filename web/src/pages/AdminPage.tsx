import { Ban, Building2, Shield, ShieldCheck, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { type AdminOrg, type AdminStats, type AdminUser, api } from "../lib/api";

export function AdminPage({ currentUserId }: { currentUserId: string }) {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [orgs, setOrgs] = useState<AdminOrg[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    Promise.all([
      api<AdminStats>("/api/v1/admin/stats"),
      api<AdminUser[]>("/api/v1/admin/users"),
      api<AdminOrg[]>("/api/v1/admin/organizations"),
    ])
      .then(([s, u, o]) => {
        setStats(s);
        setUsers(u);
        setOrgs(o);
      })
      .catch((e) => setError(e.message));
  };

  useEffect(load, []);

  const toggleRole = async (u: AdminUser) => {
    const nextRole = u.role === "admin" ? "user" : "admin";
    await api(`/api/v1/admin/users/${u.id}/role`, {
      method: "PATCH",
      body: JSON.stringify({ role: nextRole }),
    });
    load();
  };

  const toggleBan = async (u: AdminUser) => {
    await api(`/api/v1/admin/users/${u.id}/ban`, {
      method: "PATCH",
      body: JSON.stringify({ banned: !u.banned, reason: "Updated by Server Admin" }),
    });
    load();
  };

  if (error) {
    return (
      <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-6 text-sm text-rose-300">
        {error}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
          <Shield className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-2xl font-bold text-white">Server Admin Console</h1>
          <p className="text-sm text-slate-400">
            Instance-wide governance across all users, organizations, monitors, and global probe fleets.
          </p>
        </div>
      </div>

      {/* Platform KPIs */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
          <div className="text-xs text-slate-400">Total Users</div>
          <div className="mt-1 text-2xl font-bold text-white">
            {stats?.total_users ?? 0}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
          <div className="text-xs text-slate-400">Organizations</div>
          <div className="mt-1 text-2xl font-bold text-white">
            {stats?.total_organizations ?? 0}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
          <div className="text-xs text-slate-400">Total Monitors</div>
          <div className="mt-1 text-2xl font-bold text-white">
            {stats?.total_monitors ?? 0}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
          <div className="text-xs text-slate-400">Probes Online</div>
          <div className="mt-1 text-2xl font-bold text-white">
            {stats?.online_workers ?? 0} / {stats?.total_workers ?? 0}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
          <div className="text-xs text-slate-400">Checks (24h)</div>
          <div className="mt-1 text-2xl font-bold text-white">
            {stats?.checks_last_24h ?? 0}
          </div>
        </div>
      </div>

      {/* Users Directory */}
      <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/40">
        <div className="flex items-center gap-2 border-b border-slate-800 px-5 py-3.5 text-sm font-semibold text-white">
          <Users className="h-4 w-4 text-amber-400" />
          All Server Users ({users.length})
        </div>
        <div className="divide-y divide-slate-800/80">
          {users.map((u) => (
            <div
              key={u.id}
              className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5"
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-white">{u.name}</span>
                  {u.role === "admin" && (
                    <span className="rounded bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold uppercase text-amber-300">
                      Server Admin
                    </span>
                  )}
                  {u.banned && (
                    <span className="rounded bg-rose-500/20 px-2 py-0.5 text-[10px] font-semibold uppercase text-rose-300">
                      Banned
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-400">
                  {u.email} · {u.org_count} org(s)
                </div>
              </div>

              {u.id !== currentUserId && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => toggleRole(u)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-200 hover:border-amber-500/50 hover:text-amber-300"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    {u.role === "admin" ? "Demote to User" : "Make Server Admin"}
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleBan(u)}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-500/20"
                  >
                    <Ban className="h-3.5 w-3.5" />
                    {u.banned ? "Unban" : "Ban"}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Organizations Directory */}
      <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/40">
        <div className="flex items-center gap-2 border-b border-slate-800 px-5 py-3.5 text-sm font-semibold text-white">
          <Building2 className="h-4 w-4 text-sky-400" />
          All Organizations ({orgs.length})
        </div>
        <div className="divide-y divide-slate-800/80">
          {orgs.map((o) => (
            <div
              key={o.id}
              className="flex items-center justify-between px-5 py-3.5 text-sm"
            >
              <div>
                <div className="font-semibold text-white">{o.name}</div>
                <div className="text-xs text-slate-500">slug: {o.slug ?? "—"}</div>
              </div>
              <div className="flex items-center gap-6 text-xs text-slate-300">
                <span>{o.member_count} member(s)</span>
                <span>{o.monitor_count} monitor(s)</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
