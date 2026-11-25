import { Building2, Trash2, UserPlus } from "lucide-react";
import { useEffect, useState } from "react";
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
  const [inviteRole, setInviteRole] = useState<"member" | "admin" | "owner">("member");
  const [message, setMessage] = useState<string | null>(null);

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
      setMessage(res.error.message || "Failed to send invitation");
    } else {
      setMessage(`Invitation created for ${inviteEmail} (${inviteRole}).`);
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
      setMessage(res.error.message || "Role update failed");
    } else {
      await loadMembers();
    }
  };

  const handleRemove = async (memberId: string) => {
    if (!activeOrg || !confirm("Remove this member from the organization?")) return;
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
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400">
          <Building2 className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-2xl font-bold text-white">
            {activeOrg?.name ?? "Organization"}
          </h1>
          <p className="text-sm text-slate-400">
            Manage organization Owners, Admins, and Members via Better Auth.
          </p>
        </div>
      </div>

      {canManage && (
        <form
          onSubmit={handleInvite}
          className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/50 p-5"
        >
          <div className="text-sm font-semibold text-white">Invite Member</div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
            <input
              type="email"
              required
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="teammate@example.com"
              className="md:col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
            <select
              value={inviteRole}
              onChange={(e) =>
                setInviteRole(e.target.value as "member" | "admin" | "owner")
              }
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            >
              <option value="member">Member</option>
              <option value="admin">Admin</option>
              <option value="owner">Owner</option>
            </select>
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
            >
              <UserPlus className="h-4 w-4" /> Invite
            </button>
          </div>
          {message && <p className="text-xs text-emerald-300">{message}</p>}
        </form>
      )}

      <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/40 divide-y divide-slate-800/80">
        {members.map((m) => (
          <div
            key={m.id}
            className="flex flex-wrap items-center justify-between gap-4 px-5 py-4"
          >
            <div>
              <div className="font-semibold text-white">{m.user.name}</div>
              <div className="text-xs text-slate-400">{m.user.email}</div>
            </div>

            <div className="flex items-center gap-3">
              {canManage && m.userId !== me.user.id ? (
                <>
                  <select
                    value={m.role}
                    onChange={(e) =>
                      handleRoleChange(
                        m.id,
                        e.target.value as "owner" | "admin" | "member",
                      )
                    }
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-white"
                  >
                    <option value="member">Member</option>
                    <option value="admin">Admin</option>
                    <option value="owner">Owner</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => handleRemove(m.id)}
                    className="rounded-lg p-1.5 text-slate-500 hover:text-rose-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </>
              ) : (
                <span className="rounded-full border border-slate-700 bg-slate-800 px-2.5 py-0.5 text-xs uppercase text-slate-200">
                  {m.role}
                </span>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
