import { useState } from "react";
import { CopyField } from "../../components/CopyField";
import { type StatusPageItem, api } from "../../lib/api";

/** The TXT record that proves a custom domain is yours, and the button that checks it. */
export function DomainCheck({ page: p, onVerified }: { page: StatusPageItem; onVerified: (updated: StatusPageItem) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const verify = async () => {
    setBusy(true);
    setError(null);
    try {
      onVerified(await api<StatusPageItem>(`/api/v1/status-pages/${p.id}/verify-domain`, { method: "POST" }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not verify the domain");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <p>
        Add this TXT record at the DNS provider of <b className="font-semibold">{p.custom_domain}</b>, then verify it. Until
        then visitors use /status/{p.slug}.
      </p>
      {p.custom_domain_record_name && p.custom_domain_record_value && (
        <>
          <CopyField label="Record name" value={p.custom_domain_record_name} />
          <CopyField label="Record value" value={p.custom_domain_record_value} />
        </>
      )}
      {error && (
        <p role="alert" className="pg-field-error">
          {error}
        </p>
      )}
      <button type="button" onClick={verify} disabled={busy} className="pg-btn pg-btn--secondary">
        {busy ? "Checking DNS" : "Verify domain"}
      </button>
    </div>
  );
}
