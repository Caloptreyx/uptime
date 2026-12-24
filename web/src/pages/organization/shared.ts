export type Role = "owner" | "admin" | "member";

export interface OrgMember {
  id: string;
  userId: string;
  role: string;
  createdAt?: string | Date;
  user: { name: string; email: string };
}

export interface OrgInvitation {
  id: string;
  email: string;
  role: string;
  status: string;
  expiresAt?: string | Date;
  inviterId?: string;
}

export const ROLES: Array<{ value: Role; label: string }> = [
  { value: "member", label: "Member" },
  { value: "admin", label: "Admin" },
  { value: "owner", label: "Owner" },
];

export const roleLabel = (r: string) => ROLES.find((x) => x.value === r)?.label ?? r;

/** "a member", "an admin": the role in a sentence. */
export const asRole = (r: string) => `${r === "member" ? "a" : "an"} ${roleLabel(r).toLowerCase()}`;

/** Better Auth error codes whose stock message is unclear in this UI. */
const ERROR_COPY: Record<string, string> = {
  YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION:
    "This invitation was sent to a different email address. Sign in with the invited address to accept it.",
  INVITATION_NOT_FOUND: "This invitation is no longer valid. It may have expired, been cancelled or already been used.",
  YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER:
    "You are the only owner. Make another member an owner before you leave.",
  YOU_CANNOT_LEAVE_THE_ORGANIZATION_WITHOUT_AN_OWNER:
    "An organization needs at least one owner. Make another member an owner first.",
  EMAIL_VERIFICATION_REQUIRED_FOR_INVITATION:
    "Verify your email address to open this invitation. Use the link we emailed you, or send a new one.",
  EMAIL_VERIFICATION_REQUIRED_BEFORE_ACCEPTING_OR_REJECTING_INVITATION:
    "Verify your email address before you accept or decline this invitation. Use the link we emailed you, or send a new one.",
};

export function authErrorText(
  err: { message?: string; code?: string } | null | undefined,
  fallback: string,
): string {
  return (err?.code && ERROR_COPY[err.code]) || err?.message || fallback;
}

/** Uptime sends no invitation emails, so admins share this link; it opens the organization page. */
export const inviteLink = (id: string) =>
  `${window.location.origin}/organization?invitation=${encodeURIComponent(id)}`;

/** ISO text for a Better Auth date that may arrive as a string or a Date. */
export const iso = (d: string | Date) => new Date(d).toISOString();
