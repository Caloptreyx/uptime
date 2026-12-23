import { Building2, ChevronDown, KeyRound, LogOut, Monitor, Moon, Plus, Search, Sun } from "lucide-react";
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
import { initialsOf } from "./Person";
import { NAV_AREAS, type NavArea, isActive } from "./navigation";

interface AppShellProps {
  me: AuthMeResponse;
  liveConnected: boolean;
  liveTick: number;
  onRefreshMe: () => Promise<void>;
  onSwitchOrg: (orgId: string) => Promise<void>;
  children: React.ReactNode;
}

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

const SCHEMES: Array<{ id: SchemePreference; label: string; icon: typeof Sun }> = [
  { id: "system", label: "Match the system", icon: Monitor },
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
  const { pathname } = useLocation();
  const { overview } = useMonitorData();
  const { preference, setPreference } = useScheme();
  const [commandOpen, setCommandOpen] = useState(false);
  const [createOrgOpen, setCreateOrgOpen] = useState(false);
  const [newOrgName, setNewOrgName] = useState("");
  const [orgErr, setOrgErr] = useState<string | null>(null);
  const [creatingOrg, setCreatingOrg] = useState(false);
  const areasRef = useRef<HTMLElement>(null);
  const tabsRef = useRef<HTMLElement>(null);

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

  // A new page starts at its top, with its links scrolled into view on narrow screens.
  // biome-ignore lint/correctness/useExhaustiveDependencies: pathname drives the reset
  useEffect(() => {
    window.scrollTo(0, 0);
    for (const nav of [areasRef.current, tabsRef.current]) {
      const here = nav?.querySelector<HTMLElement>("[aria-current]");
      if (nav && here) nav.scrollLeft = here.offsetLeft - nav.offsetLeft - (nav.clientWidth - here.offsetWidth) / 2;
    }
  }, [pathname]);

  const pageLabel = NAV_AREAS.flatMap((a) => a.items).find((i) => isActive(i, pathname))?.label;
  useEffect(() => {
    document.title = pageLabel ? `${pageLabel}, Uptime` : "Uptime";
  }, [pageLabel]);

  const activeOrg =
    me.memberships.find((m) => m.organizationId === me.active_organization_id) ?? me.memberships[0];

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
    { separator: true },
    { heading: "Colours" },
    ...SCHEMES.map((s) => ({
      label: s.label,
      icon: s.icon,
      checked: preference === s.id,
      onSelect: () => setPreference(s.id),
    })),
    { separator: true },
    { label: "Sign out", icon: LogOut, danger: true, onSelect: handleSignOut },
  ];

  const pagesOf = (area: NavArea) => area.items.filter((i) => !i.adminOnly || me.is_server_admin);
  const currentArea = NAV_AREAS.find((a) => a.items.some((i) => isActive(i, pathname)));
  const tabs = currentArea ? pagesOf(currentArea) : [];

  const countFor = (area: NavArea): { n: number; label: string } | null => {
    if (area.label === "Incidents" && overview?.open_incidents)
      return { n: overview.open_incidents, label: "open" };
    if (area.label === "Monitors" && overview?.down_monitors)
      return { n: overview.down_monitors, label: "down" };
    return null;
  };

  const areaLinks = (short: boolean) =>
    NAV_AREAS.map((area) => {
      const count = countFor(area);
      const here = area === currentArea;
      const exact = here && pathname === area.items[0].to;
      return (
        <Link
          key={area.label}
          to={area.items[0].to}
          className="pg-nav__link"
          aria-current={here ? (exact ? "page" : "true") : undefined}
        >
          {short && area.short ? area.short : area.label}
          {count && (
            <span className="pg-count">
              {count.n}
              <span className="sr-only"> {count.label}</span>
            </span>
          )}
        </Link>
      );
    });

  return (
    <div className="min-h-dvh">
      <a className="pg-skip-link" href="#main-content">
        Skip to content
      </a>

      <header className="pg-sign">
        <div className="pg-sign__row">
          <Link to="/" className="inline-flex shrink-0 rounded-[6px]" aria-label="Uptime overview">
            <BrandMark size={34} />
          </Link>
          <Menu
            label="Organizations"
            items={orgMenu}
            minWidth={270}
            triggerClassName="pg-sign__org"
          >
            <span className="max-w-[15ch] truncate sm:max-w-[20ch]">{activeOrg?.name ?? "No organization"}</span>
            <ChevronDown aria-hidden="true" />
          </Menu>
          <nav className="pg-nav max-lg:hidden" aria-label="Main">
            {areaLinks(false)}
          </nav>
          <div className="flex-1" />
          <span
            className="pg-live"
            data-live={liveConnected}
            role="status"
            title={liveConnected ? "Results arrive as they are checked" : "Live updates stopped. Reconnecting."}
          >
            <span className="pg-live__dot" aria-hidden="true" />
            <span className="max-sm:sr-only">{liveConnected ? "Live" : "Reconnecting"}</span>
          </span>
          <button
            type="button"
            onClick={() => setCommandOpen(true)}
            className="pg-search-trigger"
            aria-label="Search and jump to"
            aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"}
          >
            <Search aria-hidden="true" />
            <span className="max-xl:hidden">Search</span>
            <span className="pg-kbd max-md:hidden lg:max-xl:hidden" aria-hidden="true">
              {isMac ? "⌘K" : "Ctrl K"}
            </span>
          </button>
          <Menu
            label="Account"
            items={userMenu}
            align="end"
            minWidth={250}
            triggerLabel={`Account: ${me.user.name}`}
            triggerClassName="shrink-0 rounded-full"
          >
            <span className="pg-avatar" aria-hidden="true">
              {initialsOf(me.user.name || me.user.email)}
            </span>
          </Menu>
        </div>
      </header>
      <div className="pg-sign pg-sign--areas lg:hidden">
        <nav className="pg-nav" aria-label="Main" ref={areasRef}>
          {areaLinks(true)}
        </nav>
      </div>

      {tabs.length > 1 && (
        <nav className="pg-subnav" ref={tabsRef} aria-label={`${currentArea?.label} pages`}>
          {tabs.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.to !== "/monitors"}>
              {item.label}
            </NavLink>
          ))}
        </nav>
      )}

      <main id="main-content" tabIndex={-1} className="pg-main">
        {children}
      </main>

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
        description="It has its own monitors, status pages and members. You become its owner."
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
