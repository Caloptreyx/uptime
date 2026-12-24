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

/**
 * A shape per state: disc, triangle, crossed-out square, ring, pause bars, dashed ring. Takes the
 * state's colour, or the text colour inside a solid badge.
 */
export function StatusGlyph({ state, size = 11 }: { state: UiState; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 12 12"
      aria-hidden="true"
      className="pg-glyph shrink-0"
      data-state={state}
      fill="none"
      stroke="currentColor"
    >
      {GLYPH[state]}
    </svg>
  );
}

const GLYPH: Record<UiState, React.ReactNode> = {
  up: <circle cx="6" cy="6" r="5.5" fill="currentColor" stroke="none" />,
  degraded: <path d="M6 .8 11.8 11.2H.2Z" fill="currentColor" stroke="none" />,
  down: (
    <path
      fill="currentColor"
      stroke="none"
      fillRule="evenodd"
      d="M1.5.5h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Zm2.6 2.2L2.7 4.1 4.6 6 2.7 7.9l1.4 1.4L6 7.4l1.9 1.9 1.4-1.4L7.4 6l1.9-1.9-1.4-1.4L6 4.6Z"
    />
  ),
  maintenance: <circle cx="6" cy="6" r="4.3" strokeWidth="2.4" />,
  paused: <path d="M3.4 1v10M8.6 1v10" strokeWidth="2.8" />,
  pending: <circle cx="6" cy="6" r="4.8" strokeWidth="1.7" strokeDasharray="2.4 1.8" />,
};

/** Glyph and word, inline text: for lists and headers. */
export function StatusText({ state, label, className = "" }: { state: UiState; label?: string; className?: string }) {
  return (
    <span className={`pg-state ${className}`} data-state={state}>
      <StatusGlyph state={state} />
      {label ?? LABELS[state]}
    </span>
  );
}

/** Solid state plate: for the states that need a reader. */
export function StatusBadge({ state, label }: { state: UiState; label?: string }) {
  return (
    <span className="pg-badge" data-state={state}>
      <StatusGlyph state={state} />
      {label ?? LABELS[state]}
    </span>
  );
}
