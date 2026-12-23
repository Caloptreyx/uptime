import { useEffect, useState } from "react";
import { StatusText } from "../../components/StatusBadge";
import { authClient } from "../../lib/auth-client";
import { formatDateTime } from "../../lib/format";
import { relativeTime } from "../../lib/time";
import { asRole, authErrorText, iso } from "./shared";

interface InvitationDetails {
  id: string;
  email: string;
  role: string;
  organizationName: string;
  inviterEmail: string;
  expiresAt: string | Date;
}

/** Invitation errors the signed-in user fixes by verifying their email address. */
const VERIFY_EMAIL_CODES = new Set([
  "EMAIL_VERIFICATION_REQUIRED_FOR_INVITATION",
  "EMAIL_VERIFICATION_REQUIRED_BEFORE_ACCEPTING_OR_REJECTING_INVITATION",
]);

/** Accept or decline an invitation opened from a shared link (`?invitation=<id>`). */
export function InvitationBoard({ invitationId, onDone }: { invitationId: string; onDone: () => void }) {
  const [details, setDetails] = useState<InvitationDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsVerifiedEmail, setNeedsVerifiedEmail] = useState(false);
  const [mail, setMail] = useState<"idle" | "sending" | "sent">("idle");
  const [busy, setBusy] = useState<"accept" | "decline" | null>(null);

  const fail = (err: { message?: string; code?: string }, fallback: string) => {
    setNeedsVerifiedEmail(VERIFY_EMAIL_CODES.has(err.code ?? ""));
    setError(authErrorText(err, fallback));
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: loads once per invitation
  useEffect(() => {
    let cancelled = false;
    authClient.organization
      .getInvitation({ query: { id: invitationId } })
      .then((res) => {
        if (cancelled) return;
        if (res.error) fail(res.error, "Could not load this invitation.");
        else setDetails(res.data as unknown as InvitationDetails);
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
      fail(res.error, "Could not update this invitation.");
      return;
    }
    if (accept) {
      // Accepting makes the organization active in the session; reload so every view uses it.
      window.location.assign("/");
      return;
    }
    setBusy(null);
    onDone();
  };

  // The link signs the user in again and brings them back to this invitation.
  const sendVerificationLink = async () => {
    setMail("sending");
    const session = await authClient.getSession();
    const email = session.data?.user.email;
    const res = email
      ? await authClient.sendVerificationEmail({
          email,
          callbackURL: `/organization?invitation=${encodeURIComponent(invitationId)}`,
        })
      : null;
    if (!res || res.error) {
      setMail("idle");
      setError(res?.error?.message || "Could not send a verification link.");
      return;
    }
    setMail("sent");
  };

  return (
    <section aria-labelledby="invitation-title" className="pg-board">
      <div className="space-y-5 px-[var(--board-x)] py-7">
        <div>
          <h2 id="invitation-title" className="pg-board__title">
            {details ? `Join ${details.organizationName}` : "Invitation"}
          </h2>
          {details ? (
            <p className="mt-3 max-w-[70ch] text-[17px]">
              {details.inviterEmail} invited {details.email} as {asRole(details.role)}. The invitation
              ends{" "}
              <time dateTime={iso(details.expiresAt)} title={formatDateTime(iso(details.expiresAt))}>
                {relativeTime(iso(details.expiresAt))}
              </time>
              .
            </p>
          ) : (
            error === null && <div className="pg-skeleton mt-4 h-5 w-80 max-w-full" role="status" aria-label="Loading invitation" />
          )}
        </div>

        {error && (
          <p role="alert">
            <StatusText state="down" label={error} className="!whitespace-normal" />
          </p>
        )}

        {(details || error) && (
          <div className="flex flex-wrap gap-2">
            {needsVerifiedEmail && (
              <button
                type="button"
                disabled={mail !== "idle"}
                onClick={sendVerificationLink}
                className="pg-btn pg-btn--primary"
              >
                {mail === "sending" ? "Sending" : mail === "sent" ? "Link sent, check your email" : "Send verification link"}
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
                  {busy === "accept" ? "Joining" : "Accept invitation"}
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => respond(false)}
                  className="pg-btn pg-btn--secondary"
                >
                  {busy === "decline" ? "Declining" : "Decline"}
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
