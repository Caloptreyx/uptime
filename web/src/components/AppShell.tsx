import {
  Building2,
  ChevronsUpDown,
  KeyRound,
  LogOut,
  Monitor,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Sun,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import type { AuthMeResponse } from "../lib/api";
import { authClient } from "../lib/auth-client";
import { MonitorDataProvider, useMonitorData } from "../lib/monitor-data";
import { type SchemePreference, useScheme } from "../lib/scheme";
import { BrandMark } from "./BrandMark";
import { CommandPalette } from "./CommandPalette";
import { Dialog } from "./Dialog";
import { Menu, type MenuEntry } from "./Menu";
import { MonitorListPane } from "./MonitorListPane";
import { NAV_GROUPS, NAV_ITEMS, type NavItem, isActive, locate } from "./navigation";

interface AppShellProps {
  me: AuthMeResponse;
  liveConnected: boolean;
  liveTick: number;
  onRefreshMe: () => Promise<void>;
  onSwitchOrg: (orgId: string) => Promise<void>;
  children: React.ReactNode;
}

const LIST_KEY = "uptime.listpane.hidden";
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

const SCHEMES: Array<{ id: SchemePreference; label: string; icon: typeof Sun }> = [
  { id: "system", label: "System", icon: Monitor },
  { id: "light", label: "Light", icon: Sun },
  { id: "dark", label: "Dark", icon: Moon },
];

export function AppShell(props: AppShellProps) {
  return (
    <MonitorDataProvider orgId={props.me.active_organization_id} liveTick={props.liveTick}>
      <Shell {...props} />
    </MonitorDataProvider>
  );
}

function Shell({ me, liveConnected, onRefreshMe, onSwitchOrg, children }: AppShellProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const { overview, monitors } = useMonitorData();
  const { preference, setPreference } = useScheme();
  const [moreOpen, setMoreOpen] = useState(false);
  const [listHidden, setListHidden] = useState(
    () => typeof localStorage !== "undefined" && localStorage.getItem(LIST_KEY) === "1",
  );
  const [commandOpen, setCommandOpen] = useState(false);
  const [createOrgOpen, setCreateOrgOpen] = useState(false);
  const [newOrgName, setNewOrgName] = useState("");
  const [orgErr, setOrgErr] = useState<string | null>(null);
  const [creatingOrg, setCreatingOrg] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);
  const moreToggleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setMoreOpen(false);
  }, [location.pathname]);

  // Ctrl+K / Cmd+K opens the command menu.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // "More" sheet: lock page scroll, trap focus, Escape closes, focus returns to the toggle.
  useEffect(() => {
    if (!moreOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const panel = sheetRef.current;
    panel?.querySelector<HTMLElement>("button, a")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMoreOpen(false);
        return;
      }
      if (e.key !== "Tab" || !panel) return;
      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input, [tabindex='0']"),
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    const toggle = moreToggleRef.current;
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKey);
      toggle?.focus();
    };
  }, [moreOpen]);

  const toggleList = () => {
    setListHidden((h) => {
      localStorage.setItem(LIST_KEY, h ? "0" : "1");
      return !h;
    });
  };

  const activeOrg =
    me.memberships.find((m) => m.organizationId === me.active_organization_id) ?? me.memberships[0];
  const roleLabel = me.active_organization_role ?? (me.is_server_admin ? "Server admin" : "Member");

  const handleSignOut = useCallback(async () => {
    await authClient.signOut();
    navigate("/login");
  }, [navigate]);

  const handleCreateOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newOrgName.trim()) {
      setOrgErr("Write a name for the organization.");
      return;
    }
    setOrgErr(null);
    setCreatingOrg(true);
    const slug = newOrgName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const res = await authClient.organization.create({
      name: newOrgName.trim(),
      slug: `${slug || "org"}-${Math.random().toString(36).slice(2, 6)}`,
    });
    setCreatingOrg(false);
    if (res.error) {
      setOrgErr(res.error.message || "Could not create the organization. Try again.");
      return;
    }
    if (res.data?.id) {
      await onSwitchOrg(res.data.id);
    }
    setNewOrgName("");
    setCreateOrgOpen(false);
    await onRefreshMe();
  };

  const { item: currentItem, sub } = locate(location.pathname);

  const orgMenu: MenuEntry[] = [
    { heading: "Switch organization" },
    ...me.memberships.map((m) => ({
      label: m.name,
      hint: m.role,
      checked: m.organizationId === activeOrg?.organizationId,
      onSelect: () => onSwitchOrg(m.organizationId),
    })),
    { separator: true },
    { label: "Organization settings", icon: Building2, to: "/organization" },
    { label: "Create organization", icon: Plus, onSelect: () => setCreateOrgOpen(true) },
  ];

  const userMenu: MenuEntry[] = [
    { heading: me.user.email },
    { label: "Security & API", icon: KeyRound, to: "/security" },
    { label: "Organization", icon: Building2, to: "/organization" },
    { separator: true },
    ...SCHEMES.map((s) => ({
      label: `${s.label} theme`,
      icon: s.icon,
      checked: preference === s.id,
      onSelect: () => setPreference(s.id),
    })),
    { separator: true },
    { label: "Sign out", icon: LogOut, danger: true, onSelect: handleSignOut },
  ];

  const initials =
    me.user.name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase())
      .join("") || me.user.email[0]?.toUpperCase();

  const countFor = (item: NavItem): { n: number; label: string } | null => {
    if (item.to === "/incidents" && overview?.open_incidents)
      return { n: overview.open_incidents, label: "open incidents" };
    if (item.to === "/monitors" && overview?.down_monitors)
      return { n: overview.down_monitors, label: "monitors down" };
    return null;
  };

  const visible = (item: NavItem) => !item.adminOnly || me.is_server_admin;
  const railItem = (item: NavItem) => {
    const Icon = item.icon;
    const count = countFor(item);
    return (
      <NavLink
        key={item.to}
        to={item.to}
        end={item.end}
        className="pg-rail__item"
        data-tip={item.label}
        aria-label={count ? `${item.label}, ${count.n} ${count.label}` : item.label}
      >
        <Icon aria-hidden="true" />
        {count && (
          <span className="pg-rail__count" aria-hidden="true">
            {count.n}
          </span>
        )}
      </NavLink>
    );
  };

  const SchemeIcon = SCHEMES.find((s) => s.id === preference)?.icon ?? Monitor;
  const nextScheme = SCHEMES[(SCHEMES.findIndex((s) => s.id === preference) + 1) % SCHEMES.length];
  const showList = !listHidden && !!me.active_organization_id;
  const tabItems = NAV_ITEMS.filter((i) => i.tab);
  const moreItems = NAV_ITEMS.filter((i) => !i.tab && visible(i));
  const moreActive = moreItems.some((i) => isActive(i, location.pathname));

  const orgSwitcher = (
    <Menu
      label="Organizations"
      items={orgMenu}
      matchWidth
      minWidth={260}
      triggerClassName="pg-org-trigger"
    >
      <span
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] text-[12px] font-semibold"
        style={{ backgroundColor: "var(--p-ink)", color: "var(--p-bg)" }}
        aria-hidden="true"
      >
        {(activeOrg?.name ?? "U").slice(0, 1).toUpperCase()}
      </span>
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate text-[13.5px] font-medium leading-tight">
          {activeOrg?.name ?? "No workspace"}
        </span>
        <span className="block truncate text-[12px] capitalize leading-tight" style={{ color: "var(--p-muted)" }}>
          {roleLabel}
          {monitors ? `, ${monitors.length} monitor${monitors.length === 1 ? "" : "s"}` : ""}
        </span>
      </span>
      <ChevronsUpDown className="h-4 w-4 shrink-0" style={{ color: "var(--p-muted)" }} aria-hidden="true" />
    </Menu>
  );

  return (
    <div className="pg-shell" data-list={showList}>
      <a className="pg-skip-link" href="#main-content">
        Skip to content
      </a>

      {/* Rail: work areas on top, workspace settings, theme and account at the bottom */}
      <nav className="pg-rail" aria-label="Main">
        <Link to="/" className="mb-2 inline-flex h-10 w-10 items-center justify-center" aria-label="Uptime overview">
          <BrandMark size={28} />
        </Link>
        {NAV_GROUPS.filter((g) => g.placement === "top").map((g, gi) => (
          <div key={g.label} className="flex flex-col items-center gap-0.5">
            {gi > 0 && <span className="pg-rail__sep" aria-hidden="true" />}
            {g.items.filter(visible).map(railItem)}
          </div>
        ))}
        <div className="flex-1" />
        {NAV_GROUPS.filter((g) => g.placement === "bottom").map((g) => (
          <div key={g.label} className="flex flex-col items-center gap-0.5">
            {g.items.filter(visible).map(railItem)}
          </div>
        ))}
        <span className="pg-rail__sep" aria-hidden="true" />
        <button
          type="button"
          className="pg-rail__item"
          onClick={() => setPreference(nextScheme.id)}
          data-tip={`Theme: ${SCHEMES.find((s) => s.id === preference)?.label}. Switch to ${nextScheme.label.toLowerCase()}`}
          aria-label={`Theme follows ${preference === "system" ? "the system" : preference}. Switch to ${nextScheme.label.toLowerCase()}`}
        >
          <SchemeIcon aria-hidden="true" />
        </button>
        <Menu
          label="Account"
          items={userMenu}
          side="top"
          minWidth={240}
          triggerLabel={`Account: ${me.user.name}`}
          triggerClassName="pg-rail__item"
        >
          <span className="pg-avatar" aria-hidden="true">
            {initials}
          </span>
        </Menu>
      </nav>

      {showList && <MonitorListPane header={orgSwitcher} />}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="pg-topbar">
          <Link to="/" className="inline-flex shrink-0 items-center md:hidden" aria-label="Uptime overview">
            <BrandMark size={26} />
          </Link>
          {me.active_organization_id && (
            <button
              type="button"
              onClick={toggleList}
              aria-pressed={showList}
              aria-label={showList ? "Hide monitor list" : "Show monitor list"}
              data-tip={showList ? "Hide monitor list" : "Show monitor list"}
              data-tip-side="right"
              className="pg-icon-btn hidden xl:inline-flex"
            >
              {showList ? <PanelLeftClose aria-hidden="true" /> : <PanelLeftOpen aria-hidden="true" />}
            </button>
          )}

          <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
            <ol className="flex min-w-0 items-center gap-1.5 text-[13.5px]">
              <li className={`min-w-0 ${showList ? "xl:hidden" : ""}`}>
                <Menu label="Organizations" items={orgMenu} minWidth={260} triggerClassName="pg-crumb inline-flex max-w-[40vw] items-center gap-1">
                  <span className="truncate">{activeOrg?.name ?? "Uptime"}</span>
                  <ChevronsUpDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                </Menu>
              </li>
              {currentItem && (
                <>
                  <li aria-hidden="true" className={showList ? "xl:hidden" : ""} style={{ color: "var(--p-line-strong)" }}>
                    /
                  </li>
                  <li className="min-w-0 truncate">
                    {sub ? (
                      <Link to={currentItem.to} className="pg-crumb">
                        {currentItem.label}
                      </Link>
                    ) : (
                      <span aria-current="page" className="font-medium">
                        {currentItem.label}
                      </span>
                    )}
                  </li>
                </>
              )}
              {sub && (
                <>
                  <li aria-hidden="true" style={{ color: "var(--p-line-strong)" }}>
                    /
                  </li>
                  <li aria-current="page" className="min-w-0 truncate font-medium">
                    {sub}
                  </li>
                </>
              )}
            </ol>
          </nav>

          <button
            type="button"
            onClick={() => setCommandOpen(true)}
            className="pg-search-trigger"
            aria-label="Search and jump to"
            aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"}
          >
            <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="hidden truncate md:inline">Search or jump to</span>
            <span className="pg-kbd ml-auto hidden md:inline-flex" aria-hidden="true">
              {isMac ? "⌘K" : "Ctrl K"}
            </span>
          </button>
          <span
            className="pg-live"
            data-live={liveConnected}
            role="status"
            aria-label={liveConnected ? "Live: receiving check results" : "Live updates paused, reconnecting"}
          >
            <span className="pg-live__dot" aria-hidden="true" />
            <span className="hidden sm:inline" aria-hidden="true">
              {liveConnected ? "Live" : "Reconnecting"}
            </span>
            {overview && overview.total_workers > 0 && (
              <span className="pg-num hidden lg:inline" aria-hidden="true">
                {overview.online_workers}/{overview.total_workers} probes
              </span>
            )}
          </span>
        </header>

        <main id="main-content" tabIndex={-1} className="pg-main outline-none">
          {children}
        </main>
      </div>

      {/* Phone: tab bar with the four work areas and "More" */}
      <nav className="pg-tabbar" aria-label="Main">
        {tabItems.map((item) => {
          const Icon = item.icon;
          const count = countFor(item);
          return (
            <NavLink key={item.to} to={item.to} end={item.end} className="pg-tabbar__item">
              <Icon aria-hidden="true" />
              {item.label === "Status pages" ? "Status" : item.label}
              {count && (
                <span className="pg-rail__count">
                  {count.n}
                  <span className="sr-only"> {count.label}</span>
                </span>
              )}
            </NavLink>
          );
        })}
        <button
          ref={moreToggleRef}
          type="button"
          className="pg-tabbar__item"
          aria-expanded={moreOpen}
          aria-controls="more-sheet"
          aria-current={moreActive ? "page" : undefined}
          onClick={() => setMoreOpen(true)}
        >
          <MoreHorizontal aria-hidden="true" />
          More
        </button>
      </nav>

      <div
        className="pg-drawer-backdrop md:hidden"
        data-open={moreOpen}
        onClick={() => setMoreOpen(false)}
        aria-hidden="true"
      />
      <div
        ref={sheetRef}
        id="more-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="More"
        className="pg-drawer md:hidden"
        data-open={moreOpen}
        inert={!moreOpen}
      >
        <div className="flex items-center gap-2 pb-2">
          <div className="min-w-0 flex-1">{orgSwitcher}</div>
          <button type="button" onClick={() => setMoreOpen(false)} aria-label="Close" className="pg-icon-btn">
            <X aria-hidden="true" />
          </button>
        </div>
        <ul className="space-y-0.5">
          {moreItems.map((item) => {
            const Icon = item.icon;
            return (
              <li key={item.to}>
                <NavLink to={item.to} end={item.end} className="pg-nav-item">
                  <Icon aria-hidden="true" />
                  {item.label}
                </NavLink>
              </li>
            );
          })}
        </ul>
        <div className="pg-nav-heading">Theme</div>
        <div className="pg-segmented flex w-full" role="group" aria-label="Theme">
          {SCHEMES.map((s) => (
            <button
              key={s.id}
              type="button"
              className="pg-segmented__item flex-1 justify-center"
              aria-pressed={preference === s.id}
              onClick={() => setPreference(s.id)}
            >
              <s.icon className="h-4 w-4" aria-hidden="true" />
              {s.label}
            </button>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-3 border-t pt-3" style={{ borderColor: "var(--p-line)" }}>
          <span className="pg-avatar" aria-hidden="true">
            {initials}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] font-medium">{me.user.name}</span>
            <span className="block truncate text-[12.5px]" style={{ color: "var(--p-muted)" }}>
              {me.user.email}
            </span>
          </span>
          <button type="button" onClick={handleSignOut} className="pg-btn pg-btn--secondary">
            <LogOut aria-hidden="true" />
            Sign out
          </button>
        </div>
      </div>

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        isServerAdmin={me.is_server_admin}
        onSignOut={handleSignOut}
      />

      <Dialog
        open={createOrgOpen}
        onClose={() => {
          setCreateOrgOpen(false);
          setOrgErr(null);
        }}
        title="Create organization"
        description="A separate workspace with its own monitors, status pages and members. You become its owner."
      >
        <form onSubmit={handleCreateOrg} noValidate className="space-y-4">
          <div>
            <label htmlFor="new-org-name" className="pg-label">
              Organization name
            </label>
            <input
              id="new-org-name"
              type="text"
              value={newOrgName}
              onChange={(e) => setNewOrgName(e.target.value)}
              aria-invalid={orgErr ? true : undefined}
              aria-describedby={orgErr ? "new-org-error" : undefined}
              autoComplete="organization"
              className="pg-input"
            />
            {orgErr && (
              <p id="new-org-error" role="alert" className="pg-field-error">
                {orgErr}
              </p>
            )}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" onClick={() => setCreateOrgOpen(false)} className="pg-btn pg-btn--secondary">
              Cancel
            </button>
            <button type="submit" disabled={creatingOrg} className="pg-btn pg-btn--primary">
              {creatingOrg ? "Creating" : "Create organization"}
            </button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
