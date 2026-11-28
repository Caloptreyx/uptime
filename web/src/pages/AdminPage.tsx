import { Ban, Building2, MoreHorizontal, ShieldCheck, ShieldOff, UserCheck, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { Menu } from "../components/Menu";
import { PageHeader } from "../components/PageHeader";
import { type AdminOrg, type AdminStats, type AdminUser, api } from "../lib/api";
import { relativeTime } from "../lib/time";

type PendingAction = { kind: "ban" | "role"; user: AdminUser };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function Tag({ tone, children }: { tone: "warn" | "down"; children: string }) {
  return (
    <span
      className="rounded-[4px] border px-2 py-0.5 text-[12px] font-medium"
      style={{
        color: `var(--st-${tone})`,
        borderColor: `var(--st-${tone}-line)`,
        backgroundColor: `var(--st-${tone}-bg)`,
      }}
    >
      {children}
    </span>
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

  const statItems = [
    { label: "Users", value: stats ? String(stats.total_users) : null },
    { label: "Organizations", value: stats ? String(stats.total_organizations) : null },
    { label: "Monitors", value: stats ? String(stats.total_monitors) : null },
    {
      label: "Probes online",
      value: stats ? `${stats.online_workers} / ${stats.total_workers}` : null,
    },
    {
      label: "Checks, last 24h",
      value: stats ? stats.checks_last_24h.toLocaleString() : null,
    },
  ];

  const pendingUser = pending?.user;
  const promoting = pendingUser?.role !== "admin";

  return (
    <div className="pg-enter space-y-6">
      <PageHeader
        eyebrow={
          <span className="text-[13px] font-medium" style={{ color: "var(--st-warn)" }}>
            Instance admin
          </span>
        }
        title="Server admin"
        description="Users, organizations, probes and check volume across this whole Uptime instance."
      />

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border px-4 py-3 text-[14px]"
          style={{
            borderColor: "var(--st-down-line)",
            backgroundColor: "var(--st-down-bg)",
            color: "var(--st-down)",
          }}
        >
          <span>{error}</span>
          <button type="button" onClick={load} className="pg-btn pg-btn--secondary pg-btn--compact">
            Try again
          </button>
        </div>
      )}

      {/* Stats strip */}
      <section aria-label="Instance totals" className="pg-panel overflow-hidden">
        <dl className="grid grid-cols-2 gap-px sm:grid-cols-3 lg:grid-cols-5" style={{ backgroundColor: "var(--p-line)" }}>
          {statItems.map((s, i) => (
            <div
              key={s.label}
              className={`p-5 ${i === statItems.length - 1 ? "col-span-2 sm:col-span-1" : ""}`}
              style={{ backgroundColor: "var(--p-surface)" }}
            >
              <dt className="text-[13px]" style={{ color: "var(--p-muted)" }}>
                {s.label}
              </dt>
              <dd className="mt-2 font-mono text-[26px] font-medium leading-none tabular-nums">
                {s.value ?? <span className="pg-skeleton inline-block h-[26px] w-14 align-middle" />}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      {/* Users */}
      <section aria-labelledby="admin-users-title" className="pg-panel overflow-hidden">
        <div className="flex items-baseline justify-between gap-2 px-5 py-4">
          <h2 id="admin-users-title" className="pg-section-title">
            Users
          </h2>
          {users && (
            <span className="font-mono text-[13px] tabular-nums" style={{ color: "var(--p-muted)" }}>
              {users.length}
            </span>
          )}
        </div>
        <div
          className="hidden grid-cols-[minmax(0,2fr)_minmax(0,1fr)_100px_120px_44px] gap-4 border-t px-5 py-2.5 text-[13px] md:grid"
          style={{ borderColor: "var(--p-line)", color: "var(--p-muted)" }}
          aria-hidden="true"
        >
          <span>User</span>
          <span>Access</span>
          <span>Workspaces</span>
          <span>Joined</span>
          <span />
        </div>
        {users === null ? (
          <ul aria-busy="true" aria-label="Loading users">
            {[0, 1, 2].map((i) => (
              <li key={i} className="space-y-2 border-t px-5 py-4" style={{ borderColor: "var(--p-line)" }}>
                <div className="pg-skeleton h-4 w-40" />
                <div className="pg-skeleton h-3.5 w-60 max-w-full" />
              </li>
            ))}
          </ul>
        ) : users.length === 0 ? (
          <div className="border-t p-4" style={{ borderColor: "var(--p-line)" }}>
            <EmptyState icon={Users} title="No users">
              People appear here once they register on this instance.
            </EmptyState>
          </div>
        ) : (
          <ul className="divide-y border-t" style={{ borderColor: "var(--p-line)" }}>
            {users.map((u) => {
              const isSelf = u.id === currentUserId;
              return (
                <li
                  key={u.id}
                  className="relative flex flex-wrap items-center gap-x-4 gap-y-1.5 px-5 py-4 md:grid md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_100px_120px_44px] md:gap-4"
                  style={{ borderColor: "var(--p-line)" }}
                >
                  <div className="w-full min-w-0 pr-12 md:w-auto md:pr-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-[15px] font-medium">{u.name}</span>
                      {isSelf && (
                        <span className="text-[13px]" style={{ color: "var(--p-muted)" }}>
                          (you)
                        </span>
                      )}
                    </div>
                    <div className="truncate text-[14px]" style={{ color: "var(--p-muted)" }}>
                      {u.email}
                    </div>
                  </div>
                  <div className="flex w-full flex-wrap items-center gap-1.5 md:w-auto">
                    {u.role === "admin" ? (
                      <Tag tone="warn">Server admin</Tag>
                    ) : (
                      <span className="text-[14px]" style={{ color: "var(--p-muted)" }}>
                        User
                      </span>
                    )}
                    {u.banned && <Tag tone="down">Banned</Tag>}
                  </div>
                  <div className="text-[14px] md:font-mono md:tabular-nums" style={{ color: "var(--p-muted)" }}>
                    <span className="md:hidden">{plural(u.org_count, "workspace")}</span>
                    <span className="hidden md:inline">{u.org_count}</span>
                  </div>
                  <div
                    className="text-[14px]"
                    style={{ color: "var(--p-muted)" }}
                    title={new Date(u.created_at).toLocaleString()}
                  >
                    <span className="md:hidden">Joined </span>
                    {relativeTime(u.created_at)}
                  </div>
                  <div className="absolute right-3 top-3 md:static">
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
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {actionError && !pending && (
          <p role="alert" className="border-t px-5 py-3 text-[14px]" style={{ borderColor: "var(--p-line)", color: "var(--st-down)" }}>
            {actionError}
          </p>
        )}
      </section>

      {/* Organizations */}
      <section aria-labelledby="admin-orgs-title" className="pg-panel overflow-hidden">
        <div className="flex items-baseline justify-between gap-2 px-5 py-4">
          <h2 id="admin-orgs-title" className="pg-section-title">
            Organizations
          </h2>
          {orgs && (
            <span className="font-mono text-[13px] tabular-nums" style={{ color: "var(--p-muted)" }}>
              {orgs.length}
            </span>
          )}
        </div>
        <div
          className="hidden grid-cols-[minmax(0,2fr)_minmax(0,1fr)_100px_100px_120px] gap-4 border-t px-5 py-2.5 text-[13px] md:grid"
          style={{ borderColor: "var(--p-line)", color: "var(--p-muted)" }}
          aria-hidden="true"
        >
          <span>Name</span>
          <span>Slug</span>
          <span>Members</span>
          <span>Monitors</span>
          <span>Created</span>
        </div>
        {orgs === null ? (
          <ul aria-busy="true" aria-label="Loading organizations">
            {[0, 1].map((i) => (
              <li key={i} className="space-y-2 border-t px-5 py-4" style={{ borderColor: "var(--p-line)" }}>
                <div className="pg-skeleton h-4 w-44" />
                <div className="pg-skeleton h-3.5 w-28" />
              </li>
            ))}
          </ul>
        ) : orgs.length === 0 ? (
          <div className="border-t p-4" style={{ borderColor: "var(--p-line)" }}>
            <EmptyState icon={Building2} title="No organizations">
              Workspaces appear here once someone creates one.
            </EmptyState>
          </div>
        ) : (
          <ul className="divide-y border-t" style={{ borderColor: "var(--p-line)" }}>
            {orgs.map((o) => (
              <li
                key={o.id}
                className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-4 md:grid md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_100px_100px_120px] md:gap-4"
                style={{ borderColor: "var(--p-line)" }}
              >
                <span className="w-full truncate text-[15px] font-medium md:w-auto">{o.name}</span>
                <span className="truncate font-mono text-[13px]" style={{ color: "var(--p-muted)" }}>
                  {o.slug ?? "No slug"}
                </span>
                <span className="text-[14px] md:font-mono md:tabular-nums" style={{ color: "var(--p-muted)" }}>
                  <span className="md:hidden">{plural(o.member_count, "member")}</span>
                  <span className="hidden md:inline">{o.member_count}</span>
                </span>
                <span className="text-[14px] md:font-mono md:tabular-nums" style={{ color: "var(--p-muted)" }}>
                  <span className="md:hidden">{plural(o.monitor_count, "monitor")}</span>
                  <span className="hidden md:inline">{o.monitor_count}</span>
                </span>
                <span
                  className="text-[14px]"
                  style={{ color: "var(--p-muted)" }}
                  title={new Date(o.created_at).toLocaleString()}
                >
                  <span className="md:hidden">Created </span>
                  {relativeTime(o.created_at)}
                </span>
              </li>
            ))}
          </ul>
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
          <p role="alert" className="mb-3 text-[14px]" style={{ color: "var(--st-down)" }}>
            {actionError}
          </p>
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
