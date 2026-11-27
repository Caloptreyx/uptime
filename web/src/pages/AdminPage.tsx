import { Ban, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import {
  type AdminOrg,
  type AdminStats,
  type AdminUser,
  api,
} from "../lib/api";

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
      body: JSON.stringify({
        banned: !u.banned,
        reason: "Updated by Server Admin",
      }),
    });
    load();
  };

  if (error) {
    return (
      <div
        role="alert"
        className="rounded-[8px] border p-5 text-[15px]"
        style={{
          borderColor: "var(--st-down-line)",
          backgroundColor: "var(--st-down-bg)",
          color: "var(--st-down)",
        }}
      >
        {error}
      </div>
    );
  }

  return (
    <div className="pg-enter space-y-6">
      <div>
        <div
          className="mb-1.5 font-mono text-[13px]"
          style={{ color: "var(--st-warn)" }}
        >
          Instance-wide governance
        </div>
        <h1 className="text-[28px] leading-[1.1] sm:text-[34px]">
          Server admin console
        </h1>
        <p
          className="mt-1.5 text-[15px]"
          style={{ color: "var(--p-muted)" }}
        >
          Manage users, organizations, global probes, and check volume across
          this PulseGrid instance.
        </p>
      </div>

      {/* Unified KPI strip */}
      <section className="pg-panel grid grid-cols-2 lg:grid-cols-5">
        <div
          className="border-b border-r p-5 lg:border-b-0"
          style={{ borderColor: "var(--p-line)" }}
        >
          <div className="text-[13px]" style={{ color: "var(--p-muted)" }}>
            Users
          </div>
          <div className="mt-2 font-mono text-[26px] font-medium leading-none tabular-nums">
            {stats?.total_users ?? 0}
          </div>
        </div>
        <div
          className="border-b p-5 lg:border-b-0 lg:border-r"
          style={{ borderColor: "var(--p-line)" }}
        >
          <div className="text-[13px]" style={{ color: "var(--p-muted)" }}>
            Organizations
          </div>
          <div className="mt-2 font-mono text-[26px] font-medium leading-none tabular-nums">
            {stats?.total_organizations ?? 0}
          </div>
        </div>
        <div
          className="border-b border-r p-5 lg:border-b-0"
          style={{ borderColor: "var(--p-line)" }}
        >
          <div className="text-[13px]" style={{ color: "var(--p-muted)" }}>
            Monitors
          </div>
          <div className="mt-2 font-mono text-[26px] font-medium leading-none tabular-nums">
            {stats?.total_monitors ?? 0}
          </div>
        </div>
        <div
          className="border-b p-5 lg:border-b-0 lg:border-r"
          style={{ borderColor: "var(--p-line)" }}
        >
          <div className="text-[13px]" style={{ color: "var(--p-muted)" }}>
            Probes online
          </div>
          <div className="mt-2 font-mono text-[26px] font-medium leading-none tabular-nums">
            {stats?.online_workers ?? 0} / {stats?.total_workers ?? 0}
          </div>
        </div>
        <div className="col-span-2 p-5 lg:col-span-1">
          <div className="text-[13px]" style={{ color: "var(--p-muted)" }}>
            Checks (24h)
          </div>
          <div className="mt-2 font-mono text-[26px] font-medium leading-none tabular-nums">
            {stats?.checks_last_24h ?? 0}
          </div>
        </div>
      </section>

      {/* Users Directory */}
      <section className="pg-panel overflow-hidden">
        <div
          className="border-b px-5 py-3.5"
          style={{ borderColor: "var(--p-line)" }}
        >
          <h2 className="text-[16px] font-medium">
            Server users ({users.length})
          </h2>
        </div>
        <div className="divide-y" style={{ borderColor: "var(--p-line)" }}>
          {users.map((u) => (
            <div
              key={u.id}
              className="flex flex-wrap items-center justify-between gap-4 px-5 py-4"
              style={{ borderColor: "var(--p-line)" }}
            >
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[15px] font-medium">{u.name}</span>
                  {u.role === "admin" && (
                    <span
                      className="rounded-[4px] border px-2 py-0.5 font-mono text-[12px]"
                      style={{
                        color: "var(--st-warn)",
                        borderColor: "var(--st-warn-line)",
                        backgroundColor: "var(--st-warn-bg)",
                      }}
                    >
                      Server admin
                    </span>
                  )}
                  {u.banned && (
                    <span
                      className="rounded-[4px] border px-2 py-0.5 font-mono text-[12px]"
                      style={{
                        color: "var(--st-down)",
                        borderColor: "var(--st-down-line)",
                        backgroundColor: "var(--st-down-bg)",
                      }}
                    >
                      Banned
                    </span>
                  )}
                </div>
                <div
                  className="mt-0.5 text-[13px]"
                  style={{ color: "var(--p-muted)" }}
                >
                  {u.email} · {u.org_count} org{u.org_count === 1 ? "" : "s"}
                </div>
              </div>

              {u.id !== currentUserId && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => toggleRole(u)}
                    className="pg-btn pg-btn--secondary pg-btn--compact"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>
                      {u.role === "admin"
                        ? "Demote to user"
                        : "Make server admin"}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleBan(u)}
                    className="pg-btn pg-btn--danger pg-btn--compact"
                  >
                    <Ban className="h-3.5 w-3.5" />
                    <span>{u.banned ? "Unban" : "Ban"}</span>
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Organizations Directory */}
      <section className="pg-panel overflow-hidden">
        <div
          className="border-b px-5 py-3.5"
          style={{ borderColor: "var(--p-line)" }}
        >
          <h2 className="text-[16px] font-medium">
            Organizations ({orgs.length})
          </h2>
        </div>
        <div className="divide-y" style={{ borderColor: "var(--p-line)" }}>
          {orgs.map((o) => (
            <div
              key={o.id}
              className="flex flex-wrap items-center justify-between gap-4 px-5 py-4"
              style={{ borderColor: "var(--p-line)" }}
            >
              <div>
                <div className="text-[15px] font-medium">{o.name}</div>
                <div
                  className="mt-0.5 font-mono text-[12px]"
                  style={{ color: "var(--p-muted)" }}
                >
                  {o.slug ?? "—"}
                </div>
              </div>
              <div
                className="flex items-center gap-6 font-mono text-[13px] tabular-nums"
                style={{ color: "var(--p-muted)" }}
              >
                <span>
                  {o.member_count} member{o.member_count === 1 ? "" : "s"}
                </span>
                <span>
                  {o.monitor_count} monitor{o.monitor_count === 1 ? "" : "s"}
                </span>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
