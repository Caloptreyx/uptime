import { ArrowRight, CalendarClock, ExternalLink, LogOut, Plus, Search } from "lucide-react";
import { type ComponentType, useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { type MonitorItem, type StatusPageItem, api } from "../lib/api";
import { NAV_GROUPS } from "./navigation";

interface Command {
  id: string;
  group: string;
  label: string;
  hint?: string;
  keywords?: string;
  icon: ComponentType<{ className?: string }>;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  isServerAdmin: boolean;
  onSignOut: () => void;
}

const STATUS_HINT: Record<string, string> = {
  up: "Operational",
  degraded: "Degraded",
  down: "Down",
  maintenance: "Maintenance",
  pending: "Pending",
};

/**
 * Command menu (Ctrl+K / Cmd+K): jump to any page, monitor or public status page, or start a
 * common action. Combobox + listbox pattern; arrows move, Enter runs, Escape closes.
 */
export function CommandPalette({ open, onClose, isServerAdmin, onSignOut }: CommandPaletteProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [monitors, setMonitors] = useState<MonitorItem[] | null>(null);
  const [pages, setPages] = useState<StatusPageItem[] | null>(null);
  const listId = useId();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      setQuery("");
      setActive(0);
      inputRef.current?.focus();
      api<MonitorItem[]>("/api/v1/monitors").then(setMonitors).catch(() => setMonitors([]));
      api<StatusPageItem[]>("/api/v1/status-pages").then(setPages).catch(() => setPages([]));
    }
    if (!open && d.open) d.close();
  }, [open]);

  const commands = useMemo<Command[]>(() => {
    const go = (to: string) => () => {
      onClose();
      navigate(to);
    };
    const list: Command[] = [
      {
        id: "act-monitor",
        group: "Actions",
        label: "Add monitor",
        keywords: "new create check",
        icon: Plus,
        run: go("/monitors/new"),
      },
      {
        id: "act-maintenance",
        group: "Actions",
        label: "Schedule maintenance",
        keywords: "window downtime planned",
        icon: CalendarClock,
        run: go("/status-pages#maintenance"),
      },
    ];
    for (const g of NAV_GROUPS) {
      for (const item of g.items) {
        if (item.adminOnly && !isServerAdmin) continue;
        list.push({
          id: `nav-${item.to}`,
          group: "Go to",
          label: item.label,
          hint: g.label,
          keywords: item.keywords,
          icon: item.icon,
          run: go(item.to),
        });
      }
    }
    for (const m of monitors ?? []) {
      list.push({
        id: `mon-${m.id}`,
        group: "Monitors",
        label: m.name,
        hint: m.paused ? "Paused" : (STATUS_HINT[m.status] ?? m.status),
        keywords: `${m.monitor_type} ${m.tags.join(" ")}`,
        icon: ArrowRight,
        run: go(`/monitors/${m.id}`),
      });
    }
    for (const p of pages ?? []) {
      list.push({
        id: `page-${p.id}`,
        group: "Public status pages",
        label: p.title,
        hint: `/status/${p.slug}`,
        keywords: `${p.slug} ${p.custom_domain ?? ""}`,
        icon: ExternalLink,
        run: () => {
          onClose();
          window.open(`/status/${p.slug}`, "_blank", "noopener");
        },
      });
    }
    list.push({
      id: "act-signout",
      group: "Account",
      label: "Sign out",
      keywords: "logout log out",
      icon: LogOut,
      run: () => {
        onClose();
        onSignOut();
      },
    });
    return list;
  }, [monitors, pages, isServerAdmin, navigate, onClose, onSignOut]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands.filter((c) => c.group !== "Monitors" && c.group !== "Public status pages");
    const words = q.split(/\s+/);
    return commands.filter((c) => {
      const hay = `${c.label} ${c.hint ?? ""} ${c.keywords ?? ""} ${c.group}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [commands, query]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Home") {
      e.preventDefault();
      setActive(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setActive(filtered.length - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      filtered[active]?.run();
    }
  };

  let lastGroup = "";

  return (
    <dialog
      ref={ref}
      className="pg-dialog pg-command"
      aria-label="Command menu"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="flex items-center gap-3 border-b px-4"
        style={{ borderColor: "var(--p-line)" }}
      >
        <Search className="h-4 w-4 shrink-0" style={{ color: "var(--p-muted)" }} aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={filtered.length ? `${listId}-opt-${active}` : undefined}
          aria-autocomplete="list"
          aria-label="Search pages, monitors and actions"
          placeholder="Search pages, monitors and actions"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          className="h-14 min-w-0 flex-1 bg-transparent text-[16px] outline-none"
          style={{ color: "var(--p-ink)" }}
          autoComplete="off"
          spellCheck={false}
        />
        <span className="pg-kbd" aria-hidden="true">
          Esc
        </span>
      </div>
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label="Results"
        className="max-h-[min(420px,60dvh)] overflow-y-auto p-2"
      >
        {filtered.length === 0 && (
          <p className="px-3 py-6 text-[14px]" style={{ color: "var(--p-muted)" }}>
            Nothing matches “{query}”. Try a monitor name, a page or an action.
          </p>
        )}
        {filtered.map((c, i) => {
          const heading = c.group !== lastGroup ? c.group : null;
          lastGroup = c.group;
          const Icon = c.icon;
          return (
            <div key={c.id} role="presentation">
              {heading && (
                <div role="presentation" className="pg-menu-heading">
                  {heading}
                </div>
              )}
              <div
                id={`${listId}-opt-${i}`}
                role="option"
                aria-selected={i === active}
                data-index={i}
                data-highlighted={i === active}
                className="pg-menu-item"
                onMouseMove={() => setActive(i)}
                onClick={() => c.run()}
              >
                <Icon />
                <span className="min-w-0 flex-1 truncate">{c.label}</span>
                {c.hint && <span className="pg-menu-item__hint truncate">{c.hint}</span>}
              </div>
            </div>
          );
        })}
      </div>
      <div
        className="hidden items-center gap-4 border-t px-4 py-2.5 text-[13px] sm:flex"
        style={{ borderColor: "var(--p-line)", color: "var(--p-muted)" }}
        aria-hidden="true"
      >
        <span className="flex items-center gap-1.5">
          <span className="pg-kbd">↑</span>
          <span className="pg-kbd">↓</span> to move
        </span>
        <span className="flex items-center gap-1.5">
          <span className="pg-kbd">Enter</span> to open
        </span>
      </div>
    </dialog>
  );
}
