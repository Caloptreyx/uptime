import { Link2, Trash2, UserMinus } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useConfirm } from "../components/Confirm";
import { Notice } from "../components/Notice";
import { PageHeader, Section } from "../components/PageHeader";
import { Person } from "../components/Person";
import type { AuthMeResponse } from "../lib/api";
import { authClient } from "../lib/auth-client";
import { formatDateTime } from "../lib/format";
import { relativeTime } from "../lib/time";
import { InvitationBoard } from "./organization/InvitationBoard";
import { InviteDialog } from "./organization/InviteDialog";
import {
  type OrgInvitation,
  type OrgMember,
  ROLES,
  type Role,
  asRole,
  authErrorText,
  inviteLink,
  iso,
  roleLabel,
} from "./organization/shared";

/** Members and invitations of the active organization, or how to get into one. */
export function OrganizationPage({ me }: { me: AuthMeResponse }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const invitationId = searchParams.get("invitation");
  const activeOrg = me.memberships.find((m) => m.organizationId === me.active_organization_id);

  const invitation = invitationId && (
    <InvitationBoard
      key={invitationId}
      invitationId={invitationId}
      onDone={() => {
        const next = new URLSearchParams(searchParams);
        next.delete("invitation");
        setSearchParams(next, { replace: true });
      }}
    />
  );

  if (!activeOrg) return <NoOrganization me={me}>{invitation}</NoOrganization>;
  return (
    <Members key={activeOrg.organizationId} me={me} organizationId={activeOrg.organizationId} name={activeOrg.name}>
      {invitation}
    </Members>
  );
}

