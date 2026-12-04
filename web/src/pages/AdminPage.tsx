import { Ban, Building2, MoreHorizontal, ShieldCheck, ShieldOff, UserCheck, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { Menu } from "../components/Menu";
import { PageHeader } from "../components/PageHeader";
import { StatusGlyph } from "../components/StatusBadge";
import { type AdminOrg, type AdminStats, type AdminUser, api } from "../lib/api";
import { formatCount, formatDateTime } from "../lib/format";
import { relativeTime } from "../lib/time";
import "../styles/settings.css";

type PendingAction = { kind: "ban" | "role"; user: AdminUser };

function initialsOf(text: string): string {
  return text
    .split(/\s+/)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

function TableSkeleton({ rows, label }: { rows: number; label: string }) {
  return (
    <ul aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <li
          key={i}
          className="flex items-center gap-4 border-b px-4 py-2.5 last:border-b-0"
          style={{ borderColor: "var(--p-line)" }}
        >
          <div className="pg-skeleton h-[30px] w-[30px] rounded-full" />
          <div className="flex-1 space-y-1.5">
            <div className="pg-skeleton h-3.5 w-36" />
            <div className="pg-skeleton h-3 w-52 max-w-full" />
          </div>
          <div className="pg-skeleton hidden h-3.5 w-20 sm:block" />
        </li>
      ))}
    </ul>
  );
}

