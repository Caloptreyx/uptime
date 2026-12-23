import { type FormEvent, useEffect, useState } from "react";
import { useConfirm } from "../../components/Confirm";
import { CopyField } from "../../components/CopyField";
import { Dialog } from "../../components/Dialog";
import { EmptyState } from "../../components/EmptyState";
import { Notice } from "../../components/Notice";
import { Section } from "../../components/PageHeader";
import { StatusText } from "../../components/StatusBadge";
import { type ApiTokenItem, type CreateApiTokenResponse, api } from "../../lib/api";
import { capitalize, formatDateTime } from "../../lib/format";
import { relativeTime } from "../../lib/time";

/** API tokens of the active organization; for its admins. */
export function Tokens({ onCreated }: { onCreated: (raw: string) => void }) {
  const [tokens, setTokens] = useState<ApiTokenItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [ask, confirmDialog] = useConfirm();

  const load = () => {
    api<ApiTokenItem[]>("/api/v1/tokens")
      .then((rows) => {
        setTokens(rows);
        setError(null);
      })
      .catch((err: unknown) => {
        setTokens((prev) => prev ?? []);
        setError(err instanceof Error ? err.message : "Could not load the tokens");
      });
  };
  useEffect(load, []);

  const create = (
    <button type="button" onClick={() => setCreating(true)} className="pg-btn pg-btn--secondary">
      Create token
    </button>
  );

  return (
    <Section id="tokens-title" title="API tokens" aside={tokens && tokens.length > 0 && create}>
      {error && (
        <div className="mb-3">
          <Notice
            tone="down"
            action={
              <button type="button" onClick={load} className="pg-btn pg-btn--secondary pg-btn--compact">
                Try again
              </button>
            }
          >
            {error}
          </Notice>
        </div>
      )}
      {tokens === null ? (
        <div className="pg-skeleton h-36" role="status" aria-label="Loading tokens" />
      ) : tokens.length === 0 ? (
        !error && (
          <div className="pg-panel">
            <EmptyState title="No API token yet" action={create}>
              The uptime CLI, CI jobs and your own scripts sign in with a token.
            </EmptyState>
          </div>
        )
      ) : (
        <div className="pg-panel overflow-hidden">
          <table className="pg-table pg-table--stack">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Role</th>
                <th scope="col">Starts with</th>
                <th scope="col">Created</th>
                <th scope="col">Expires</th>
                <th scope="col">Last used</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {tokens.map((t) => {
                const expired = t.expires_at !== null && new Date(t.expires_at).getTime() < Date.now();
                return (
                  <tr key={t.id}>
                    <td className="font-semibold [overflow-wrap:anywhere]">{t.name}</td>
                    <td data-label="Role">{capitalize(t.role)}</td>
                    <td data-label="Starts with" className="font-mono text-[14px]">
                      {t.token_prefix}...
                    </td>
                    <td data-label="Created" title={formatDateTime(t.created_at)}>
                      {relativeTime(t.created_at)}
                    </td>
                    <td data-label="Expires" title={t.expires_at ? formatDateTime(t.expires_at) : undefined}>
                      {expired ? (
                        <StatusText state="down" label="Expired" />
                      ) : t.expires_at ? (
                        new Date(t.expires_at).toLocaleDateString(undefined, { dateStyle: "medium" })
                      ) : (
                        "Never"
                      )}
                    </td>
                    <td data-label="Last used" title={t.last_used_at ? formatDateTime(t.last_used_at) : undefined}>
                      {t.last_used_at ? relativeTime(t.last_used_at) : "Never"}
                    </td>
                    <td className="pg-right">
                      <button
                        type="button"
                        onClick={() =>
                          ask({
                            title: `Revoke ${t.name}?`,
                            body: "Everything that signs in with it starts failing right away.",
                            action: "Revoke token",
                            run: async () => {
                              await api(`/api/v1/tokens/${t.id}`, { method: "DELETE" });
                              load();
                            },
                          })
                        }
                        aria-label={`Revoke ${t.name}`}
                        className="pg-btn pg-btn--compact"
                      >
                        Revoke
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <CreateTokenDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(raw) => {
          onCreated(raw);
          load();
        }}
      />
      {confirmDialog}
    </Section>
  );
}

function CreateTokenDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (raw: string) => void;
}) {
  const [name, setName] = useState("");
  const [role, setRole] = useState("admin");
  const [days, setDays] = useState("90");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [raw, setRaw] = useState<string | null>(null);

  const close = () => {
    setRaw(null);
    setError(null);
    onClose();
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api<CreateApiTokenResponse>("/api/v1/tokens", {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), role, expires_in_days: days ? Number(days) : null }),
      });
      setRaw(res.raw_token);
      setName("");
      onCreated(res.raw_token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the token");
    } finally {
      setBusy(false);
    }
  };

  if (raw) {
    return (
      <Dialog
        open={open}
        onClose={close}
        sticky
        title="Copy the token now"
        description="Uptime shows it this once. Keep it where your other secrets are."
        width={620}
      >
        <div className="space-y-4">
          <CopyField label="API token" value={raw} />
          <div className="flex justify-end">
            <button type="button" onClick={close} className="pg-btn pg-btn--primary">
              I saved the token
            </button>
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Create API token"
      description="It acts on this organization with the role you pick, never above your own."
    >
      <form onSubmit={save} className="space-y-4">
        <div>
          <label htmlFor="tok-name" className="pg-label">
            Name
          </label>
          <input
            id="tok-name"
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="GitHub Actions config sync"
            className="pg-input"
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="tok-role" className="pg-label">
              Role
            </label>
            <select id="tok-role" value={role} onChange={(e) => setRole(e.target.value)} className="pg-select">
              <option value="admin">Admin, reads and writes all</option>
              <option value="member">Member, edits monitors only</option>
            </select>
          </div>
          <div>
            <label htmlFor="tok-days" className="pg-label">
              Expires after, days
            </label>
            <input
              id="tok-days"
              type="number"
              min={1}
              max={3650}
              inputMode="numeric"
              value={days}
              onChange={(e) => setDays(e.target.value)}
              aria-describedby="tok-days-hint"
              className="pg-input pg-num"
            />
            <p id="tok-days-hint" className="pg-hint">
              Leave empty to never expire.
            </p>
          </div>
        </div>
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
            {busy ? "Creating" : "Create token"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
