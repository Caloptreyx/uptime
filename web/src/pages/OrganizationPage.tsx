import { Building2, Link2, LogOut, Trash2, UserMinus, Users } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ArrowGlyph } from "../components/BrandMark";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { StatusGlyph } from "../components/StatusBadge";
import type { AuthMeResponse } from "../lib/api";
import { authClient } from "../lib/auth-client";
import { formatDateTime } from "../lib/format";
import { relativeTime } from "../lib/time";
import "../styles/settings.css";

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
  inviterId?: string;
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

/** ISO text for a Better Auth date that may arrive as a string or a Date. */
const iso = (d: string | Date) => new Date(d).toISOString();

function initialsOf(text: string): string {
  return text
    .split(/\s+/)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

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
    <section aria-labelledby="invitation-title" className="pg-panel">
      <div className="pg-panel__head">
        <span className="text-[12.5px] font-medium" style={{ color: "var(--p-accent)" }}>
          Invitation
        </span>
        {details && (
          <span className="pg-muted text-[12.5px]" title={formatDateTime(iso(details.expiresAt))}>
            Expires {relativeTime(iso(details.expiresAt))}
          </span>
        )}
      </div>
      <div className="pg-panel__body space-y-4">
        <div className="flex items-start gap-3">
          <span className="pg-org-tile" aria-hidden="true">
            {details ? initialsOf(details.organizationName) : <Building2 className="h-4 w-4" />}
          </span>
          <div className="min-w-0">
            <h2 id="invitation-title" className="text-[18px] leading-snug">
              {details ? `Join ${details.organizationName}` : "Workspace invitation"}
            </h2>
            {details ? (
              <p className="pg-muted mt-1 text-[13.5px] leading-relaxed">
                {details.inviterEmail} invited you to share its monitors, incidents and status
                pages.
              </p>
            ) : (
              error === null && (
                <div className="mt-2 space-y-2" aria-busy="true" aria-label="Loading invitation">
                  <div className="pg-skeleton h-4 w-64 max-w-full" />
                  <div className="pg-skeleton h-4 w-40" />
                </div>
              )
            )}
          </div>
        </div>

        {details && (
          <dl className="pg-dl border-t pt-4" style={{ borderColor: "var(--p-line)" }}>
            <dt>Invited by</dt>
            <dd>{details.inviterEmail}</dd>
            <dt>Sent to</dt>
            <dd>{details.email}</dd>
            <dt>Role</dt>
            <dd>{roleLabel(details.role)}</dd>
          </dl>
        )}

        {error && (
          <div role="alert" className="pg-notice" data-tone="down">
            <StatusGlyph state="down" size={9} />
            <span>{error}</span>
          </div>
        )}

        {(details || error) && (
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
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
              <button type="button" onClick={onDone} className="pg-btn pg-btn--secondary">
                Dismiss
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/** First-run state for accounts that belong to no workspace yet. */
function NoWorkspace({
  me,
  invitationId,
  onInvitationDone,
}: {
  me: AuthMeResponse;
  invitationId: string | null;
  onInvitationDone: () => void;
}) {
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

  const firstName = me.user.name?.split(/\s+/)[0];

  return (
    <div className="pg-enter pg-settings space-y-6">
      <PageHeader
        eyebrow={<span className="pg-muted text-[12.5px] font-medium">You are not in a workspace yet</span>}
        title={firstName ? `Welcome, ${firstName}` : "Welcome to Uptime"}
        description="Monitors, incidents and status pages live in a workspace. Join one you were invited to, or create your own."
      />
      <div className="pg-welcome">
        {invitationId ? (
          <InvitationPanel invitationId={invitationId} onDone={onInvitationDone} />
        ) : (
          <section aria-labelledby="join-ws-title" className="pg-panel">
            <div className="pg-panel__head">
              <h2 id="join-ws-title" className="pg-section-title">
                Join a team workspace
              </h2>
              <Users className="pg-muted h-4 w-4" aria-hidden="true" />
            </div>
            <ol className="pg-panel__body space-y-3 text-[13.5px] leading-relaxed">
              <li className="flex gap-3">
                <span className="pg-welcome__step" aria-hidden="true">1</span>
                <span>
                  Ask an owner or admin of the workspace to invite{" "}
                  <strong className="font-medium">{me.user.email}</strong>.
                </span>
              </li>
              <li className="flex gap-3">
                <span className="pg-welcome__step" aria-hidden="true">2</span>
                <span>
                  Open the invitation link they share while signed in as this account. Uptime
                  does not email invitations, so the link comes from your teammate.
                </span>
              </li>
            </ol>
          </section>
        )}

        <section aria-labelledby="create-ws-title" className="pg-panel">
          <div className="pg-panel__head">
            <h2 id="create-ws-title" className="pg-section-title">
              Create a workspace
            </h2>
            <Building2 className="pg-muted h-4 w-4" aria-hidden="true" />
          </div>
          <form onSubmit={handleCreate} className="pg-panel__body space-y-4" noValidate>
            <p className="pg-muted text-[13.5px] leading-relaxed">
              Start your own workspace for monitors and status pages. You become its owner and
              can invite teammates later.
            </p>
            <div>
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
              {error && (
                <p id="ws-error" role="alert" className="pg-field-error">
                  {error}
                </p>
              )}
            </div>
            <button type="submit" disabled={busy} className="pg-btn pg-btn--primary w-full sm:w-auto">
              <span>{busy ? "Creating..." : "Create workspace"}</span>
              {!busy && <ArrowGlyph />}
            </button>
          </form>
        </section>
      </div>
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
  const [rowNotice, setRowNotice] = useState<{
    text: string;
    ok: boolean;
    where: "members" | "invitations";
  } | null>(null);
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

  const reload = () => {
    loadMembers().catch((err) => {
      setLoadError(err instanceof Error ? err.message : "Could not load members");
      setMembers((prev) => prev ?? []);
    });
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload when the workspace changes
  useEffect(reload, [activeOrg?.organizationId]);

  if (!activeOrg) {
    return <NoWorkspace me={me} invitationId={invitationId} onInvitationDone={clearInvitationParam} />;
  }

  const copyLink = async (
    link: string,
    onCopied: () => void,
    where: "members" | "invitations" = "invitations",
  ) => {
    try {
      await navigator.clipboard.writeText(link);
      onCopied();
    } catch {
      setRowNotice({ text: `Copy failed. The invite link is ${link}`, ok: false, where });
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
      setRowNotice({ text: authErrorText(res.error, "Role update failed"), ok: false, where: "members" });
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

  const memberByUser = new Map((members ?? []).map((m) => [m.userId, m]));
  const notice = (where: "members" | "invitations") =>
    rowNotice?.where === where ? rowNotice : null;
  const membersNotice = notice("members");
  const invitationsNotice = notice("invitations");

  const membersPanel = (
    <section aria-labelledby="members-title" className="pg-panel overflow-hidden">
      <div className="pg-panel__head">
        <h2 id="members-title" className="pg-section-title flex items-baseline gap-2">
          Members
          {members && <span className="pg-count">{members.length}</span>}
        </h2>
      </div>
      {loadError && (
        <div role="alert" className="pg-panel-msg" data-tone="down">
          <span>{loadError}</span>
          <button type="button" onClick={reload} className="pg-btn pg-btn--secondary pg-btn--compact">
            Try again
          </button>
        </div>
      )}
      {membersNotice && (
        <div
          role={membersNotice.ok ? "status" : "alert"}
          className="pg-panel-msg"
          data-tone={membersNotice.ok ? "up" : "down"}
        >
          {membersNotice.text}
        </div>
      )}
      {members === null ? (
        <ul aria-busy="true" aria-label="Loading members">
          {[0, 1, 2].map((i) => (
            <li
              key={i}
              className="flex items-center gap-3 border-b px-4 py-2.5 last:border-b-0"
              style={{ borderColor: "var(--p-line)" }}
            >
              <div className="pg-skeleton h-[30px] w-[30px] rounded-full" />
              <div className="flex-1 space-y-1.5">
                <div className="pg-skeleton h-3.5 w-36" />
                <div className="pg-skeleton h-3 w-52 max-w-full" />
              </div>
              <div className="pg-skeleton hidden h-7 w-28 sm:block" />
            </li>
          ))}
        </ul>
      ) : members.length === 0 ? (
        <EmptyState icon={Users} title="No members">
          Invite a teammate to share monitors, incidents and status pages.
        </EmptyState>
      ) : (
        <table className="pg-table pg-rtable">
          <thead>
            <tr>
              <th scope="col" className="pl-4">Member</th>
              <th scope="col">Role</th>
              <th scope="col">Joined</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {members.map((m) => {
              const isSelf = m.userId === me.user.id;
              // Only owners can change or remove another owner.
              const canManageRow = canManage && !isSelf && (isOwner || m.role !== "owner");
              return (
                <tr key={m.id}>
                  <td className="pg-cell-lead pl-4">
                    <div className="pg-cell-person">
                      <span className="pg-avatar" aria-hidden="true">
                        {initialsOf(m.user.name || m.user.email)}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-baseline gap-1.5">
                          <span className="truncate font-medium">{m.user.name}</span>
                          {isSelf && <span className="pg-muted shrink-0 text-[12.5px]">(you)</span>}
                        </div>
                        <span className="pg-cell-sub">{m.user.email}</span>
                      </div>
                    </div>
                  </td>
                  <td data-label={canManageRow ? undefined : "Role"}>
                    {canManageRow ? (
                      <select
                        value={m.role}
                        aria-label={`Role for ${m.user.name}`}
                        onChange={(e) => void handleRoleChange(m.id, e.target.value as Role)}
                        className="pg-select pg-cell-select"
                      >
                        {assignableRoles.map((r) => (
                          <option key={r.value} value={r.value}>
                            {r.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      roleLabel(m.role)
                    )}
                  </td>
                  <td data-label="Joined" className="pg-muted">
                    {m.createdAt ? (
                      <span title={formatDateTime(iso(m.createdAt))}>{relativeTime(iso(m.createdAt))}</span>
                    ) : (
                      "Unknown"
                    )}
                  </td>
                  <td className="pg-cell-act">
                    {canManageRow && (
                      <button
                        type="button"
                        onClick={() => openConfirm({ kind: "remove", member: m })}
                        aria-label={`Remove ${m.user.name} from the workspace`}
                        data-tip="Remove member"
                        data-tip-side="top"
                        className="pg-icon-btn"
                      >
                        <UserMinus />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );

  const invitationsPanel = (invitations.length > 0 || canManage) && members !== null && (
    <section aria-labelledby="invites-title" className="pg-panel overflow-hidden">
      <div className="pg-panel__head">
        <h2 id="invites-title" className="pg-section-title flex items-baseline gap-2">
          Pending invitations
          <span className="pg-count">{invitations.length}</span>
        </h2>
      </div>
      {invitationsNotice && (
        <div
          role={invitationsNotice.ok ? "status" : "alert"}
          className="pg-panel-msg break-all"
          data-tone={invitationsNotice.ok ? "up" : "down"}
        >
          {invitationsNotice.text}
        </div>
      )}
      {invitations.length === 0 ? (
        <p className="pg-muted px-4 py-3 text-[13px]">
          No open invitations. New invites show here until someone accepts them.
        </p>
      ) : (
        <table className="pg-table pg-rtable">
          <thead>
            <tr>
              <th scope="col" className="pl-4">Email</th>
              <th scope="col">Role</th>
              <th scope="col">Invited by</th>
              <th scope="col">Expires</th>
              {canManage && (
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {invitations.map((inv) => {
              const inviter = inv.inviterId ? memberByUser.get(inv.inviterId) : undefined;
              return (
                <tr key={inv.id}>
                  <td className="pg-cell-lead pl-4">
                    <span className="block truncate font-medium">{inv.email}</span>
                  </td>
                  <td data-label="Role">{roleLabel(inv.role)}</td>
                  <td data-label="Invited by" className="pg-muted">
                    {inviter ? inviter.user.name || inviter.user.email : "A former member"}
                  </td>
                  <td data-label="Expires" className="pg-muted">
                    {inv.expiresAt ? (
                      <span title={formatDateTime(iso(inv.expiresAt))}>{relativeTime(iso(inv.expiresAt))}</span>
                    ) : (
                      "Never"
                    )}
                  </td>
                  {canManage && (
                    <td className="pg-cell-act">
                      <button
                        type="button"
                        onClick={() =>
                          copyLink(inviteLink(inv.id), () =>
                            setRowNotice({
                              text: `Invite link for ${inv.email} copied.`,
                              ok: true,
                              where: "invitations",
                            }),
                          )
                        }
                        aria-label={`Copy invite link for ${inv.email}`}
                        data-tip="Copy invite link"
                        data-tip-side="top"
                        className="pg-icon-btn"
                      >
                        <Link2 />
                      </button>
                      <button
                        type="button"
                        onClick={() => openConfirm({ kind: "cancel", invitation: inv })}
                        aria-label={`Cancel invitation for ${inv.email}`}
                        data-tip="Cancel invitation"
                        data-tip-side="top"
                        className="pg-icon-btn"
                      >
                        <Trash2 />
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );

  const invitePanel = canManage && (
    <section aria-labelledby="invite-title" className="pg-panel">
      <div className="pg-panel__head">
        <h2 id="invite-title" className="pg-section-title">
          Invite a teammate
        </h2>
      </div>
      <form onSubmit={handleInvite} className="pg-panel__body space-y-4">
        <div className="pg-invite-fields">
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
              aria-describedby="org-invite-hint"
              className="pg-select"
            >
              {assignableRoles.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <p id="org-invite-hint" className="pg-hint !mt-2">
          Uptime does not send invitation emails. You get a link to share.
        </p>
        <button type="submit" disabled={inviting} className="pg-btn pg-btn--primary w-full">
          <span>{inviting ? "Creating..." : "Create invite"}</span>
          {!inviting && <ArrowGlyph />}
        </button>
        {inviteMsg && (
          <div role={inviteMsg.ok ? "status" : "alert"} className="pg-notice" data-tone={inviteMsg.ok ? "up" : "down"}>
            <StatusGlyph state={inviteMsg.ok ? "up" : "down"} size={9} />
            <span>{inviteMsg.text}</span>
          </div>
        )}
        {createdLink && (
          <div className="space-y-2">
            <label htmlFor="org-invite-link" className="pg-label">
              Invite link
            </label>
            <input
              id="org-invite-link"
              type="text"
              readOnly
              value={createdLink}
              onFocus={(e) => e.currentTarget.select()}
              className="pg-input font-mono text-[12.5px]"
            />
            <button
              type="button"
              onClick={() => copyLink(createdLink, () => setLinkCopied(true), "members")}
              className="pg-btn pg-btn--secondary w-full"
            >
              <Link2 aria-hidden="true" />
              <span>{linkCopied ? "Copied" : "Copy link"}</span>
            </button>
          </div>
        )}
      </form>
    </section>
  );

  return (
    <div className="pg-enter pg-settings space-y-6">
      <PageHeader
        eyebrow={<span className="pg-muted text-[12.5px] font-medium">Workspace</span>}
        title={activeOrg.name}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            {activeOrg.slug && <span className="pg-chip">{activeOrg.slug}</span>}
            {myRole && (
              <span>
                You are {myRole === "owner" ? "an owner" : myRole === "admin" ? "an admin" : "a member"}
              </span>
            )}
            {members && members.length > 0 && (
              <span>
                <span className="pg-num" style={{ color: "var(--p-ink)" }}>
                  {members.length}
                </span>{" "}
                {members.length === 1 ? "member" : "members"}
              </span>
            )}
          </span>
        }
        actions={
          <button type="button" onClick={() => openConfirm({ kind: "leave" })} className="pg-btn pg-btn--secondary">
            <LogOut aria-hidden="true" />
            <span>Leave workspace</span>
          </button>
        }
      />

      {invitationId && <InvitationPanel invitationId={invitationId} onDone={clearInvitationParam} />}

      <div className={canManage ? "pg-split" : "space-y-4"}>
        <div className="min-w-0 space-y-4">
          {membersPanel}
          {invitationsPanel}
        </div>
        {invitePanel}
      </div>

      <Dialog
        open={pending !== null}
        onClose={() => setPending(null)}
        title={confirmCopy.title}
        description={pending ? confirmCopy.description : undefined}
      >
        {confirmError && (
          <div role="alert" className="pg-notice mb-4" data-tone="down">
            <StatusGlyph state="down" size={9} />
            <span>{confirmError}</span>
          </div>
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
