import { ArrowDown, ArrowUp, Trash2, X } from "lucide-react";
import { KindBullet } from "../../components/KindBullet";
import type { MonitorGroupItem, MonitorItem } from "../../lib/api";
import { plural } from "../../lib/format";
import { groupMonitors } from "../../lib/monitor-groups";
import { type DraftSection, type PageDraft, newSection } from "./draft";

/** Swaps an item with its neighbour. */
function moved<T>(list: T[], from: number, by: -1 | 1): T[] {
  const next = [...list];
  [next[from], next[from + by]] = [next[from + by], next[from]];
  return next;
}

/** Which monitors the page shows, in which sections, under which public names. */
export function StructureEditor({
  sections,
  onChange,
  monitors,
  groups,
  draft,
  onDraft,
}: {
  sections: DraftSection[];
  onChange: (next: DraftSection[]) => void;
  monitors: MonitorItem[];
  groups: MonitorGroupItem[];
  draft: PageDraft;
  onDraft: (patch: Partial<PageDraft>) => void;
}) {
  const byId = new Map(monitors.map((m) => [m.id, m]));
  const placed = new Set(sections.flatMap((s) => s.monitors.map((m) => m.monitor_id)));
  const free = monitors.filter((m) => !placed.has(m.id));
  const patch = (i: number, p: Partial<DraftSection>) =>
    onChange(sections.map((s, j) => (j === i ? { ...s, ...p } : s)));
  const addByGroup = () =>
    onChange(
      groupMonitors(monitors, groups).map((g) => ({
        ...newSection(g.id ? g.name : "Services", draft),
        monitors: [...g.monitors]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((m) => ({ monitor_id: m.id, display_name: "" })),
      })),
    );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p>
          {plural(placed.size, "monitor")} of {monitors.length} on the page.
        </p>
        {placed.size === 0 && groups.length > 0 && monitors.length > 0 && (
          <button type="button" onClick={addByGroup} className="pg-btn pg-btn--secondary">
            Add all by group
          </button>
        )}
      </div>
      <ol className="space-y-3">
        {sections.map((sec, i) => {
          const label = sec.name || `section ${i + 1}`;
          return (
            <li key={sec.key} className="pg-inset p-4">
              <div className="flex items-center">
                <label htmlFor={`sec-${sec.key}`} className="flex-1 font-semibold">
                  Section
                </label>
                <button
                  type="button"
                  disabled={i === 0}
                  onClick={() => onChange(moved(sections, i, -1))}
                  aria-label={`Move ${label} up`}
                  className="pg-icon-btn disabled:opacity-30"
                >
                  <ArrowUp aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={i === sections.length - 1}
                  onClick={() => onChange(moved(sections, i, 1))}
                  aria-label={`Move ${label} down`}
                  className="pg-icon-btn disabled:opacity-30"
                >
                  <ArrowDown aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => onChange(sections.filter((_, j) => j !== i))}
                  aria-label={`Remove ${label}`}
                  className="pg-icon-btn"
                >
                  <Trash2 aria-hidden="true" />
                </button>
              </div>
              <input
                id={`sec-${sec.key}`}
                type="text"
                required
                value={sec.name}
                onChange={(e) => patch(i, { name: e.target.value })}
                placeholder="Web and API"
                className="pg-input"
              />

              <ul className="mt-3">
                {sec.monitors.map((entry, k) => {
                  const m = byId.get(entry.monitor_id);
                  const name = m?.name ?? "Deleted monitor";
                  return (
                    <li key={entry.monitor_id} className="se-monitor">
                      <KindBullet type={m?.monitor_type ?? "http"} />
                      <input
                        type="text"
                        aria-label={`Public name of ${name}`}
                        value={entry.display_name}
                        onChange={(e) =>
                          patch(i, {
                            monitors: sec.monitors.map((x, y) => (y === k ? { ...x, display_name: e.target.value } : x)),
                          })
                        }
                        placeholder={name}
                        title={name}
                        className="pg-input min-w-0 flex-1"
                      />
                      {sections.length > 1 && (
                        <select
                          aria-label={`Section of ${name}`}
                          value={i}
                          onChange={(e) => {
                            const to = Number(e.target.value);
                            onChange(
                              sections.map((s, j) =>
                                j === i
                                  ? { ...s, monitors: s.monitors.filter((_, y) => y !== k) }
                                  : j === to
                                    ? { ...s, monitors: [...s.monitors, entry] }
                                    : s,
                              ),
                            );
                          }}
                          className="pg-select se-monitor__section"
                        >
                          {sections.map((s, j) => (
                            <option key={s.key} value={j}>
                              {s.name || `Section ${j + 1}`}
                            </option>
                          ))}
                        </select>
                      )}
                      <span className="flex">
                        <button
                          type="button"
                          disabled={k === 0}
                          onClick={() => patch(i, { monitors: moved(sec.monitors, k, -1) })}
                          aria-label={`Move ${name} up`}
                          className="pg-icon-btn disabled:opacity-30"
                        >
                          <ArrowUp aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          disabled={k === sec.monitors.length - 1}
                          onClick={() => patch(i, { monitors: moved(sec.monitors, k, 1) })}
                          aria-label={`Move ${name} down`}
                          className="pg-icon-btn disabled:opacity-30"
                        >
                          <ArrowDown aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => patch(i, { monitors: sec.monitors.filter((_, y) => y !== k) })}
                          aria-label={`Take ${name} off the page`}
                          className="pg-icon-btn"
                        >
                          <X aria-hidden="true" />
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>

              {free.length > 0 ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  <select
                    aria-label={`Add a monitor to ${label}`}
                    value=""
                    onChange={(e) =>
                      patch(i, { monitors: [...sec.monitors, { monitor_id: e.target.value, display_name: "" }] })
                    }
                    className="pg-select min-w-0 flex-1 basis-52"
                  >
                    <option value="">Add a monitor</option>
                    {free.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() =>
                      patch(i, {
                        monitors: [...sec.monitors, ...free.map((m) => ({ monitor_id: m.id, display_name: "" }))],
                      })
                    }
                    className="pg-btn pg-btn--secondary"
                  >
                    Add all {free.length}
                  </button>
                </div>
              ) : (
                sec.monitors.length === 0 && <p className="pg-muted mt-3">Every monitor is in another section.</p>
              )}

              <div className="mt-3 flex flex-wrap gap-x-6">
                <Check
                  checked={sec.collapsible}
                  onChange={(v) => patch(i, { collapsible: v, collapsed_by_default: v && sec.collapsed_by_default })}
                >
                  Visitors can fold it
                </Check>
                <Check
                  checked={sec.collapsed_by_default}
                  disabled={!sec.collapsible}
                  onChange={(v) => patch(i, { collapsed_by_default: v })}
                >
                  Starts folded
                </Check>
              </div>
            </li>
          );
        })}
      </ol>
      <button
        type="button"
        onClick={() => onChange([...sections, newSection(sections.length ? `Section ${sections.length + 1}` : "Services", draft)])}
        className="pg-btn pg-btn--secondary"
      >
        Add section
      </button>
      <fieldset className="border-t border-[var(--p-line)] pt-4">
        <legend className="sr-only">New sections</legend>
        <p className="font-semibold">Sections added from now on</p>
        <div className="flex flex-wrap gap-x-6">
          <Check
            checked={draft.sections_collapsible_default}
            onChange={(v) => onDraft({ sections_collapsible_default: v })}
          >
            can be folded
          </Check>
          <Check checked={draft.sections_collapsed_default} onChange={(v) => onDraft({ sections_collapsed_default: v })}>
            start folded
          </Check>
        </div>
      </fieldset>
    </div>
  );
}

export function Check({
  checked,
  onChange,
  disabled,
  children,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className={`flex min-h-[44px] items-center gap-3 ${disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="pg-check"
      />
      {children}
    </label>
  );
}
