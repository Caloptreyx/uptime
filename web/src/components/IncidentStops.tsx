import { capitalize } from "../lib/format";

const STEPS = ["investigating", "identified", "monitoring", "resolved"] as const;

function stepIndex(status: string): number {
  const i = STEPS.indexOf(status as (typeof STEPS)[number]);
  return i < 0 ? 0 : i;
}

/** How far an incident has come: four stops, the current one marked and named. */
export function IncidentStops({ status }: { status: string }) {
  const at = stepIndex(status);
  return (
    <ol className="pg-stops" aria-label="Progress">
      {STEPS.map((step, i) => (
        <li key={step} data-passed={i < at} aria-current={i === at ? "step" : undefined}>
          {i === at ? capitalize(status) : capitalize(step)}
          {i < at && <span className="sr-only"> (done)</span>}
        </li>
      ))}
    </ol>
  );
}

/** The same four stops without their names, for one-line rows; the status word stands beside it. */
export function IncidentProgress({ status }: { status: string }) {
  const at = stepIndex(status);
  return (
    <span className="inline-flex items-center gap-3 whitespace-nowrap">
      <svg width="74" height="14" viewBox="0 0 74 14" fill="none" aria-hidden="true" className="shrink-0">
        <path d="M7 7h60" stroke="var(--p-line-strong)" strokeWidth="3" />
        <path d={`M7 7h${at * 20}`} stroke="var(--p-ink)" strokeWidth="3" />
        {STEPS.map((step, i) => (
          <circle
            key={step}
            cx={7 + i * 20}
            cy="7"
            r={i === at ? 5.5 : 3.5}
            fill={i === at ? "var(--p-action)" : i < at ? "var(--p-ink)" : "var(--p-sign, var(--p-surface))"}
            stroke={i <= at ? "var(--p-ink)" : "var(--p-line-strong)"}
            strokeWidth={i === at ? 2 : 2.5}
          />
        ))}
      </svg>
      {capitalize(status)}
    </span>
  );
}
