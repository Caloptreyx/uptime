import { Ban, MoreHorizontal, ShieldCheck, ShieldOff, UserCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { useConfirm } from "../components/Confirm";
import { Menu } from "../components/Menu";
import { Notice } from "../components/Notice";
import { PageHeader, Section } from "../components/PageHeader";
import { Person } from "../components/Person";
import { StatusText } from "../components/StatusBadge";
import { type AdminOrg, type AdminStats, type AdminUser, api } from "../lib/api";
import { formatCount, formatDateTime, plural } from "../lib/format";
import { relativeTime } from "../lib/time";

/** Everything on this server, across organizations; server admins only. */
export function AdminPage({ currentUserId }: { currentUserId: string }) {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [orgs, setOrgs] = useState<AdminOrg[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ask, confirmDialog] = useConfirm();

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
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load the server data"));
  };
  useEffect(load, []);

  const setRole = async (u: AdminUser, role: "admin" | "user") => {
    await api(`/api/v1/admin/users/${u.id}/role`, { method: "PATCH", body: JSON.stringify({ role }) });
    load();
  };
  const setBanned = async (u: AdminUser, banned: boolean) => {
    await api(`/api/v1/admin/users/${u.id}/ban`, {
      method: "PATCH",
      body: JSON.stringify({ banned, reason: "Updated by Server Admin" }),
    });
    load();
  };

  const offline = stats ? stats.total_workers - stats.online_workers : 0;
  const figures: Array<{ label: string; value?: number; of?: number }> = [
    { label: "Users", value: stats?.total_users },
    { label: "Organizations", value: stats?.total_organizations },
    { label: "Monitors", value: stats?.total_monitors },
    { label: "Probes online", value: stats?.online_workers, of: stats?.total_workers },
    { label: "Checks in 24 hours", value: stats?.checks_last_24h },
  ];

  return (
    <div className="space-y-9">
      <PageHeader title="Server admin" description="Every account and organization on this server." />

      {error && (
        <Notice
          tone="down"
          action={
            <button type="button" onClick={load} className="pg-btn pg-btn--secondary pg-btn--compact">
              Try again
            </button>
          }
        >
          {error}
        </Notice>
      )}

      <section aria-label="Totals" className="pg-panel px-5 py-5">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-3 lg:grid-cols-5">
          {figures.map(({ label, value, of }) => (
            <div key={label} className="pg-fig flex flex-col-reverse justify-end">
              <dt className="pg-fig__label">{label}</dt>
              <dd className="pg-fig__value">
                {value === undefined ? <span className="pg-skeleton inline-block h-7 w-14" /> : formatCount(value)}
                {of !== undefined && <span className="pg-unit">of {formatCount(of)}</span>}
              </dd>
            </div>
          ))}
        </dl>
        {offline > 0 && (
          <p className="mt-4 border-t border-[var(--p-line)] pt-3">
            <StatusText state="degraded" label={`${plural(offline, "probe")} offline`} />
          </p>
        )}
      </section>

      <Section id="admin-users" title="Users" aside={users && <span className="pg-num">{users.length}</span>}>
        {users === null ? (
          !error && <div className="pg-skeleton h-48" role="status" aria-label="Loading users" />
        ) : (
          <div className="pg-panel overflow-hidden">
            <table className="pg-table pg-table--stack">
              <thead>
                <tr>
                  <th scope="col">User</th>
                  <th scope="col">Access</th>
                  <th scope="col">Sign-in</th>
                  <th scope="col">Organizations</th>
                  <th scope="col">Joined</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => {
                  const admin = u.role === "admin";
                  return (
                    <tr key={u.id}>
                      <td>
                        <Person name={u.name} email={u.email} self={u.id === currentUserId} />
                      </td>
                      <td data-label="Access" className={admin ? "font-semibold" : undefined}>
                        {admin ? "Server admin" : "User"}
                      </td>
                      <td data-label="Sign-in">
                        <StatusText state={u.banned ? "down" : "up"} label={u.banned ? "Banned" : "Allowed"} />
                      </td>
                      <td data-label="Organizations" className="pg-num">
                        {formatCount(u.org_count)}
                      </td>
                      <td data-label="Joined">
                        <time dateTime={u.created_at} title={formatDateTime(u.created_at)}>
                          {relativeTime(u.created_at)}
                        </time>
                      </td>
                      <td className="pg-right">
                        {u.id !== currentUserId && (
                          <Menu
                            label={`Actions for ${u.name}`}
                            triggerLabel={`More actions for ${u.name}`}
                            triggerClassName="pg-icon-btn"
                            align="end"
                            items={[
                              admin
                                ? {
                                    label: "Remove server admin",
                                    icon: ShieldOff,
                                    onSelect: () =>
                                      ask({
                                        title: `Remove ${u.name} as server admin?`,
                                        body: "They keep their roles in organizations but lose access to this page.",
                                        action: "Remove server admin",
                                        run: () => setRole(u, "user"),
                                      }),
                                  }
                                : {
                                    label: "Make server admin",
                                    icon: ShieldCheck,
                                    onSelect: () =>
                                      ask({
                                        title: `Make ${u.name} a server admin?`,
                                        body: "They get full control of this server: every user, organization and shared probe.",
                                        action: "Make server admin",
                                        safe: true,
                                        run: () => setRole(u, "admin"),
                                      }),
                                  },
                              { separator: true },
                              u.banned
                                ? {
                                    label: "Unban user",
                                    icon: UserCheck,
                                    onSelect: () =>
                                      ask({
                                        title: `Unban ${u.name}?`,
                                        body: "They can sign in again.",
                                        action: "Unban user",
                                        safe: true,
                                        run: () => setBanned(u, false),
                                      }),
                                  }
                                : {
                                    label: "Ban user",
                                    icon: Ban,
                                    danger: true,
                                    onSelect: () =>
                                      ask({
                                        title: `Ban ${u.name}?`,
                                        body: "They cannot sign in until you unban them.",
                                        action: "Ban user",
                                        run: () => setBanned(u, true),
                                      }),
                                  },
                            ]}
                          >
                            <MoreHorizontal aria-hidden="true" />
                          </Menu>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section id="admin-orgs" title="Organizations" aside={orgs && <span className="pg-num">{orgs.length}</span>}>
        {orgs === null ? (
          !error && <div className="pg-skeleton h-36" role="status" aria-label="Loading organizations" />
        ) : orgs.length === 0 ? (
          <p className="pg-panel px-5 py-4">Nobody has created an organization yet.</p>
        ) : (
          <div className="pg-panel overflow-hidden">
            <table className="pg-table pg-table--stack">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Short name</th>
                  <th scope="col">Members</th>
                  <th scope="col">Monitors</th>
                  <th scope="col">Created</th>
                </tr>
              </thead>
              <tbody>
                {orgs.map((o) => (
                  <tr key={o.id}>
                    <td className="font-semibold">{o.name}</td>
                    <td data-label="Short name" className="font-mono text-[14px]">
                      {o.slug || "None"}
                    </td>
                    <td data-label="Members" className="pg-num">
                      {formatCount(o.member_count)}
                    </td>
                    <td data-label="Monitors" className="pg-num">
                      {formatCount(o.monitor_count)}
                    </td>
                    <td data-label="Created">
                      <time dateTime={o.created_at} title={formatDateTime(o.created_at)}>
                        {relativeTime(o.created_at)}
                      </time>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      {confirmDialog}
    </div>
  );
}
