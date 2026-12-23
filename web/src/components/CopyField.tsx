import { CopyButton } from "./CopyButton";

/** A read-only value with its label and a copy button. */
export function CopyField({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="pg-label">{label}</p>
      <div className="flex items-start gap-2">
        <code className="pg-code min-w-0 flex-1 whitespace-pre">{value}</code>
        <CopyButton value={value} label={`Copy: ${label}`} />
      </div>
    </div>
  );
}