export function AdminPage({ currentUserId }: { currentUserId: string }) {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [orgs, setOrgs] = useState<AdminOrg[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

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
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load admin data"));
  };

  useEffect(load, []);

  const toggleRole = async (u: AdminUser) => {
    const nextRole = u.role === "admin" ? "user" : "admin";
    await api(`/api/v1/admin/users/${u.id}/role`, {
      method: "PATCH",
      body: JSON.stringify({ role: nextRole }),
    });
  };

  const toggleBan = async (u: AdminUser) => {
    await api(`/api/v1/admin/users/${u.id}/ban`, {
      method: "PATCH",
      body: JSON.stringify({
        banned: !u.banned,
        reason: "Updated by Server Admin",
      }),
    });
  };

  const run = async (fn: () => Promise<void>) => {
    setActionBusy(true);
    setActionError(null);
    try {
      await fn();
      setPending(null);
      load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setActionBusy(false);
    }
  };

  const kpis = [
    { label: "Users", value: stats ? formatCount(stats.total_users) : null },
    { label: "Organizations", value: stats ? formatCount(stats.total_organizations) : null },
    { label: "Monitors", value: stats ? formatCount(stats.total_monitors) : null },
    {
      label: "Probes online",
      value: stats ? formatCount(stats.online_workers) : null,
      unit: stats ? `of ${formatCount(stats.total_workers)}` : null,
      meta:
        stats && stats.total_workers > stats.online_workers
          ? `${stats.total_workers - stats.online_workers} offline`
          : null,
    },
    { label: "Checks, last 24 hours", value: stats ? formatCount(stats.checks_last_24h) : null },
  ];

  const pendingUser = pending?.user;
  const promoting = pendingUser?.role !== "admin";

  return (
    <div className="pg-enter pg-settings space-y-6">
      <PageHeader
        eyebrow={
          <span className="pg-state" data-state="degraded">
            <StatusGlyph state="degraded" size={9} />
            Instance admin
          </span>
        }
        title="Server admin"
        description="Users, organizations, probes and check volume across this whole Uptime instance."
      />

      {error && (
        <div role="alert" className="pg-notice items-center justify-between" data-tone="down">
          <span className="flex items-center gap-2">
            <StatusGlyph state="down" size={9} />
            {error}
          </span>
          <button type="button" onClick={load} className="pg-btn pg-btn--secondary pg-btn--compact">
            Try again
          </button>
        </div>
      )}

      {/* Instance totals */}
      <section aria-label="Instance totals" className="pg-panel overflow-hidden">
        <dl className="pg-kpi-row">
          {kpis.map((k) => (
            <div key={k.label} className="pg-kpi">
              <dt className="pg-kpi__label">{k.label}</dt>
              <dd className="pg-kpi__value">
                {k.value ?? <span className="pg-skeleton inline-block h-[24px] w-14 align-middle" />}
                {k.value && k.unit && <span className="pg-unit"> {k.unit}</span>}
              </dd>
              {k.meta && (
                <dd className="pg-kpi__meta">
                  <span className="pg-state" data-state="down">
                    <StatusGlyph state="down" size={8} />
                    {k.meta}
                  </span>
                </dd>
              )}
            </div>
          ))}
        </dl>
      </section>

      {/* Users */}
      <section aria-labelledby="admin-users-title" className="pg-panel overflow-hidden">
        <div className="pg-panel__head">
          <h2 id="admin-users-title" className="pg-section-title flex items-baseline gap-2">
            Users
            {users && <span className="pg-count">{users.length}</span>}
          </h2>
        </div>
        {actionError && !pending && (
          <div role="alert" className="pg-panel-msg" data-tone="down">
            {actionError}
          </div>
        )}
        {users === null ? (
          error ? null : <TableSkeleton rows={3} label="Loading users" />
        ) : users.length === 0 ? (
          <EmptyState icon={Users} title="No users">
            People appear here once they register on this instance.
          </EmptyState>
        ) : (
          <table className="pg-table pg-rtable">
            <thead>
              <tr>
                <th scope="col" className="pl-4">User</th>
                <th scope="col">Access</th>
                <th scope="col">Status</th>
                <th scope="col" className="pg-cell-num">Workspaces</th>
                <th scope="col">Joined</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const isSelf = u.id === currentUserId;
                return (
                  <tr key={u.id}>
                    <td className="pg-cell-lead pl-4">
                      <div className="pg-cell-person">
                        <span className="pg-avatar" aria-hidden="true">
                          {initialsOf(u.name || u.email)}
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-baseline gap-1.5">
                            <span className="truncate font-medium">{u.name}</span>
                            {isSelf && <span className="pg-muted shrink-0 text-[12.5px]">(you)</span>}
                          </div>
                          <span className="pg-cell-sub">{u.email}</span>
                        </div>
                      </div>
                    </td>
                    <td data-label="Access">
                      {u.role === "admin" ? (
                        <span className="pg-badge" data-state="degraded">
                          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                          Server admin
                        </span>
                      ) : (
                        <span className="pg-muted">User</span>
                      )}
                    </td>
                    <td data-label="Status">
                      {u.banned ? (
                        <span className="pg-state" data-state="down">
                          <StatusGlyph state="down" size={9} />
                          Banned
                        </span>
                      ) : (
                        <span className="pg-state" data-state="up">
                          <StatusGlyph state="up" size={9} />
                          Active
                        </span>
                      )}
                    </td>
                    <td data-label="Workspaces" className="pg-cell-num">
                      {formatCount(u.org_count)}
                    </td>
                    <td data-label="Joined" className="pg-muted">
                      <span title={formatDateTime(u.created_at)}>{relativeTime(u.created_at)}</span>
                    </td>
                    <td className="pg-cell-act">
                      {!isSelf && (
                        <Menu
                          label={`Actions for ${u.name}`}
                          triggerLabel={`More actions for ${u.name}`}
                          triggerClassName="pg-icon-btn"
                          align="end"
                          items={[
                            u.role === "admin"
                              ? {
                                  label: "Remove server admin",
                                  icon: ShieldOff,
                                  onSelect: () => {
                                    setActionError(null);
                                    setPending({ kind: "role", user: u });
                                  },
                                }
                              : {
                                  label: "Make server admin",
                                  icon: ShieldCheck,
                                  onSelect: () => {
                                    setActionError(null);
                                    setPending({ kind: "role", user: u });
                                  },
                                },
                            { separator: true },
                            u.banned
                              ? {
                                  label: "Unban user",
                                  icon: UserCheck,
                                  onSelect: () => run(() => toggleBan(u)),
                                }
                              : {
                                  label: "Ban user",
                                  icon: Ban,
                                  danger: true,
                                  onSelect: () => {
                                    setActionError(null);
                                    setPending({ kind: "ban", user: u });
                                  },
                                },
                          ]}
                        >
                          <MoreHorizontal className="h-4 w-4" />
                        </Menu>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      {/* Organizations */}
      <section aria-labelledby="admin-orgs-title" className="pg-panel overflow-hidden">
        <div className="pg-panel__head">
          <h2 id="admin-orgs-title" className="pg-section-title flex items-baseline gap-2">
            Organizations
            {orgs && <span className="pg-count">{orgs.length}</span>}
          </h2>
        </div>
        {orgs === null ? (
          error ? null : <TableSkeleton rows={2} label="Loading organizations" />
        ) : orgs.length === 0 ? (
          <EmptyState icon={Building2} title="No organizations">
            Workspaces appear here once someone creates one.
          </EmptyState>
        ) : (
          <table className="pg-table pg-rtable">
            <thead>
              <tr>
                <th scope="col" className="pl-4">Name</th>
                <th scope="col">Slug</th>
                <th scope="col" className="pg-cell-num">Members</th>
                <th scope="col" className="pg-cell-num">Monitors</th>
                <th scope="col" className="pr-4">Created</th>
              </tr>
            </thead>
            <tbody>
              {orgs.map((o) => (
                <tr key={o.id}>
                  <td className="pg-cell-lead pl-4">
                    <span className="block truncate font-medium">{o.name}</span>
                  </td>
                  <td data-label="Slug">
                    {o.slug ? <span className="pg-chip">{o.slug}</span> : <span className="pg-muted">No slug</span>}
                  </td>
                  <td data-label="Members" className="pg-cell-num">
                    {formatCount(o.member_count)}
                  </td>
                  <td data-label="Monitors" className="pg-cell-num">
                    {formatCount(o.monitor_count)}
                  </td>
                  <td data-label="Created" className="pg-muted pr-4">
                    <span title={formatDateTime(o.created_at)}>{relativeTime(o.created_at)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <Dialog
        open={pending !== null}
        onClose={() => setPending(null)}
        title={
          pending?.kind === "ban"
            ? "Ban user"
            : promoting
              ? "Make server admin"
              : "Remove server admin"
        }
        description={
          pendingUser
            ? pending?.kind === "ban"
              ? `${pendingUser.name} cannot sign in until you unban them.`
              : promoting
                ? `${pendingUser.name} gets full control of this instance: every user, organization and global probe.`
                : `${pendingUser.name} keeps their workspace roles but loses instance-wide admin access.`
            : undefined
        }
      >
        {actionError && (
          <div role="alert" className="pg-notice mb-4" data-tone="down">
            <StatusGlyph state="down" size={9} />
            <span>{actionError}</span>
          </div>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={() => setPending(null)} className="pg-btn pg-btn--secondary">
            Cancel
          </button>
          <button
            type="button"
            disabled={actionBusy}
            onClick={() => {
              if (!pending) return;
              const u = pending.user;
              void run(() => (pending.kind === "ban" ? toggleBan(u) : toggleRole(u)));
            }}
            className={`pg-btn ${pending?.kind === "ban" ? "pg-btn--danger" : "pg-btn--primary"}`}
          >
            {actionBusy
              ? "Working..."
              : pending?.kind === "ban"
                ? "Ban user"
                : promoting
                  ? "Make server admin"
                  : "Remove server admin"}
          </button>
        </div>
      </Dialog>
    </div>
  );
}
