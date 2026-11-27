const STATUS_META: Record<
  string,
  { color: string; bg: string; border: string; label: string }
> = {
  up: {
    color: "var(--st-up)",
    bg: "var(--st-up-bg)",
    border: "var(--st-up-line)",
    label: "Operational",
  },
  degraded: {
    color: "var(--st-warn)",
    bg: "var(--st-warn-bg)",
    border: "var(--st-warn-line)",
    label: "Degraded",
  },
  down: {
    color: "var(--st-down)",
    bg: "var(--st-down-bg)",
    border: "var(--st-down-line)",
    label: "Down",
  },
  maintenance: {
    color: "var(--st-info)",
    bg: "var(--st-info-bg)",
    border: "var(--st-info-line)",
    label: "Maintenance",
  },
  pending: {
    color: "var(--p-muted)",
    bg: "var(--p-hover)",
    border: "var(--p-line)",
    label: "Pending",
  },
};

export function StatusBadge({
  status,
  paused,
}: {
  status: string;
  paused?: boolean;
}) {
  const s = paused
    ? {
        color: "var(--p-muted)",
        bg: "var(--p-hover)",
        border: "var(--p-line)",
        label: "Paused",
      }
    : (STATUS_META[status] ?? STATUS_META.pending);

  return (
    <span
      className="inline-flex items-center gap-2 rounded-[4px] border px-2.5 py-1 text-[13px] font-medium leading-none whitespace-nowrap"
      style={{
        color: s.color,
        backgroundColor: s.bg,
        borderColor: s.border,
      }}
    >
      <span
        className="h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: s.color }}
        aria-hidden="true"
      />
      {s.label}
    </span>
  );
}
