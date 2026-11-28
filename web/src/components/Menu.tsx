import {
  type ComponentType,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { Check } from "lucide-react";

type Icon = ComponentType<{ className?: string }>;

export interface MenuAction {
  label: string;
  icon?: Icon;
  /** Right-aligned quiet text, e.g. a role or a shortcut. */
  hint?: string;
  /** Run on select. */
  onSelect?: () => void | Promise<void>;
  /** In-app route (react-router). */
  to?: string;
  /** External URL, opens in a new tab. */
  href?: string;
  danger?: boolean;
  disabled?: boolean;
  /** Renders as a radio item with this checked state (org switcher, choices). */
  checked?: boolean;
}

export type MenuEntry =
  | MenuAction
  | { separator: true }
  | { heading: string };

interface MenuProps {
  /** Accessible name of the menu (and of the trigger when it has no text). */
  label: string;
  items: MenuEntry[];
  /** Trigger content; the trigger is a <button> rendered by Menu. */
  children: ReactNode;
  triggerClassName?: string;
  triggerStyle?: React.CSSProperties;
  /** Set when the trigger shows only an icon. */
  triggerLabel?: string;
  align?: "start" | "end";
  side?: "bottom" | "top";
  /** Make the menu as wide as the trigger (org switcher). */
  matchWidth?: boolean;
  minWidth?: number;
}

/**
 * Accessible dropdown menu (WAI-ARIA menu button): Enter/Space/ArrowDown open it on the first item,
 * ArrowUp on the last; arrows, Home and End move; Escape closes and returns focus to the trigger;
 * Tab and a click outside close it. Rendered in a portal (fixed position) so panels with
 * overflow:hidden never clip it; it inherits the nearest [data-theme] palette.
 */
export function Menu({
  label,
  items,
  children,
  triggerClassName,
  triggerStyle,
  triggerLabel,
  align = "start",
  side = "bottom",
  matchWidth,
  minWidth = 220,
}: MenuProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(
    null,
  );
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLElement | null>>([]);
  const focusOnOpen = useRef<"first" | "last">("first");
  const menuId = useId();
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  }, []);

  const place = useCallback(() => {
    const t = triggerRef.current;
    const m = menuRef.current;
    if (!t) return;
    const r = t.getBoundingClientRect();
    const width = matchWidth ? Math.max(r.width, minWidth) : minWidth;
    const mh = m?.offsetHeight ?? 0;
    const mw = Math.max(m?.offsetWidth ?? width, width);
    let top = side === "top" ? r.top - mh - 6 : r.bottom + 6;
    if (side === "bottom" && top + mh > window.innerHeight - 8 && r.top - mh - 6 > 8) {
      top = r.top - mh - 6;
    }
    if (side === "top" && top < 8) top = r.bottom + 6;
    let left = align === "end" ? r.right - mw : r.left;
    left = Math.min(Math.max(8, left), window.innerWidth - mw - 8);
    setPos({ top: Math.max(8, top), left, width });
  }, [align, side, matchWidth, minWidth]);

  const openMenu = (focus: "first" | "last") => {
    focusOnOpen.current = focus;
    setPortalTarget(
      (triggerRef.current?.closest("[data-theme]") as HTMLElement | null) ?? document.body,
    );
    setOpen(true);
  };

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    place();
    // second pass once the menu has its real size
    const raf = requestAnimationFrame(() => {
      place();
      const enabled = itemRefs.current.filter(
        (el): el is HTMLElement => !!el && el.getAttribute("aria-disabled") !== "true",
      );
      const target =
        focusOnOpen.current === "last" ? enabled[enabled.length - 1] : enabled[0];
      target?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || triggerRef.current?.contains(t)) return;
      close(false);
    };
    const onScroll = (e: Event) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      close(false);
    };
    const onResize = () => close(false);
    document.addEventListener("pointerdown", onPointer);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, close]);

  const onTriggerKey = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openMenu("first");
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      openMenu("last");
    }
  };

  const onMenuKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const els = itemRefs.current.filter(
      (el): el is HTMLElement => !!el && el.getAttribute("aria-disabled") !== "true",
    );
    const i = els.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      els[(i + 1) % els.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      els[(i - 1 + els.length) % els.length]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      els[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      els[els.length - 1]?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "Tab") {
      close(false);
    } else if (e.key.length === 1 && /\S/.test(e.key)) {
      const ch = e.key.toLowerCase();
      const start = i + 1;
      const order = [...els.slice(start), ...els.slice(0, start)];
      order.find((el) => el.textContent?.trim().toLowerCase().startsWith(ch))?.focus();
    }
  };

  let actionIndex = -1;
  itemRefs.current = [];

  const menu =
    open && portalTarget
      ? createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-label={label}
            tabIndex={-1}
            className="pg-menu"
            style={{
              top: pos?.top ?? -9999,
              left: pos?.left ?? -9999,
              minWidth: pos?.width ?? minWidth,
              visibility: pos ? "visible" : "hidden",
            }}
            onKeyDown={onMenuKey}
          >
            {items.map((entry, idx) => {
              if ("separator" in entry) {
                return <div key={`sep-${idx}`} role="separator" className="pg-menu-sep" />;
              }
              if ("heading" in entry) {
                return (
                  <div key={`h-${idx}`} role="presentation" className="pg-menu-heading">
                    {entry.heading}
                  </div>
                );
              }
              actionIndex += 1;
              const slot = actionIndex;
              const IconC = entry.icon;
              const role = entry.checked === undefined ? "menuitem" : "menuitemradio";
              const cls = `pg-menu-item${entry.danger ? " pg-menu-item--danger" : ""}`;
              const body = (
                <>
                  {entry.checked !== undefined ? (
                    <Check style={{ visibility: entry.checked ? "visible" : "hidden", color: "var(--p-accent)" }} />
                  ) : (
                    IconC && <IconC />
                  )}
                  <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                  {entry.hint && <span className="pg-menu-item__hint">{entry.hint}</span>}
                </>
              );
              const common = {
                role,
                tabIndex: -1,
                className: cls,
                "aria-disabled": entry.disabled || undefined,
                "aria-checked": entry.checked,
                ref: (el: HTMLElement | null) => {
                  itemRefs.current[slot] = el;
                },
              };
              const select = () => {
                if (entry.disabled) return;
                close(!entry.to && !entry.href);
                void entry.onSelect?.();
              };
              if (entry.to && !entry.disabled) {
                return (
                  <Link key={`${entry.label}-${idx}`} to={entry.to} {...common} onClick={select}>
                    {body}
                  </Link>
                );
              }
              if (entry.href && !entry.disabled) {
                return (
                  <a
                    key={`${entry.label}-${idx}`}
                    href={entry.href}
                    target="_blank"
                    rel="noreferrer"
                    {...common}
                    onClick={select}
                  >
                    {body}
                  </a>
                );
              }
              return (
                <button key={`${entry.label}-${idx}`} type="button" {...common} onClick={select}>
                  {body}
                </button>
              );
            })}
          </div>,
          portalTarget,
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={triggerLabel}
        title={triggerLabel}
        className={triggerClassName}
        style={triggerStyle}
        onClick={() => (open ? close(false) : openMenu("first"))}
        onKeyDown={onTriggerKey}
      >
        {children}
      </button>
      {menu}
    </>
  );
}
