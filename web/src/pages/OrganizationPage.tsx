import {
  Building2,
  Link2,
  LogOut,
  MailPlus,
  MoreHorizontal,
  Trash2,
  UserMinus,
  Users,
} from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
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

interface InvitationDetails {
  id: string;
  email: string;
  role: string;
  organizationName: string;
  inviterEmail: string;
  expiresAt: string | Date;
}

type PendingAction =
  | { kind: "remove"; member: OrgMember }
  | { kind: "cancel"; invitation: OrgInvitation }
  | { kind: "leave" };

const ROLES: Array<{ value: Role; label: string }> = [
  { value: "member", label: "Member" },
  { value: "admin", label: "Admin" },
  { value: "owner", label: "Owner" },
];

const roleLabel = (r: string) => ROLES.find((x) => x.value === r)?.label ?? r;

/** Better Auth error codes whose stock message is unclear in this UI. */
const ERROR_COPY: Record<string, string> = {
  YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION:
    "This invitation was sent to a different email address. Sign in with the invited address to accept it.",
  INVITATION_NOT_FOUND:
    "This invitation is no longer valid. It may have expired, been cancelled or already been used.",
  YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER:
    "You are the only owner. Make another member an owner before you leave.",
  YOU_CANNOT_LEAVE_THE_ORGANIZATION_WITHOUT_AN_OWNER:
    "A workspace needs at least one owner. Make another member an owner first.",
  EMAIL_VERIFICATION_REQUIRED_FOR_INVITATION:
    "Verify your email address to open this invitation. Use the link we emailed you, or send a new one.",
  EMAIL_VERIFICATION_REQUIRED_BEFORE_ACCEPTING_OR_REJECTING_INVITATION:
    "Verify your email address before you accept or decline this invitation. Use the link we emailed you, or send a new one.",
};

/** Invitation errors the signed-in user fixes by verifying their email address. */
const VERIFY_EMAIL_CODES: Record<string, true> = {
  EMAIL_VERIFICATION_REQUIRED_FOR_INVITATION: true,
  EMAIL_VERIFICATION_REQUIRED_BEFORE_ACCEPTING_OR_REJECTING_INVITATION: true,
};

function authErrorText(
  err: { message?: string; code?: string } | null | undefined,
  fallback: string,
): string {
  return (err?.code && ERROR_COPY[err.code]) || err?.message || fallback;
}

/** Uptime sends no invitation emails, so admins share this link; it opens this page. */
const inviteLink = (id: string) =>
  `${window.location.origin}/organization?invitation=${encodeURIComponent(id)}`;

