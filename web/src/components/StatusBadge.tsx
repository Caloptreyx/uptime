/** Check states the UI draws. Every state has its own glyph shape, so colour is never alone. */
export type UiState = "up" | "degraded" | "down" | "maintenance" | "paused" | "pending";

const LABELS: Record<UiState, string> = {
  up: "Up",
  degraded: "Degraded",
  down: "Down",
  maintenance: "Maintenance",
  paused: "Paused",
  pending: "Pending",
};

/** Maps a monitor's stored status (and paused flag) to a UI state. */
export function uiState(status: string | null | undefined, paused?: boolean): UiState {
  if (paused) return "paused";
  switch (status) {
    case "up":
    case "operational":
      return "up";
    case "degraded":
      return "degraded";
    case "down":
      return "down";
    case "maintenance":
      return "maintenance";
    case "paused":
      return "paused";
    default:
      return "pending";
  }
}

export function stateLabel(state: UiState): string {
  return LABELS[state];
}

/** Severity order for sorting: the loudest state first. */
export const STATE_RANK: Record<UiState, number> = {
  down: 0,
  degraded: 1,
  maintenance: 2,
  pending: 3,
  up: 4,
  paused: 5,
};

/** A 10px shape per state: circle, triangle, diamond, ring, pause bars, dashed ring. */
export function StatusGlyph({ state, size = 10 }: { state: UiState; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 10 10",
    "aria-hidden": true as const,
    className: "shrink-0",
    style: { color: `var(--st-${cssState(state)})` },
  };
  switch (state) {
    case "up":
      return (
        <svg {...common}>
          <circle cx="5" cy="5" r="4" fill="currentColor" />
        </svg>
      );
    case "degraded":
      return (
        <svg {...common}>
          <path d="M5 0.8 9.6 9.2H0.4Z" fill="currentColor" />
        </svg>
      );
    case "down":
      return (
        <svg {...common}>
          <path d="M5 0.3 9.7 5 5 9.7 0.3 5Z" fill="currentColor" />
        </svg>
      );
    case "maintenance":
      return (
        <svg {...common}>
          <circle cx="5" cy="5" r="3.4" fill="none" stroke="currentColor" strokeWidth="1.8" />
        </svg>
      );
    case "paused":
      return (
        <svg {...common}>
          <rect x="1.6" y="1" width="2.4" height="8" rx="0.4" fill="currentColor" />
          <rect x="6" y="1" width="2.4" height="8" rx="0.4" fill="currentColor" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <circle cx="5" cy="5" r="3.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeDasharray="2 1.6" />
        </svg>
      );
  }
}

function cssState(state: UiState): string {
  switch (state) {
    case "degraded":
      return "warn";
    case "maintenance":
      return "info";
    case "paused":
    case "pending":
      return "paused";
    default:
      return state;
  }
}

/** Glyph and word, inline text: for lists, tiles and headers. */
export function StatusText({ state, label }: { state: UiState; label?: string }) {
  return (
    <span className="pg-state" data-state={state}>
      <StatusGlyph state={state} />
      {label ?? LABELS[state]}
    </span>
  );
}

/** Boxed status pill: for page headers and table cells that need a stronger mark. */
export function StatusBadge({
  status,
  paused,
  label,
}: {
  status: string;
  paused?: boolean;
  label?: string;
}) {
  const state = uiState(status, paused);
  return (
    <span className="pg-badge" data-state={state}>
      <StatusGlyph state={state} size={9} />
      {label ?? LABELS[state]}
    </span>
  );
}
