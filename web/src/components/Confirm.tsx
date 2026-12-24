import { type ReactNode, useCallback, useState } from "react";
import { Dialog } from "./Dialog";

interface ConfirmRequest {
  title: string;
  body: ReactNode;
  /** The verb on the button: "Delete monitor". */
  action: string;
  /** Not destructive: a plain primary button. */
  safe?: boolean;
  /** Runs on confirm; a thrown error shows in the dialog, which stays open. */
  run: () => Promise<unknown>;
}

/** Ask before something with consequences: `const [ask, confirmDialog] = useConfirm()`. */
export function useConfirm(): [(req: ConfirmRequest) => void, ReactNode] {
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ask = useCallback((req: ConfirmRequest) => {
    setError(null);
    setRequest(req);
  }, []);

  const confirm = async () => {
    if (!request) return;
    setBusy(true);
    setError(null);
    try {
      await request.run();
      setRequest(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not work. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const dialog = (
    <Dialog
      open={request !== null}
      onClose={() => {
        if (!busy) setRequest(null);
      }}
      title={request?.title ?? ""}
      description={request?.body}
    >
      {error && (
        <p role="alert" className="pg-field-error mb-4">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={() => setRequest(null)} disabled={busy} className="pg-btn pg-btn--secondary">
          Cancel
        </button>
        <button
          type="button"
          onClick={confirm}
          disabled={busy}
          className={`pg-btn ${request?.safe ? "pg-btn--primary" : "pg-btn--danger"}`}
        >
          {busy ? "One moment" : request?.action}
        </button>
      </div>
    </Dialog>
  );
  return [ask, dialog];
}
