import { useState } from "react";
import { Dialog } from "../../components/Dialog";
import { StatusText } from "../../components/StatusBadge";
import { type ImportMonitorsResponse, api } from "../../lib/api";
import { plural } from "../../lib/format";
import { getMonitorTypeMeta } from "../../lib/monitor-types";

/** Friendly names for the importer's `format_detected` ids. */
const FORMAT_NAMES: Record<string, string> = {
  uptime_kuma: "Uptime Kuma",
  uptimekit: "UptimeKit",
  uptime: "Uptime JSON",
};

/** Import monitors from Uptime Kuma, UptimeKit or Uptime JSON, with a dry run first. */
export function ImportDialog({
  open,
  onClose,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  onImported: () => void;
}) {
  const [format, setFormat] = useState("auto");
  const [json, setJson] = useState("");
  const [result, setResult] = useState<ImportMonitorsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const readFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    file.text().then((text) => {
      setJson(text);
      setResult(null);
      setError(null);
    });
  };

  const run = async (dryRun: boolean) => {
    setError(null);
    let payload: unknown;
    try {
      payload = JSON.parse(json);
    } catch {
      setError("This is not valid JSON. Paste the whole file, or pick it with the file field.");
      return;
    }
    setBusy(true);
    try {
      const res = await api<ImportMonitorsResponse>("/api/v1/monitors/import", {
        method: "POST",
        body: JSON.stringify({ format, payload, dry_run: dryRun }),
      });
      setResult(res);
      if (!dryRun) onImported();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed");
    } finally {
      setBusy(false);
    }
  };

  const formatName = result ? (FORMAT_NAMES[result.format_detected] ?? result.format_detected) : "";

  return (
    <Dialog
      open={open}
      onClose={() => {
        setError(null);
        setResult(null);
        onClose();
      }}
      title="Import monitors"
      description="From an Uptime Kuma backup, UptimeKit JSON or an Uptime config file. Preview it first; nothing is created until you import."
      width={720}
    >
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="imp-file" className="pg-label">
              JSON file
            </label>
            <input id="imp-file" type="file" accept=".json,application/json" onChange={readFile} className="pg-input" />
          </div>
          <div>
            <label htmlFor="imp-format" className="pg-label">
              Format
            </label>
            <select id="imp-format" value={format} onChange={(e) => setFormat(e.target.value)} className="pg-select">
              <option value="auto">Detect it</option>
              <option value="uptime_kuma">Uptime Kuma backup</option>
              <option value="uptimekit">UptimeKit JSON</option>
              <option value="uptime">Uptime JSON</option>
            </select>
          </div>
        </div>
        <div>
          <label htmlFor="imp-json" className="pg-label">
            Or paste the JSON
          </label>
          <textarea
            id="imp-json"
            rows={7}
            value={json}
            onChange={(e) => {
              setJson(e.target.value);
              setResult(null);
            }}
            aria-describedby={error ? "imp-json-error" : undefined}
            aria-invalid={error ? true : undefined}
            placeholder='{"monitorList": [{"name": "API", "type": "http", "url": "https://api.example.com", "interval": 60}]}'
            className="pg-textarea font-mono"
          />
          {error && (
            <p id="imp-json-error" role="alert" className="pg-field-error">
              {error}
            </p>
          )}
        </div>

        {result && (
          <div className="pg-inset p-4" role="status">
            <p className="font-semibold">
              {result.dry_run
                ? `${plural(result.monitors.length, "monitor")} ready to import from ${formatName}`
                : `Imported ${plural(result.imported_count, "monitor")} from ${formatName}`}
            </p>
            {result.monitors.length > 0 && (
              <ul className="mt-3 max-h-52 overflow-y-auto">
                {result.monitors.map((m, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: names can repeat in a backup
                  <li key={i} className="flex justify-between gap-4 border-t border-[var(--p-line)] py-1.5">
                    <span className="min-w-0 truncate">{m.name}</span>
                    <span className="pg-muted shrink-0">{getMonitorTypeMeta(m.config.type).label}</span>
                  </li>
                ))}
              </ul>
            )}
            {result.skipped.length > 0 && (
              <div className="mt-4">
                <StatusText state="degraded" label={`${result.skipped.length} skipped`} />
                <ul className="mt-1.5">
                  {result.skipped.map((s, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: names can repeat in a backup
                    <li key={i}>
                      {s.name}: {s.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" disabled={busy || !json.trim()} onClick={() => run(true)} className="pg-btn pg-btn--secondary">
            {busy ? "Reading" : "Preview import"}
          </button>
          <button type="button" disabled={busy || !json.trim()} onClick={() => run(false)} className="pg-btn pg-btn--primary">
            {busy ? "Importing" : "Import monitors"}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
