import { MailPlus, MoreHorizontal, Trash2, UserMinus, Users } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { ArrowGlyph } from "../components/BrandMark";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { Menu, type MenuEntry } from "../components/Menu";
import { PageHeader } from "../components/PageHeader";
import type { AuthMeResponse } from "../lib/api";
import { authClient } from "../lib/auth-client";
import { relativeTime } from "../lib/time";

type Role = "owner" | "admin" | "member";

interface OrgMember {
  id: string;
  userId: string;
  role: string;
  createdAt?: string | Date;
  user: {
    name: string;
    email: string;
  };
}

interface OrgInvitation {
  id: string;
  email: string;
  role: string;
  status: string;
  expiresAt?: string | Date;
}

const ROLES: Array<{ value: Role; label: string }> = [
  { value: "member", label: "Member" },
  { value: "admin", label: "Admin" },
  { value: "owner", label: "Owner" },
];

const roleLabel = (r: string) => ROLES.find((x) => x.value === r)?.label ?? r;

export function OrganizationPage({ me }: { me: AuthMeResponse }) {
  const [members, setMembers] = useState<OrgMember[] | null>(null);
  const [invitations, setInvitations] = useState<OrgInvitation[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<Role>("member");
  const [inviting, setInviting] = useState(false);
  const [inviteMsg, setInviteMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [toRemove, setToRemove] = useState<OrgMember | null>(null);
  const [toCancel, setToCancel] = useState<OrgInvitation | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const activeOrg = me.memberships.find(
    (m) => m.organizationId === me.active_organization_id,
  );

  const loadMembers = async () => {
    if (!activeOrg) return;
    const res = await authClient.organization.getFullOrganization({
      query: { organizationId: activeOrg.organizationId },
    });
    if (res.error) {
      setLoadError(res.error.message || "Could not load members");
      setMembers((prev) => prev ?? []);
      return;
    }
    setLoadError(null);
    setMembers((res.data?.members ?? []) as unknown as OrgMember[]);
    setInvitations(
      ((res.data?.invitations ?? []) as unknown as OrgInvitation[]).filter(
        (i) => i.status === "pending",
      ),
    );
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload when the workspace changes
  useEffect(() => {
    loadMembers().catch((err) => {
      setLoadError(err instanceof Error ? err.message : "Could not load members");
      setMembers((prev) => prev ?? []);
    });
  }, [activeOrg?.organizationId]);

  const handleInvite = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeOrg) return;
    setInviteMsg(null);
    setInviting(true);
    try {
      const res = await authClient.organization.inviteMember({
        email: inviteEmail.trim(),
        role: inviteRole,
        organizationId: activeOrg.organizationId,
      });
      if (res.error) {
        setInviteMsg({ text: res.error.message || "Failed to send invitation", ok: false });
      } else {
        setInviteMsg({
          text: `Invitation created for ${inviteEmail.trim()} as ${roleLabel(inviteRole).toLowerCase()}.`,
          ok: true,
        });
        setInviteEmail("");
        await loadMembers();
      }
    } finally {
      setInviting(false);
    }
  };

  const handleRoleChange = async (memberId: string, role: Role) => {
    if (!activeOrg) return;
    setRowError(null);
    const res = await authClient.organization.updateMemberRole({
      memberId,
      role,
      organizationId: activeOrg.organizationId,
    });
    if (res.error) {
      setRowError(res.error.message || "Role update failed");
    } else {
      await loadMembers();
    }
  };

  const runConfirm = async () => {
    if (!activeOrg) return;
    setConfirmBusy(true);
    setConfirmError(null);
    try {
      const res = toRemove
        ? await authClient.organization.removeMember({
            memberIdOrEmail: toRemove.id,
            organizationId: activeOrg.organizationId,
          })
        : toCancel
          ? await authClient.organization.cancelInvitation({ invitationId: toCancel.id })
          : null;
      if (res?.error) {
        setConfirmError(res.error.message || "Request failed");
        return;
      }
      setToRemove(null);
      setToCancel(null);
      await loadMembers();
    } finally {
      setConfirmBusy(false);
    }
  };

  const canManage =
    me.is_server_admin ||
    me.active_organization_role === "owner" ||
    me.active_organization_role === "admin";

  return (
    <div className="pg-enter space-y-6">
      <PageHeader
        title={activeOrg?.name ?? "Organization"}
        description="Invite teammates and choose what each of them can change in this workspace."
      />

      {canManage && (
        <section aria-labelledby="invite-title" className="pg-panel p-5 sm:p-6">
          <h2 id="invite-title" className="pg-section-title">
            Invite a teammate
          </h2>
          <form onSubmit={handleInvite} className="mt-4 space-y-3">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,1fr)_200px_auto] md:items-end">
              <div>
                <label htmlFor="org-invite-email" className="pg-label">
                  Email address
                </label>
                <input
                  id="org-invite-email"
                  type="email"
                  required
                  autoComplete="off"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="teammate@company.example"
                  className="pg-input"
                />
              </div>
              <div>
                <label htmlFor="org-invite-role" className="pg-label">
                  Role
                </label>
                <select
                  id="org-invite-role"
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as Role)}
                  className="pg-select"
                >
                  {ROLES.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </div>
              <button type="submit" disabled={inviting} className="pg-btn pg-btn--primary">
                <span>{inviting ? "Sending..." : "Send invite"}</span>
                {!inviting && <ArrowGlyph />}
              </button>
            </div>
            {inviteMsg && (
              <p
                role={inviteMsg.ok ? "status" : "alert"}
                className="text-[14px]"
                style={{ color: inviteMsg.ok ? "var(--st-up)" : "var(--st-down)" }}
              >
                {inviteMsg.text}
              </p>
            )}
          </form>
        </section>
      )}

      <section aria-labelledby="members-title" className="pg-panel overflow-hidden">
        <div className="flex items-baseline justify-between gap-2 px-5 py-4">
          <h2 id="members-title" className="pg-section-title">
            Members
          </h2>
          {members && (
            <span className="font-mono text-[13px] tabular-nums" style={{ color: "var(--p-muted)" }}>
              {members.length}
            </span>
          )}
        </div>
        {(loadError || rowError) && (
          <p role="alert" className="px-5 pb-3 text-[14px]" style={{ color: "var(--st-down)" }}>
            {loadError ?? rowError}
          </p>
        )}
        {members === null ? (
          <ul aria-busy="true" aria-label="Loading members">
            {[0, 1].map((i) => (
              <li key={i} className="flex items-center gap-3 border-t px-5 py-4" style={{ borderColor: "var(--p-line)" }}>
                <div className="pg-skeleton h-9 w-9 rounded-full" />
                <div className="space-y-2">
                  <div className="pg-skeleton h-4 w-40" />
                  <div className="pg-skeleton h-3.5 w-56" />
                </div>
              </li>
            ))}
          </ul>
        ) : members.length === 0 ? (
          <div className="border-t p-4" style={{ borderColor: "var(--p-line)" }}>
            <EmptyState icon={Users} title="No members">
              Invite a teammate to share monitors, incidents and status pages.
            </EmptyState>
          </div>
        ) : (
          <ul className="divide-y border-t" style={{ borderColor: "var(--p-line)" }}>
            {members.map((m) => {
              const isSelf = m.userId === me.user.id;
              const initials = (m.user.name || m.user.email)
                .split(/\s+/)
                .map((p) => p[0])
                .join("")
                .slice(0, 2)
                .toUpperCase();
              const items: MenuEntry[] = [
                { heading: "Role" },
                ...ROLES.map((r) => ({
                  label: r.label,
                  checked: m.role === r.value,
                  onSelect: () => {
                    if (m.role !== r.value) void handleRoleChange(m.id, r.value);
                  },
                })),
                { separator: true },
                {
                  label: "Remove from workspace",
                  icon: UserMinus,
                  danger: true,
                  onSelect: () => {
                    setConfirmError(null);
                    setToRemove(m);
                  },
                },
              ];
              return (
                <li
                  key={m.id}
                  className="flex items-center gap-3 px-5 py-3.5"
                  style={{ borderColor: "var(--p-line)" }}
                >
                  <span
                    aria-hidden="true"
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border text-[13px] font-medium"
                    style={{ borderColor: "var(--p-line-strong)", color: "var(--p-muted)" }}
                  >
                    {initials}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-[15px] font-medium">{m.user.name}</span>
                      {isSelf && (
                        <span className="text-[13px]" style={{ color: "var(--p-muted)" }}>
                          (you)
                        </span>
                      )}
                    </div>
                    <div className="truncate text-[14px]" style={{ color: "var(--p-muted)" }}>
                      {m.user.email}
                    </div>
                  </div>
                  <span className="pg-chip shrink-0 capitalize">{roleLabel(m.role)}</span>
                  {canManage && !isSelf ? (
                    <Menu
                      label={`Manage ${m.user.name}`}
                      triggerLabel={`Manage ${m.user.name}`}
                      triggerClassName="pg-icon-btn"
                      align="end"
                      items={items}
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </Menu>
                  ) : (
                    canManage && <span className="hidden w-[38px] sm:block" aria-hidden="true" />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {invitations.length > 0 && (
        <section aria-labelledby="invites-title" className="pg-panel overflow-hidden">
          <div className="flex items-baseline justify-between gap-2 px-5 py-4">
            <h2 id="invites-title" className="pg-section-title">
              Pending invitations
            </h2>
            <span className="font-mono text-[13px] tabular-nums" style={{ color: "var(--p-muted)" }}>
              {invitations.length}
            </span>
          </div>
          <ul className="divide-y border-t" style={{ borderColor: "var(--p-line)" }}>
            {invitations.map((inv) => (
              <li
                key={inv.id}
                className="flex items-center gap-3 px-5 py-3.5"
                style={{ borderColor: "var(--p-line)" }}
              >
                <span
                  aria-hidden="true"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-dashed"
                  style={{ borderColor: "var(--p-line-strong)", color: "var(--p-muted)" }}
                >
                  <MailPlus className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[15px]">{inv.email}</div>
                  {inv.expiresAt && (
                    <div className="text-[13px]" style={{ color: "var(--p-muted)" }}>
                      Expires {relativeTime(new Date(inv.expiresAt).toISOString())}
                    </div>
                  )}
                </div>
                <span className="pg-chip shrink-0">{roleLabel(inv.role)}</span>
                {canManage && (
                  <Menu
                    label={`Actions for invitation to ${inv.email}`}
                    triggerLabel={`More actions for ${inv.email}`}
                    triggerClassName="pg-icon-btn"
                    align="end"
                    items={[
                      {
                        label: "Cancel invitation",
                        icon: Trash2,
                        danger: true,
                        onSelect: () => {
                          setConfirmError(null);
                          setToCancel(inv);
                        },
                      },
                    ]}
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </Menu>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <Dialog
        open={toRemove !== null || toCancel !== null}
        onClose={() => {
          setToRemove(null);
          setToCancel(null);
        }}
        title={toRemove ? "Remove member" : "Cancel invitation"}
        description={
          toRemove
            ? `${toRemove.user.name} loses access to ${activeOrg?.name ?? "this workspace"} right away. You can invite them again later.`
            : toCancel
              ? `The invitation link sent to ${toCancel.email} stops working.`
              : undefined
        }
      >
        {confirmError && (
          <p role="alert" className="mb-3 text-[14px]" style={{ color: "var(--st-down)" }}>
            {confirmError}
          </p>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={() => {
              setToRemove(null);
              setToCancel(null);
            }}
            className="pg-btn pg-btn--secondary"
          >
            Keep
          </button>
          <button
            type="button"
            onClick={runConfirm}
            disabled={confirmBusy}
            className="pg-btn pg-btn--danger"
          >
            {confirmBusy ? "Working..." : toRemove ? "Remove member" : "Cancel invitation"}
          </button>
        </div>
      </Dialog>
    </div>
  );
}
