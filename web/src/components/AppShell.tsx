import {
  Building2,
  ChevronsUpDown,
  KeyRound,
  LogOut,
  Menu as MenuIcon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { type AuthMeResponse, type OverviewStats, api } from "../lib/api";
import { authClient } from "../lib/auth-client";
import { BrandMark } from "./BrandMark";
import { CommandPalette } from "./CommandPalette";
import { Dialog } from "./Dialog";
import { Menu, type MenuEntry } from "./Menu";
import { NAV_GROUPS, locate } from "./navigation";

interface AppShellProps {
  me: AuthMeResponse;
  liveConnected: boolean;
  liveTick: number;
  onRefreshMe: () => Promise<void>;
  onSwitchOrg: (orgId: string) => Promise<void>;
  children: React.ReactNode;
}

const COLLAPSE_KEY = "uptime.sidebar.collapsed";
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export function AppShell({
  me,
  liveConnected,
  liveTick,
  onRefreshMe,
  onSwitchOrg,
  children,
}: AppShellProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(
    () => typeof localStorage !== "undefined" && localStorage.getItem(COLLAPSE_KEY) === "1",
  );
  const [commandOpen, setCommandOpen] = useState(false);
  const [createOrgOpen, setCreateOrgOpen] = useState(false);
  const [newOrgName, setNewOrgName] = useState("");
  const [orgErr, setOrgErr] = useState<string | null>(null);
  const [creatingOrg, setCreatingOrg] = useState(false);
  const [counts, setCounts] = useState<Pick<
    OverviewStats,
    "open_incidents" | "down_monitors"
  > | null>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const drawerToggleRef = useRef<HTMLButtonElement>(null);

  // Close the drawer on navigation.
  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname]);

  // Live counts for the nav (open incidents, down monitors); refreshed on every live event.
  useEffect(() => {
    if (!me.active_organization_id) return;
    let cancelled = false;
    const t = setTimeout(() => {
      api<OverviewStats>("/api/v1/overview")
        .then((s) => {
          if (!cancelled) setCounts({ open_incidents: s.open_incidents, down_monitors: s.down_monitors });
        })
        .catch(() => {});
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [liveTick, me.active_organization_id]);

  // Global shortcut: Ctrl+K / Cmd+K opens the command menu.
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

  // Drawer: lock page scroll, trap focus, Escape closes, focus returns to the toggle.
  useEffect(() => {
    if (!drawerOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const panel = drawerRef.current;
    panel?.querySelector<HTMLElement>("button, a")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDrawerOpen(false);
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
    const toggle = drawerToggleRef.current;
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKey);
      toggle?.focus();
    };
  }, [drawerOpen]);

  const toggleCollapsed = () => {
    setCollapsed((c) => {
      localStorage.setItem(COLLAPSE_KEY, c ? "0" : "1");
      return !c;
    });
  };

  const activeOrg =
    me.memberships.find((m) => m.organizationId === me.active_organization_id) ??
    me.memberships[0];
  const roleLabel =
    me.active_organization_role ?? (me.is_server_admin ? "Server admin" : "Member");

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
    { label: "Sign out", icon: LogOut, danger: true, onSelect: handleSignOut },
  ];

  const initials =
    me.user.name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase())
      .join("") || me.user.email[0]?.toUpperCase();

  const renderSidebar = (rail: boolean) => (
    <div className="flex h-full flex-col">
      {/* Organization switcher doubles as the brand header */}
      <div className="flex h-14 shrink-0 items-center gap-2 border-b px-3" style={{ borderColor: "var(--p-line)" }}>
        <Menu
          label="Organizations"
          items={orgMenu}
          matchWidth={!rail}
          minWidth={240}
          triggerLabel={rail ? `Organization: ${activeOrg?.name ?? "none"}` : undefined}
          triggerClassName={`pg-org-trigger ${rail ? "pg-org-trigger--rail" : ""}`}
        >
          <BrandMark size={26} />
          {!rail && (
            <>
              <span className="min-w-0 flex-1 text-left">
                <span className="block truncate text-[14px] font-medium leading-tight">
                  {activeOrg?.name ?? "No workspace"}
                </span>
                <span className="block truncate text-[13px] capitalize leading-tight" style={{ color: "var(--p-muted)" }}>
                  {roleLabel}
                </span>
              </span>
              <ChevronsUpDown className="h-4 w-4 shrink-0" style={{ color: "var(--p-muted)" }} aria-hidden="true" />
            </>
          )}
        </Menu>
        {!rail && drawerOpen && (
          <button
            type="button"
            onClick={() => setDrawerOpen(false)}
            aria-label="Close navigation"
            className="pg-icon-btn shrink-0 lg:hidden"
          >
            <X className="h-5 w-5" />
          </button>
        )}
      </div>

      <nav
        aria-label="Workspace"
        className={`flex-1 pb-4 pt-2 ${rail ? "px-2" : "overflow-y-auto px-3"}`}
      >
        {NAV_GROUPS.map((group, gi) => {
          const items = group.items.filter((i) => !i.adminOnly || me.is_server_admin);
          if (items.length === 0) return null;
          const headingId = `nav-group-${gi}-${rail ? "rail" : "full"}`;
          return (
            <div key={group.label ?? "root"} role="group" aria-labelledby={group.label ? headingId : undefined}>
              {group.label &&
                (rail ? (
                  <div
                    className="mx-auto my-3 h-px w-6"
                    style={{ backgroundColor: "var(--p-line-strong)" }}
                    aria-hidden="true"
                  >
                    <span id={headingId} className="sr-only">
                      {group.label}
                    </span>
                  </div>
                ) : (
                  <div id={headingId} className="pg-nav-heading">
                    {group.label}
                  </div>
                ))}
              <ul className="space-y-0.5">
                {items.map((item) => {
                  const Icon = item.icon;
                  const count =
                    item.to === "/incidents"
                      ? counts?.open_incidents
                      : item.to === "/monitors"
                        ? counts?.down_monitors
                        : undefined;
                  const countLabel =
                    item.to === "/incidents" ? "open incidents" : "monitors down";
                  return (
                    <li key={item.to}>
                      <NavLink
                        to={item.to}
                        end={item.end}
                        className={`pg-nav-item ${rail ? "pg-nav-item--rail" : ""}`}
                        data-tip={rail ? item.label : undefined}
                      >
                        <Icon aria-hidden="true" />
                        <span className={rail ? "sr-only" : "min-w-0 flex-1 truncate"}>{item.label}</span>
                        {!!count && (
                          <span className={rail ? "pg-nav-count pg-nav-count--rail" : "pg-nav-count"}>
                            {count}
                            <span className="sr-only"> {countLabel}</span>
                          </span>
                        )}
                      </NavLink>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>

      {/* Account */}
      <div className="shrink-0 border-t p-3" style={{ borderColor: "var(--p-line)" }}>
        <Menu
          label="Account"
          items={userMenu}
          side="top"
          matchWidth={!rail}
          minWidth={240}
          triggerLabel={rail ? `Account: ${me.user.name}` : undefined}
          triggerClassName={`pg-org-trigger ${rail ? "pg-org-trigger--rail" : ""}`}
        >
          <span className="pg-avatar" aria-hidden="true">
            {initials}
          </span>
          {!rail && (
            <>
              <span className="min-w-0 flex-1 text-left">
                <span className="block truncate text-[14px] font-medium leading-tight">{me.user.name}</span>
                <span className="block truncate text-[13px] leading-tight" style={{ color: "var(--p-muted)" }}>
                  {me.user.email}
                </span>
              </span>
              <ChevronsUpDown className="h-4 w-4 shrink-0" style={{ color: "var(--p-muted)" }} aria-hidden="true" />
            </>
          )}
        </Menu>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-dvh" style={{ backgroundColor: "var(--p-bg)", color: "var(--p-ink)" }}>
      <a className="pg-skip-link" href="#main-content">
        Skip to content
      </a>

      {/* Desktop sidebar: full or icon rail */}
      <aside
        aria-label="Sidebar"
        className="pg-sidebar hidden shrink-0 border-r lg:sticky lg:top-0 lg:block lg:h-dvh"
        data-collapsed={collapsed}
        style={{ backgroundColor: "var(--p-surface)", borderColor: "var(--p-line)" }}
      >
        {renderSidebar(collapsed)}
      </aside>

      {/* Mobile / tablet drawer */}
      <div
        className="pg-drawer-backdrop lg:hidden"
        data-open={drawerOpen}
        onClick={() => setDrawerOpen(false)}
        aria-hidden="true"
      />
      <div
        ref={drawerRef}
        id="mobile-nav"
        role="dialog"
        aria-modal="true"
        aria-label="Navigation"
        className="pg-drawer lg:hidden"
        data-open={drawerOpen}
        inert={!drawerOpen}
      >
        {renderSidebar(false)}
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar: context on the left, search and live state on the right */}
        <header
          className="sticky top-0 flex h-14 shrink-0 items-center gap-2 border-b px-3 sm:px-5"
          style={{
            zIndex: "var(--z-sticky)",
            backgroundColor: "var(--p-bg)",
            borderColor: "var(--p-line)",
          }}
        >
          <button
            ref={drawerToggleRef}
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-expanded={drawerOpen}
            aria-controls="mobile-nav"
            aria-label="Open navigation"
            className="pg-icon-btn shrink-0 lg:hidden"
          >
            <MenuIcon className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-pressed={collapsed}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className="pg-icon-btn hidden shrink-0 lg:inline-flex"
          >
            {collapsed ? <PanelLeftOpen className="h-[18px] w-[18px]" /> : <PanelLeftClose className="h-[18px] w-[18px]" />}
          </button>

          <Link to="/" className="flex items-center gap-2 no-underline lg:hidden" aria-label="Uptime overview">
            <BrandMark size={24} />
          </Link>

          <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
            <ol className="flex min-w-0 items-center gap-1.5 text-[14px]">
              <li className="hidden min-w-0 truncate sm:block" style={{ color: "var(--p-muted)" }}>
                {activeOrg?.name ?? "Uptime"}
              </li>
              {currentItem && (
                <>
                  <li aria-hidden="true" className="hidden sm:block" style={{ color: "var(--p-line-strong)" }}>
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

          <span
            className="hidden items-center gap-2 text-[13px] md:flex"
            style={{ color: "var(--p-muted)" }}
            role="status"
            title={liveConnected ? "Receiving live check results" : "Live updates paused, reconnecting"}
          >
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: liveConnected ? "var(--st-up)" : "var(--st-warn)" }}
              aria-hidden="true"
            />
            {liveConnected ? "Live" : "Reconnecting"}
          </span>

          <button
            type="button"
            onClick={() => setCommandOpen(true)}
            className="pg-search-trigger"
            aria-label="Search and jump to"
            aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"}
          >
            <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">Search or jump to</span>
            <span className="pg-kbd ml-auto hidden sm:inline-flex" aria-hidden="true">
              {isMac ? "⌘K" : "Ctrl K"}
            </span>
          </button>
        </header>

        <main id="main-content" tabIndex={-1} className="min-w-0 flex-1 outline-none">
          <div className="mx-auto w-full max-w-[1200px] px-4 py-6 sm:px-8 lg:px-10 lg:py-8">
            {children}
          </div>
        </main>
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
              <p id="new-org-error" role="alert" className="mt-1.5 text-[13px]" style={{ color: "var(--st-down)" }}>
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
