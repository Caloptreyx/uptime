import { Check, Copy } from "lucide-react";
import { useState } from "react";

/**
 * Copies `value` to the clipboard and confirms for a moment. With `text` it is a compact labelled
 * button, otherwise an icon button named by `label`. The result is announced to screen readers.
 */
export function CopyButton({ value, label, text }: { value: string; label: string; text?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const onClick = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("idle"), 1800);
  };
  const Icon = state === "copied" ? Check : Copy;
  const status = state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : null;
  return (
    <>
      {text ? (
        <button type="button" onClick={onClick} className="pg-btn pg-btn--secondary pg-btn--compact shrink-0">
          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{status ?? text}</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={onClick}
          aria-label={status ? `${status}: ${label}` : label}
          title={state === "failed" ? "Copy failed. Select the text and copy it by hand." : label}
          className="pg-icon-btn shrink-0"
        >
          <Icon className="h-4 w-4" style={state === "copied" ? { color: "var(--p-accent)" } : undefined} />
        </button>
      )}
      <span className="sr-only" aria-live="polite">
        {status ?? ""}
      </span>
    </>
  );
}
