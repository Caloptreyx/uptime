import { type FormEvent, useEffect, useState } from "react";
import { Dialog } from "../../components/Dialog";
import { type IncidentItem, api } from "../../lib/api";
import { capitalize } from "../../lib/format";

const STATUSES: Array<[string, string]> = [
  ["investigating", "Something is wrong and you are looking into it."],
  ["acknowledged", "Someone is on it."],
  ["identified", "The cause is known and a fix is on its way."],
  ["monitoring", "A fix is live and you are watching the results."],
  ["resolved", "It is over. This closes the incident on every status page."],
];

const PRESET: Record<string, string> = {
  acknowledged: "We are aware of the problem and are looking into it.",
  resolved: "This incident has been resolved.",
};

/** Post an update: how far the incident has come, and a message for subscribers. */
export function UpdateDialog({
  incident,
  status: initial,
  onClose,
  onPosted,
}: {
  /** Null while closed. */
  incident: IncidentItem | null;
  status: string;
  onClose: () => void;
  onPosted: () => void;
}) {
  const [status, setStatus] = useState(initial);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const id = incident?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new incident or status starts over
  useEffect(() => {
    setStatus(initial);
    setMessage(PRESET[initial] ?? "");
    setError(null);
  }, [id, initial]);

  const pick = (next: string) => {
    // Replace a suggested message, never one the person typed.
    if (!message || message === PRESET[status]) setMessage(PRESET[next] ?? "");
    setStatus(next);
  };

  const post = async (e: FormEvent) => {
    e.preventDefault();
    if (!id) return;
    setError(null);
    setBusy(true);
    try {
      await api(`/api/v1/incidents/${id}/updates`, { method: "POST", body: JSON.stringify({ status, message }) });
      setMessage("");
      onPosted();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not post the update");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={incident !== null}
      onClose={onClose}
      title={incident?.title ?? ""}
      description="Subscribers of the status pages that show it get this update."
      width={600}
    >
      <form onSubmit={post} className="space-y-5">
        <fieldset>
          <legend className="pg-label">Where it stands</legend>
          <div className="space-y-1.5">
            {STATUSES.map(([value, meaning]) => (
              <label key={value} className="pg-choice">
                <input
                  type="radio"
                  name="upd-status"
                  value={value}
                  checked={status === value}
                  onChange={() => pick(value)}
                  className="pg-check"
                />
                <span className="sm:flex sm:flex-1 sm:gap-3">
                  <span className="block w-[120px] shrink-0 font-semibold">{capitalize(value)}</span>
                  <span className="pg-muted block">{meaning}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <div>
          <label htmlFor="upd-msg" className="pg-label">
            Message
          </label>
          <textarea
            id="upd-msg"
            required
            rows={3}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="What changed, and what happens next."
            className="pg-textarea"
          />
          {error && (
            <p role="alert" className="pg-field-error">
              {error}
            </p>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className="pg-btn pg-btn--secondary">
            Cancel
          </button>
          <button type="submit" disabled={busy} className="pg-btn pg-btn--primary">
            {busy ? "Posting" : status === "resolved" ? "Resolve incident" : "Post update"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