/** Accept or decline an invitation opened from a shared link (`?invitation=<id>`). */
function InvitationPanel({ invitationId, onDone }: { invitationId: string; onDone: () => void }) {
  const [details, setDetails] = useState<InvitationDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsVerifiedEmail, setNeedsVerifiedEmail] = useState(false);
  const [verifyMail, setVerifyMail] = useState<"idle" | "sending" | "sent">("idle");
  const [busy, setBusy] = useState<"accept" | "decline" | null>(null);

  useEffect(() => {
    let cancelled = false;
    authClient.organization
      .getInvitation({ query: { id: invitationId } })
      .then((res) => {
        if (cancelled) return;
        if (res.error) {
          setNeedsVerifiedEmail(VERIFY_EMAIL_CODES[res.error.code ?? ""] === true);
          setError(authErrorText(res.error, "Could not load this invitation."));
        } else {
          setDetails(res.data as unknown as InvitationDetails);
        }
      })
      .catch(() => {
        if (!cancelled) setError("Could not load this invitation.");
      });
    return () => {
      cancelled = true;
    };
  }, [invitationId]);

  const respond = async (accept: boolean) => {
    setBusy(accept ? "accept" : "decline");
    setError(null);
    const res = accept
      ? await authClient.organization.acceptInvitation({ invitationId })
      : await authClient.organization.rejectInvitation({ invitationId });
    if (res.error) {
      setBusy(null);
      setNeedsVerifiedEmail(VERIFY_EMAIL_CODES[res.error.code ?? ""] === true);
      setError(authErrorText(res.error, "Could not update this invitation."));
      return;
    }
    if (accept) {
      // Accepting makes the workspace active in the session; reload so every view uses it.
      window.location.assign("/");
      return;
    }
    setBusy(null);
    onDone();
  };

  // The link signs the user in again and brings them back to this invitation.
  const sendVerificationLink = async () => {
    setVerifyMail("sending");
    const session = await authClient.getSession();
    const userEmail = session.data?.user.email;
    const res = userEmail
      ? await authClient.sendVerificationEmail({
          email: userEmail,
          callbackURL: `/organization?invitation=${encodeURIComponent(invitationId)}`,
        })
      : null;
    if (!res || res.error) {
      setVerifyMail("idle");
      setError(res?.error?.message || "Could not send a verification link.");
      return;
    }
    setVerifyMail("sent");
  };

  return (
    <section aria-labelledby="invitation-title" className="pg-panel p-5 sm:p-6">
      <h2 id="invitation-title" className="pg-section-title">
        {details ? `Join ${details.organizationName}` : "Workspace invitation"}
      </h2>
      {details === null && error === null && (
        <div className="mt-3 space-y-2" aria-busy="true">
          <div className="pg-skeleton h-4 w-72 max-w-full" />
          <div className="pg-skeleton h-4 w-48" />
        </div>
      )}
      {details && (
        <p className="mt-2 text-[14px]" style={{ color: "var(--p-muted)" }}>
          {details.inviterEmail} invited {details.email} to join as{" "}
          {roleLabel(details.role).toLowerCase()}. The invitation expires{" "}
          {relativeTime(new Date(details.expiresAt).toISOString())}.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-[14px]" style={{ color: "var(--st-down)" }}>
          {error}
        </p>
      )}
      <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row">
        {needsVerifiedEmail && (
          <button
            type="button"
            disabled={verifyMail !== "idle"}
            onClick={sendVerificationLink}
            className="pg-btn pg-btn--primary"
          >
            {verifyMail === "sending"
              ? "Sending..."
              : verifyMail === "sent"
                ? "Link sent, check your email"
                : "Send verification link"}
          </button>
        )}
        {details ? (
          <>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => respond(true)}
              className="pg-btn pg-btn--primary"
            >
              <span>{busy === "accept" ? "Joining..." : "Accept invitation"}</span>
              {busy !== "accept" && <ArrowGlyph />}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => respond(false)}
              className="pg-btn pg-btn--secondary"
            >
              {busy === "decline" ? "Declining..." : "Decline"}
            </button>
          </>
        ) : (
          error && (
            <button type="button" onClick={onDone} className="pg-btn pg-btn--secondary">
              Dismiss
            </button>
          )
        )}
      </div>
    </section>
  );
}

/** First-run state for accounts that belong to no workspace yet. */
function NoWorkspace({ invitationId, onInvitationDone }: { invitationId: string | null; onInvitationDone: () => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Write a name for the workspace.");
      return;
    }
    setBusy(true);
    setError(null);
    const slug = trimmed
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const res = await authClient.organization.create({
      name: trimmed,
      slug: `${slug || "org"}-${Math.random().toString(36).slice(2, 6)}`,
    });
    if (res.error || !res.data?.id) {
      setBusy(false);
      setError(res.error?.message || "Could not create the workspace. Try again.");
      return;
    }
    await authClient.organization.setActive({ organizationId: res.data.id });
    window.location.assign("/");
  };

  return (
    <div className="pg-enter space-y-6">
      <PageHeader
        title="Organization"
        description="Monitors, incidents and status pages live in a workspace. Join one you were invited to, or create your own."
      />
      {invitationId && <InvitationPanel invitationId={invitationId} onDone={onInvitationDone} />}
      <section aria-labelledby="create-ws-title" className="pg-panel p-5 sm:p-6">
        <div className="flex items-start gap-3">
          <Building2 className="mt-0.5 h-5 w-5 shrink-0" style={{ color: "var(--p-accent)" }} aria-hidden="true" />
          <div>
            <h2 id="create-ws-title" className="pg-section-title">
              You are not in a workspace yet
            </h2>
            <p className="mt-1 text-[14px]" style={{ color: "var(--p-muted)" }}>
              If a teammate invited you, open the invitation link they shared while signed in
              as this account. Otherwise create a workspace; you become its owner.
            </p>
          </div>
        </div>
        <form onSubmit={handleCreate} className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="w-full sm:max-w-sm">
            <label htmlFor="ws-name" className="pg-label">
              Workspace name
            </label>
            <input
              id="ws-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Platform team"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "ws-error" : undefined}
              className="pg-input"
            />
          </div>
          <button type="submit" disabled={busy} className="pg-btn pg-btn--primary">
            <span>{busy ? "Creating..." : "Create workspace"}</span>
            {!busy && <ArrowGlyph />}
          </button>
        </form>
        {error && (
          <p id="ws-error" role="alert" className="mt-3 text-[14px]" style={{ color: "var(--st-down)" }}>
            {error}
          </p>
        )}
      </section>
    </div>
  );
}

