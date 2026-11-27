import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { ArrowGlyph } from "../components/BrandMark";
import type { AuthMeResponse } from "../lib/api";
import { authClient } from "../lib/auth-client";

interface OrgMember {
  id: string;
  userId: string;
  role: string;
  user: {
    name: string;
    email: string;
  };
}

export function OrganizationPage({ me }: { me: AuthMeResponse }) {
  const [members, setMembers] = useState<OrgMember[]>([]);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"member" | "admin" | "owner">(
    "member",
  );
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(
    null,
  );

  const activeOrg = me.memberships.find(
    (m) => m.organizationId === me.active_organization_id,
  );

  const loadMembers = async () => {
    if (!activeOrg) return;
    const res = await authClient.organization.getFullOrganization({
      query: { organizationId: activeOrg.organizationId },
    });
    if (res.data?.members) {
      setMembers(res.data.members as unknown as OrgMember[]);
    }
  };

  useEffect(() => {
    loadMembers().catch(() => {});
  }, [activeOrg?.organizationId]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg) return;
    setMessage(null);
    const res = await authClient.organization.inviteMember({
      email: inviteEmail.trim(),
      role: inviteRole,
      organizationId: activeOrg.organizationId,
    });
    if (res.error) {
      setMessage({
        text: res.error.message || "Failed to send invitation",
        ok: false,
      });
    } else {
      setMessage({
        text: `Invitation created for ${inviteEmail} (${inviteRole}).`,
        ok: true,
      });
      setInviteEmail("");
    }
  };

  const handleRoleChange = async (
    memberId: string,
    role: "owner" | "admin" | "member",
  ) => {
    if (!activeOrg) return;
    setMessage(null);
    const res = await authClient.organization.updateMemberRole({
      memberId,
      role,
      organizationId: activeOrg.organizationId,
    });
    if (res.error) {
      setMessage({
        text: res.error.message || "Role update failed",
        ok: false,
      });
    } else {
      await loadMembers();
    }
  };

  const handleRemove = async (memberId: string) => {
    if (!activeOrg || !confirm("Remove this member from the organization?"))
      return;
    await authClient.organization.removeMember({
      memberIdOrEmail: memberId,
      organizationId: activeOrg.organizationId,
    });
    await loadMembers();
  };

  const canManage =
    me.is_server_admin ||
    me.active_organization_role === "owner" ||
    me.active_organization_role === "admin";

  return (
    <div className="pg-enter space-y-6">
      <div>
        <h1 className="text-[28px] leading-[1.1] sm:text-[34px]">
          {activeOrg?.name ?? "Organization"}
        </h1>
        <p
          className="mt-1.5 text-[15px]"
          style={{ color: "var(--p-muted)" }}
        >
          Manage workspace owners, admins, and members with role-based access
          control.
        </p>
      </div>

      {canManage && (
        <form onSubmit={handleInvite} className="pg-panel space-y-4 p-6">
          <h2 className="text-[17px] font-medium">Invite member</h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-4 md:items-end">
            <div className="md:col-span-2">
              <label htmlFor="org-invite-email" className="pg-label">
                Email address
              </label>
              <input
                id="org-invite-email"
                type="email"
                required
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
                onChange={(e) =>
                  setInviteRole(e.target.value as "member" | "admin" | "owner")
                }
                className="pg-select"
              >
                <option value="member">Member</option>
                <option value="admin">Admin</option>
                <option value="owner">Owner</option>
              </select>
            </div>
            <button type="submit" className="pg-btn pg-btn--primary w-full">
              <span>Send invite</span>
              <ArrowGlyph />
            </button>
          </div>
          {message && (
            <p
              role="status"
              className="text-[14px]"
              style={{
                color: message.ok ? "var(--st-up)" : "var(--st-down)",
              }}
            >
              {message.text}
            </p>
          )}
        </form>
      )}

      <section
        aria-label="Organization members"
        className="pg-panel divide-y overflow-hidden"
        style={{ borderColor: "var(--p-line)" }}
      >
        {members.map((m) => (
          <div
            key={m.id}
            className="flex flex-wrap items-center justify-between gap-4 px-5 py-4"
            style={{ borderColor: "var(--p-line)" }}
          >
            <div>
              <div className="text-[15px] font-medium">{m.user.name}</div>
              <div
                className="mt-0.5 text-[13px]"
                style={{ color: "var(--p-muted)" }}
              >
                {m.user.email}
              </div>
            </div>

            <div className="flex items-center gap-3">
              {canManage && m.userId !== me.user.id ? (
                <>
                  <label htmlFor={`role-${m.id}`} className="sr-only">
                    Role for {m.user.name}
                  </label>
                  <select
                    id={`role-${m.id}`}
                    value={m.role}
                    onChange={(e) =>
                      handleRoleChange(
                        m.id,
                        e.target.value as "owner" | "admin" | "member",
                      )
                    }
                    className="pg-select min-h-[38px] w-auto text-[13px]"
                  >
                    <option value="member">Member</option>
                    <option value="admin">Admin</option>
                    <option value="owner">Owner</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => handleRemove(m.id)}
                    aria-label={`Remove ${m.user.name}`}
                    className="pg-icon-btn"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </>
              ) : (
                <span className="pg-chip capitalize">{m.role}</span>
              )}
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}