function Members({
  me,
  organizationId,
  name,
  children,
}: {
  me: AuthMeResponse;
  organizationId: string;
  name: string;
  children: React.ReactNode;
}) {
  const [members, setMembers] = useState<OrgMember[] | null>(null);
  const [invitations, setInvitations] = useState<OrgInvitation[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; failed?: boolean } | null>(null);
  const [inviting, setInviting] = useState(false);
  const [ask, confirmDialog] = useConfirm();

  // Organization permissions come from the membership role; Better Auth does not extend them to
  // server admins, so controls follow the role alone.
  const myRole = me.active_organization_role;
  const isOwner = myRole === "owner";
  const canManage = isOwner || myRole === "admin";
  const assignable = isOwner ? ROLES : ROLES.filter((r) => r.value !== "owner");

  const load = async () => {
    try {
      const res = await authClient.organization.getFullOrganization({ query: { organizationId } });
      if (res.error) throw new Error(res.error.message || "Could not load the members");
      setLoadError(null);
      setMembers((res.data?.members ?? []) as unknown as OrgMember[]);
      setInvitations(
        ((res.data?.invitations ?? []) as unknown as OrgInvitation[]).filter((i) => i.status === "pending"),
      );
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load the members");
      setMembers((prev) => prev ?? []);
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: loads once; the view is keyed by organization
  useEffect(() => {
    void load();
  }, []);

  const setRole = async (m: OrgMember, role: Role) => {
    setMessage(null);
    const res = await authClient.organization.updateMemberRole({ memberId: m.id, role, organizationId });
    if (res.error) {
      setMessage({ text: authErrorText(res.error, "Could not change the role"), failed: true });
      return;
    }
    setMessage({ text: `${m.user.name} is now ${asRole(role)}.` });
    await load();
  };

  const copyLink = async (inv: OrgInvitation) => {
    const link = inviteLink(inv.id);
    try {
      await navigator.clipboard.writeText(link);
      setMessage({ text: `Copied the invitation link for ${inv.email}.` });
    } catch {
      setMessage({ text: `Could not copy. The link is ${link}`, failed: true });
    }
  };

  const leave = () =>
    ask({
      title: `Leave ${name}?`,
      body: "You lose access to its monitors right away. An admin has to invite you again to come back.",
      action: "Leave organization",
      run: async () => {
        const res = await authClient.organization.leave({ organizationId });
        if (res.error) throw new Error(authErrorText(res.error, "Could not leave the organization"));
        // The session switches to another organization (or none); reload so every view follows.
        window.location.assign("/");
      },
    });

  const byUser = new Map((members ?? []).map((m) => [m.userId, m.user]));

  return (
    <div className="space-y-9">
      <PageHeader
        title={name}
        description={`You are ${asRole(myRole ?? "member")} of this organization.`}
        actions={
          <>
            <button type="button" onClick={leave} className="pg-btn pg-btn--secondary">
              Leave organization
            </button>
            {canManage && (
              <button type="button" onClick={() => setInviting(true)} className="pg-btn pg-btn--primary">
                Invite teammate
              </button>
            )}
          </>
        }
      />

      {children}

      {message && (
        <Notice tone={message.failed ? "down" : undefined} onDismiss={() => setMessage(null)}>
          {message.text}
        </Notice>
      )}
      {loadError && (
        <Notice
          tone="down"
          action={
            <button type="button" onClick={load} className="pg-btn pg-btn--secondary pg-btn--compact">
              Try again
            </button>
          }
        >
          {loadError}
        </Notice>
      )}

      <Section id="members-title" title="Members" aside={members && <span className="pg-num">{members.length}</span>}>
        {members === null ? (
          <div className="pg-skeleton h-48" role="status" aria-label="Loading members" />
        ) : (
          members.length > 0 && (
            <div className="pg-panel overflow-hidden">
              <table className="pg-table pg-table--stack">
                <thead>
                  <tr>
                    <th scope="col">Member</th>
                    <th scope="col">Role</th>
                    <th scope="col">Joined</th>
                    <th scope="col">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {members.map((m) => {
                    const self = m.userId === me.user.id;
                    // Only owners can change or remove another owner.
                    const editable = canManage && !self && (isOwner || m.role !== "owner");
                    return (
                      <tr key={m.id}>
                        <td>
                          <Person name={m.user.name} email={m.user.email} self={self} />
                        </td>
                        <td data-label="Role">
                          {editable ? (
                            <select
                              value={m.role}
                              aria-label={`Role of ${m.user.name}`}
                              onChange={(e) => void setRole(m, e.target.value as Role)}
                              className="pg-select !w-36"
                            >
                              {assignable.map((r) => (
                                <option key={r.value} value={r.value}>
                                  {r.label}
                                </option>
                              ))}
                            </select>
                          ) : (
                            roleLabel(m.role)
                          )}
                        </td>
                        <td data-label="Joined">
                          {m.createdAt ? (
                            <time dateTime={iso(m.createdAt)} title={formatDateTime(iso(m.createdAt))}>
                              {relativeTime(iso(m.createdAt))}
                            </time>
                          ) : (
                            "Unknown"
                          )}
                        </td>
                        <td className="pg-right">
                          {editable && (
                            <button
                              type="button"
                              onClick={() =>
                                ask({
                                  title: `Remove ${m.user.name}?`,
                                  body: `They lose access to ${name} right away. You can invite them again later.`,
                                  action: "Remove member",
                                  run: async () => {
                                    const res = await authClient.organization.removeMember({
                                      memberIdOrEmail: m.id,
                                      organizationId,
                                    });
                                    if (res.error) {
                                      throw new Error(authErrorText(res.error, "Could not remove the member"));
                                    }
                                    await load();
                                  },
                                })
                              }
                              aria-label={`Remove ${m.user.name}`}
                              title="Remove member"
                              className="pg-icon-btn"
                            >
                              <UserMinus aria-hidden="true" />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        )}
      </Section>

      {members !== null && (invitations.length > 0 || canManage) && (
        <Section
          id="invitations-title"
          title="Open invitations"
          aside={invitations.length > 0 && <span className="pg-num">{invitations.length}</span>}
        >
          {invitations.length === 0 ? (
            <p className="pg-panel px-5 py-4">Nobody is invited right now.</p>
          ) : (
            <div className="pg-panel overflow-hidden">
              <table className="pg-table pg-table--stack">
                <thead>
                  <tr>
                    <th scope="col">Email</th>
                    <th scope="col">Role</th>
                    <th scope="col">Invited by</th>
                    <th scope="col">Ends</th>
                    <th scope="col">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {invitations.map((inv) => {
                    const inviter = inv.inviterId ? byUser.get(inv.inviterId) : undefined;
                    return (
                      <tr key={inv.id}>
                        <td className="font-semibold [overflow-wrap:anywhere]">{inv.email}</td>
                        <td data-label="Role">{roleLabel(inv.role)}</td>
                        <td data-label="Invited by">{inviter ? inviter.name || inviter.email : "A former member"}</td>
                        <td data-label="Ends">
                          {inv.expiresAt ? (
                            <time dateTime={iso(inv.expiresAt)} title={formatDateTime(iso(inv.expiresAt))}>
                              {relativeTime(iso(inv.expiresAt))}
                            </time>
                          ) : (
                            "Never"
                          )}
                        </td>
                        <td className="pg-right">
                          {canManage && (
                            <span className="inline-flex">
                              <button
                                type="button"
                                onClick={() => copyLink(inv)}
                                aria-label={`Copy the invitation link for ${inv.email}`}
                                title="Copy link"
                                className="pg-icon-btn"
                              >
                                <Link2 aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  ask({
                                    title: `Cancel the invitation for ${inv.email}?`,
                                    body: "Its link stops working.",
                                    action: "Cancel invitation",
                                    run: async () => {
                                      const res = await authClient.organization.cancelInvitation({
                                        invitationId: inv.id,
                                      });
                                      if (res.error) {
                                        throw new Error(authErrorText(res.error, "Could not cancel the invitation"));
                                      }
                                      await load();
                                    },
                                  })
                                }
                                aria-label={`Cancel the invitation for ${inv.email}`}
                                title="Cancel invitation"
                                className="pg-icon-btn"
                              >
                                <Trash2 aria-hidden="true" />
                              </button>
                            </span>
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
      )}

      <InviteDialog
        open={inviting}
        onClose={() => setInviting(false)}
        onInvited={load}
        organizationId={organizationId}
        roles={assignable}
      />
      {confirmDialog}
    </div>
  );
}

/** First run for accounts that belong to no organization yet: open an invitation or start one. */
function NoOrganization({ me, children }: { me: AuthMeResponse; children: React.ReactNode }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Write a name for the organization.");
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
      setError(res.error?.message || "Could not create the organization. Try again.");
      return;
    }
    await authClient.organization.setActive({ organizationId: res.data.id });
    window.location.assign("/");
  };

  const firstName = me.user.name?.split(/\s+/)[0];

  return (
    <div className="space-y-9">
      <PageHeader
        title={firstName ? `Welcome, ${firstName}` : "Welcome"}
        description="Monitors, incidents and status pages belong to an organization, and you are not in one yet."
      />
      {children}
      <div className="grid gap-9 lg:grid-cols-2 lg:gap-4">
        <Section id="create-org-title" title="Start your own">
          <form onSubmit={create} className="pg-panel space-y-4 p-5" noValidate>
            <div>
              <label htmlFor="org-name" className="pg-label">
                Organization name
              </label>
              <input
                id="org-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Platform team"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "org-name-error" : "org-name-hint"}
                className="pg-input"
              />
              {error ? (
                <p id="org-name-error" role="alert" className="pg-field-error">
                  {error}
                </p>
              ) : (
                <p id="org-name-hint" className="pg-hint">
                  You become its owner and can invite teammates later.
                </p>
              )}
            </div>
            <button type="submit" disabled={busy} className="pg-btn pg-btn--primary">
              {busy ? "Creating" : "Create organization"}
            </button>
          </form>
        </Section>
        <Section id="join-org-title" title="Join your team">
          <ol className="pg-panel pg-log !p-5">
            <li>
              Ask an owner or admin to invite <b className="font-semibold">{me.user.email}</b>.
            </li>
            <li>They send you a link. Uptime does not email it, so it comes from your teammate.</li>
            <li>Open the link while you are signed in with this account.</li>
          </ol>
        </Section>
      </div>
    </div>
  );
}
