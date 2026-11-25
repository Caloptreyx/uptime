export function StatusBadge({ status, paused }: { status: string; paused?: boolean }) {
  if (paused) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-800/80 px-2.5 py-0.5 text-xs font-medium text-slate-400">
        <span className="h-1.5 w-1.5 rounded-full bg-slate-500" />
        Paused
      </span>
    );
  }
  const styles: Record<string, { cls: string; dot: string; label: string }> = {
    up: {
      cls: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
      dot: "bg-emerald-400",
      label: "Operational",
    },
    degraded: {
      cls: "border-amber-500/30 bg-amber-500/10 text-amber-300",
      dot: "bg-amber-400",
      label: "Degraded",
    },
    down: {
      cls: "border-rose-500/30 bg-rose-500/10 text-rose-300",
      dot: "bg-rose-400 animate-pulse",
      label: "Down",
    },
    maintenance: {
      cls: "border-indigo-500/30 bg-indigo-500/10 text-indigo-300",
      dot: "bg-indigo-400",
      label: "Maintenance",
    },
    pending: {
      cls: "border-slate-700 bg-slate-800/70 text-slate-300",
      dot: "bg-slate-400",
      label: "Pending",
    },
  };

  const s = styles[status] ?? styles.pending;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${s.cls}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${s.dot}`} />
      {s.label}
    </span>
  );
}
