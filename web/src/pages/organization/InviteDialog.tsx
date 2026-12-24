import { type FormEvent, useState } from "react";
import { CopyField } from "../../components/CopyField";
import { Dialog } from "../../components/Dialog";
import { authClient } from "../../lib/auth-client";
import { type ROLES, type Role, asRole, inviteLink } from "./shared";

const ROLE_HELP: Record<Role, string> = {
  member: "Runs monitors and incidents.",
  admin: "Also manages maintenance, status pages, channels, probes, tokens and members.",
  owner: "Also manages other owners.",
};

/** Invite a teammate; the same dialog then shows the link to hand over. */
export function InviteDialog({
  open,
  onClose,
  onInvited,
  organizationId,
  roles,
}: {
  open: boolean;
  onClose: () => void;
  onInvited: () => void;
  organizationId: string;
  /** The roles this user may give. */
  roles: typeof ROLES;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invited, setInvited] = useState<{ email: string; role: Role; link: string } | null>(null);

  const close = () => {
    setInvited(null);
    setError(null);
    onClose();
  };

  const invite = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const address = email.trim();
    const res = await authClient.organization.inviteMember({ email: address, role, organizationId });
    setBusy(false);
    if (res.error || !res.data) {
      setError(res.error?.message || "Could not create the invitation");
      return;
    }
    setInvited({ email: address, role, link: inviteLink(res.data.id) });
    setEmail("");
    onInvited();
  };

  if (invited) {
    return (
      <Dialog
        open={open}
        onClose={close}
        title="Send them this link"
        description={`Uptime does not email invitations. The link makes ${invited.email} ${asRole(invited.role)} once they sign in or register with that address.`}
        width={640}
      >
        <div className="space-y-4">
          <CopyField label="Invitation link" value={invited.link} />
          <div className="flex justify-end">
            <button type="button" onClick={close} className="pg-btn pg-btn--primary">
              Done
            </button>
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onClose={close} title="Invite a teammate" description="You get a link to send them yourself.">
      <form onSubmit={invite} className="space-y-4">
        <div>
          <label htmlFor="invite-email" className="pg-label">
            Email address
          </label>
          <input
            id="invite-email"
            type="email"
            required
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="teammate@company.example"
            className="pg-input"
          />
        </div>
        <fieldset>
          <legend className="pg-label">Role</legend>
          <div className="space-y-1.5">
            {roles.map((r) => (
              <label key={r.value} className="pg-choice">
                <input
                  type="radio"
                  name="invite-role"
                  value={r.value}
                  checked={role === r.value}
                  onChange={() => setRole(r.value)}
                  className="pg-check"
                />
                <span>
                  <b className="font-semibold">{r.label}</b>
                  <span className="pg-muted block">{ROLE_HELP[r.value]}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {error && (
          <p role="alert" className="pg-field-error">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={close} className="pg-btn pg-btn--secondary">
            Cancel
          </button>
          <button type="submit" disabled={busy} className="pg-btn pg-btn--primary">
            {busy ? "Creating" : "Create invitation"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