export function OrganizationPage({ me }: { me: AuthMeResponse }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const invitationId = searchParams.get("invitation");
  const [members, setMembers] = useState<OrgMember[] | null>(null);
  const [invitations, setInvitations] = useState<OrgInvitation[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<Role>("member");
  const [inviting, setInviting] = useState(false);
  const [inviteMsg, setInviteMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [createdLink, setCreatedLink] = useState<string | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  const [rowNotice, setRowNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const activeOrg = me.memberships.find(
    (m) => m.organizationId === me.active_organization_id,
  );
  // Organization permissions come from the membership role; Better Auth does not extend them to
  // server admins, so controls follow the role alone.
  const myRole = me.active_organization_role;
  const isOwner = myRole === "owner";
  const canManage = isOwner || myRole === "admin";
  const assignableRoles = isOwner ? ROLES : ROLES.filter((r) => r.value !== "owner");

  const clearInvitationParam = () => {
    const next = new URLSearchParams(searchParams);
    next.delete("invitation");
    setSearchParams(next, { replace: true });
  };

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

  if (!activeOrg) {
    return <NoWorkspace invitationId={invitationId} onInvitationDone={clearInvitationParam} />;
  }

  const copyLink = async (link: string, onCopied: () => void) => {
    try {
      await navigator.clipboard.writeText(link);
      onCopied();
    } catch {
      setRowNotice({ text: `Copy failed. The invite link is ${link}`, ok: false });
    }
  };

  const handleInvite = async (e: FormEvent) => {
    e.preventDefault();
    setInviteMsg(null);
    setCreatedLink(null);
    setInviting(true);
    try {
      const email = inviteEmail.trim();
      const res = await authClient.organization.inviteMember({
        email,
        role: inviteRole,
        organizationId: activeOrg.organizationId,
      });
      if (res.error || !res.data) {
        setInviteMsg({ text: res.error?.message || "Could not create the invitation", ok: false });
      } else {
        setInviteMsg({
          text: `Invitation created for ${email} as ${roleLabel(inviteRole).toLowerCase()}. Uptime does not email invitations, so send them this link. It works once they sign in or create an account with that address.`,
          ok: true,
        });
        setCreatedLink(inviteLink(res.data.id));
        setLinkCopied(false);
        setInviteEmail("");
        await loadMembers();
      }
    } finally {
      setInviting(false);
    }
  };

  const handleRoleChange = async (memberId: string, role: Role) => {
    setRowNotice(null);
    const res = await authClient.organization.updateMemberRole({
      memberId,
      role,
      organizationId: activeOrg.organizationId,
    });
    if (res.error) {
      setRowNotice({ text: authErrorText(res.error, "Role update failed"), ok: false });
    } else {
      await loadMembers();
    }
  };

  const runConfirm = async () => {
    if (!pending) return;
    setConfirmBusy(true);
    setConfirmError(null);
    try {
      const res =
        pending.kind === "remove"
          ? await authClient.organization.removeMember({
              memberIdOrEmail: pending.member.id,
              organizationId: activeOrg.organizationId,
            })
          : pending.kind === "cancel"
            ? await authClient.organization.cancelInvitation({ invitationId: pending.invitation.id })
            : await authClient.organization.leave({ organizationId: activeOrg.organizationId });
      if (res.error) {
        setConfirmError(authErrorText(res.error, "Request failed"));
        return;
      }
      if (pending.kind === "leave") {
        // The session switches to another workspace (or none); reload so every view follows.
        window.location.assign("/");
        return;
      }
      setPending(null);
      await loadMembers();
    } finally {
      setConfirmBusy(false);
    }
  };

  const openConfirm = (action: PendingAction) => {
    setConfirmError(null);
    setPending(action);
  };

  const confirmCopy =
    pending?.kind === "remove"
      ? {
          title: "Remove member",
          description: `${pending.member.user.name} loses access to ${activeOrg.name} right away. You can invite them again later.`,
          action: "Remove member",
        }
      : pending?.kind === "cancel"
        ? {
            title: "Cancel invitation",
            description: `The invitation link for ${pending.invitation.email} stops working.`,
            action: "Cancel invitation",
          }
        : {
            title: "Leave workspace",
            description: `You lose access to ${activeOrg.name} and its monitors right away. An admin has to invite you again to come back.`,
            action: "Leave workspace",
          };

  return (
    <div className="pg-enter space-y-6">
      <PageHeader
        title={activeOrg.name}
        description="Invite teammates and choose what each of them can change in this workspace."
      />

      {invitationId && <InvitationPanel invitationId={invitationId} onDone={clearInvitationParam} />}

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
                  {assignableRoles.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </div>
              <button type="submit" disabled={inviting} className="pg-btn pg-btn--primary">
                <span>{inviting ? "Creating..." : "Create invite"}</span>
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
            {createdLink && (
              <div className="flex flex-col gap-2 sm:flex-row">
                <label htmlFor="org-invite-link" className="sr-only">
                  Invite link
                </label>
                <input
                  id="org-invite-link"
                  type="text"
                  readOnly
                  value={createdLink}
                  onFocus={(e) => e.currentTarget.select()}
                  className="pg-input min-w-0 flex-1 font-mono text-[13px]"
                />
                <button
                  type="button"
                  onClick={() => copyLink(createdLink, () => setLinkCopied(true))}
                  className="pg-btn pg-btn--secondary shrink-0"
                >
                  <Link2 className="h-4 w-4" aria-hidden="true" />
                  <span>{linkCopied ? "Copied" : "Copy link"}</span>
                </button>
              </div>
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
        {(loadError || rowNotice) && (
          <p
            role={loadError || !rowNotice?.ok ? "alert" : "status"}
            className="px-5 pb-3 text-[14px]"
            style={{ color: loadError || !rowNotice?.ok ? "var(--st-down)" : "var(--st-up)" }}
          >
            {loadError ?? rowNotice?.text}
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
              // Only owners can change or remove another owner.
              const canManageRow = canManage && !isSelf && (isOwner || m.role !== "owner");
              const initials = (m.user.name || m.user.email)
                .split(/\s+/)
                .map((p) => p[0])
                .join("")
                .slice(0, 2)
                .toUpperCase();
              const items: MenuEntry[] = isSelf
                ? [
                    {
                      label: "Leave workspace",
                      icon: LogOut,
                      danger: true,
                      onSelect: () => openConfirm({ kind: "leave" }),
                    },
                  ]
                : [
                    { heading: "Role" },
                    ...assignableRoles.map((r) => ({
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
                      onSelect: () => openConfirm({ kind: "remove", member: m }),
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
                  {isSelf || canManageRow ? (
                    <Menu
                      label={isSelf ? "Your membership" : `Manage ${m.user.name}`}
                      triggerLabel={isSelf ? "Your membership" : `Manage ${m.user.name}`}
                      triggerClassName="pg-icon-btn"
                      align="end"
                      items={items}
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </Menu>
                  ) : (
                    <span className="hidden w-[38px] sm:block" aria-hidden="true" />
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
                        label: "Copy invite link",
                        icon: Link2,
                        onSelect: () =>
                          copyLink(inviteLink(inv.id), () =>
                            setRowNotice({ text: `Invite link for ${inv.email} copied.`, ok: true }),
                          ),
                      },
                      { separator: true },
                      {
                        label: "Cancel invitation",
                        icon: Trash2,
                        danger: true,
                        onSelect: () => openConfirm({ kind: "cancel", invitation: inv }),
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
        open={pending !== null}
        onClose={() => setPending(null)}
        title={confirmCopy.title}
        description={pending ? confirmCopy.description : undefined}
      >
        {confirmError && (
          <p role="alert" className="mb-3 text-[14px]" style={{ color: "var(--st-down)" }}>
            {confirmError}
          </p>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={() => setPending(null)} className="pg-btn pg-btn--secondary">
            Keep
          </button>
          <button
            type="button"
            onClick={runConfirm}
            disabled={confirmBusy}
            className="pg-btn pg-btn--danger"
          >
            {confirmBusy ? "Working..." : confirmCopy.action}
          </button>
        </div>
      </Dialog>
    </div>
  );
}
