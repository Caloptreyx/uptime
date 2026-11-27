import {
  Activity,
  AlertTriangle,
  Bell,
  Building2,
  ChevronDown,
  Globe,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Plus,
  Server,
  Shield,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import type { AuthMeResponse } from "../lib/api";
import { authClient } from "../lib/auth-client";
import { BrandMark } from "./BrandMark";

interface AppShellProps {
  me: AuthMeResponse;
  liveConnected: boolean;
  onRefreshMe: () => Promise<void>;
  onSwitchOrg: (orgId: string) => Promise<void>;
  children: React.ReactNode;
}

export function AppShell({
  me,
  liveConnected,
  onRefreshMe,
  onSwitchOrg,
  children,
}: AppShellProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const [orgMenuOpen, setOrgMenuOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [creatingOrg, setCreatingOrg] = useState(false);
  const [newOrgName, setNewOrgName] = useState("");
  const [orgErr, setOrgErr] = useState<string | null>(null);

  useEffect(() => {
    setMobileNavOpen(false);
    setOrgMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMobileNavOpen(false);
        setOrgMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const activeOrg =
    me.memberships.find((m) => m.organizationId === me.active_organization_id) ??
    me.memberships[0];

  const handleSignOut = async () => {
    await authClient.signOut();
    navigate("/login");
  };

  const handleCreateOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newOrgName.trim()) return;
    setOrgErr(null);
    const slug = newOrgName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const res = await authClient.organization.create({
      name: newOrgName.trim(),
      slug: `${slug || "org"}-${Math.random().toString(36).slice(2, 6)}`,
    });
    if (res.error) {
      setOrgErr(res.error.message || "Failed to create organization");
      return;
    }
    if (res.data?.id) {
      await onSwitchOrg(res.data.id);
    }
    setNewOrgName("");
    setCreatingOrg(false);
    setOrgMenuOpen(false);
    await onRefreshMe();
  };

  const navItems = [
    { to: "/", label: "Overview", icon: LayoutDashboard, end: true },
    { to: "/monitors", label: "Monitors", icon: Activity },
    { to: "/incidents", label: "Incidents", icon: AlertTriangle },
    { to: "/status-pages", label: "Status pages", icon: Globe },
    { to: "/workers", label: "Probes", icon: Server },
    { to: "/integrations", label: "Integrations", icon: Bell },
    { to: "/organization", label: "Organization", icon: Building2 },
    { to: "/security", label: "Security & API", icon: KeyRound },
  ];

  const sidebarContent = (
    <div className="flex h-full flex-col">
      {/* Brand header */}
      <div
        className="flex h-16 items-center justify-between border-b px-4"
        style={{ borderColor: "var(--p-line)" }}
      >
        <Link to="/" className="flex items-center gap-2.5 no-underline">
          <BrandMark size={26} />
          <div className="min-w-0">
            <div
              className="text-[16px] font-medium leading-tight tracking-[-0.02em]"
              style={{ color: "var(--p-ink)" }}
            >
              PulseGrid
            </div>
            <div
              className="mt-0.5 flex items-center gap-1.5 font-mono text-[12px] leading-none"
              style={{ color: "var(--p-muted)" }}
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{
                  backgroundColor: liveConnected
                    ? "var(--st-up)"
                    : "var(--p-muted)",
                }}
                aria-hidden="true"
              />
              {liveConnected ? "Stream connected" : "Reconnecting"}
            </div>
          </div>
        </Link>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          aria-label="Close navigation menu"
          className="pg-icon-btn lg:hidden"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Organization Switcher */}
      <div
        className="relative border-b p-3"
        style={{ borderColor: "var(--p-line)" }}
      >
        <button
          type="button"
          onClick={() => setOrgMenuOpen((o) => !o)}
          aria-expanded={orgMenuOpen}
          className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-[4px] border px-3 py-2 text-left transition"
          style={{
            borderColor: "var(--p-line)",
            backgroundColor: "var(--p-bg)",
          }}
        >
          <div className="min-w-0">
            <div
              className="truncate text-[14px] font-medium leading-tight"
              style={{ color: "var(--p-ink)" }}
            >
              {activeOrg?.name ?? "No organization"}
            </div>
            <div
              className="mt-0.5 text-[12px] capitalize leading-tight"
              style={{ color: "var(--p-muted)" }}
            >
              {me.active_organization_role ??
                (me.is_server_admin ? "Server admin" : "Member")}
            </div>
          </div>
          <ChevronDown
            className={`h-4 w-4 shrink-0 transition-transform ${orgMenuOpen ? "rotate-180" : ""}`}
            style={{ color: "var(--p-muted)" }}
          />
        </button>

        {orgMenuOpen && (
          <div
            className="absolute left-3 right-3 top-full z-30 mt-1.5 rounded-[6px] border p-2"
            style={{
              borderColor: "var(--p-line-strong)",
              backgroundColor: "var(--p-surface)",
            }}
          >
            <div
              className="px-2 py-1 text-[13px] font-medium"
              style={{ color: "var(--p-muted)" }}
            >
              Organizations
            </div>
            <div className="max-h-52 space-y-0.5 overflow-y-auto">
              {me.memberships.map((m) => {
                const isCurrent = m.organizationId === activeOrg?.organizationId;
                return (
                  <button
                    key={m.organizationId}
                    type="button"
                    onClick={async () => {
                      await onSwitchOrg(m.organizationId);
                      setOrgMenuOpen(false);
                    }}
                    className="flex min-h-[40px] w-full items-center justify-between rounded-[4px] px-2.5 py-1.5 text-[13px] transition"
                    style={{
                      backgroundColor: isCurrent
                        ? "var(--p-active)"
                        : "transparent",
                      color: isCurrent ? "var(--p-accent)" : "var(--p-ink)",
                    }}
                  >
                    <span className="truncate font-medium">{m.name}</span>
                    <span
                      className="ml-2 font-mono text-[12px]"
                      style={{ color: "var(--p-muted)" }}
                    >
                      {m.role}
                    </span>
                  </button>
                );
              })}
            </div>
            <div
              className="mt-2 border-t pt-2"
              style={{ borderColor: "var(--p-line)" }}
            >
              {creatingOrg ? (
                <form onSubmit={handleCreateOrg} className="space-y-2">
                  <label htmlFor="new-org-name" className="sr-only">
                    Organization name
                  </label>
                  <input
                    id="new-org-name"
                    type="text"
                    value={newOrgName}
                    onChange={(e) => setNewOrgName(e.target.value)}
                    placeholder="Organization name"
                    className="pg-input min-h-[38px] text-[14px]"
                  />
                  {orgErr && (
                    <p
                      className="text-[13px]"
                      style={{ color: "var(--st-down)" }}
                    >
                      {orgErr}
                    </p>
                  )}
                  <div className="flex gap-1.5">
                    <button
                      type="submit"
                      className="pg-btn pg-btn--primary pg-btn--compact flex-1"
                    >
                      Create
                    </button>
                    <button
                      type="button"
                      onClick={() => setCreatingOrg(false)}
                      className="pg-btn pg-btn--secondary pg-btn--compact"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setCreatingOrg(true)}
                  className="flex min-h-[40px] w-full items-center gap-2 rounded-[4px] px-2.5 text-[13px] font-medium transition hover:bg-white/[0.04]"
                  style={{ color: "var(--p-accent)" }}
                >
                  <Plus className="h-4 w-4" />
                  Create organization
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Navigation */}
      <nav aria-label="Workspace navigation" className="flex-1 space-y-0.5 p-3">
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className="relative flex min-h-[42px] items-center gap-2.5 rounded-[4px] px-3 text-[14px] font-medium no-underline transition"
              style={({ isActive }) => ({
                backgroundColor: isActive ? "var(--p-active)" : "transparent",
                color: isActive ? "var(--p-accent)" : "var(--p-muted)",
              })}
            >
              {({ isActive }) => (
                <>
                  {isActive && (
                    <span
                      className="absolute bottom-2 left-0 top-2 w-[2px]"
                      style={{ backgroundColor: "var(--p-accent)" }}
                      aria-hidden="true"
                    />
                  )}
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </>
              )}
            </NavLink>
          );
        })}

        {me.is_server_admin && (
          <div
            className="mt-4 border-t pt-4"
            style={{ borderColor: "var(--p-line)" }}
          >
            <div
              className="mb-1 px-3 text-[13px] font-medium"
              style={{ color: "var(--st-warn)" }}
            >
              Instance admin
            </div>
            <NavLink
              to="/admin"
              className="relative flex min-h-[42px] items-center gap-2.5 rounded-[4px] px-3 text-[14px] font-medium no-underline transition"
              style={({ isActive }) => ({
                backgroundColor: isActive
                  ? "var(--st-warn-bg)"
                  : "transparent",
                color: isActive ? "var(--st-warn)" : "var(--p-muted)",
              })}
            >
              {({ isActive }) => (
                <>
                  {isActive && (
                    <span
                      className="absolute bottom-2 left-0 top-2 w-[2px]"
                      style={{ backgroundColor: "var(--st-warn)" }}
                      aria-hidden="true"
                    />
                  )}
                  <Shield className="h-4 w-4 shrink-0" />
                  <span>Server admin</span>
                </>
              )}
            </NavLink>
          </div>
        )}
      </nav>

      {/* Account Footer */}
      <div
        className="border-t p-3"
        style={{ borderColor: "var(--p-line)" }}
      >
        <div
          className="flex items-center justify-between gap-2 rounded-[4px] border px-3 py-2.5"
          style={{
            borderColor: "var(--p-line)",
            backgroundColor: "var(--p-bg)",
          }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span
                className="truncate text-[14px] font-medium leading-tight"
                style={{ color: "var(--p-ink)" }}
              >
                {me.user.name}
              </span>
              {me.is_server_admin && (
                <span
                  className="rounded-[4px] border px-1.5 py-0.5 font-mono text-[12px] leading-none"
                  style={{
                    color: "var(--st-warn)",
                    borderColor: "var(--st-warn-line)",
                    backgroundColor: "var(--st-warn-bg)",
                  }}
                >
                  Admin
                </span>
              )}
            </div>
            <div
              className="mt-0.5 truncate text-[12px]"
              style={{ color: "var(--p-muted)" }}
            >
              {me.user.email}
            </div>
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            aria-label="Sign out"
            title="Sign out"
            className="pg-icon-btn shrink-0"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div
      className="flex min-h-screen flex-col lg:flex-row"
      style={{ backgroundColor: "var(--p-bg)", color: "var(--p-ink)" }}
    >
      <a className="pg-skip-link" href="#main-content">
        Skip to content
      </a>

      {/* Mobile / tablet fixed header */}
      <header
        className="sticky top-0 z-30 flex h-14 items-center justify-between border-b px-4 lg:hidden"
        style={{
          backgroundColor: "var(--p-surface)",
          borderColor: "var(--p-line)",
        }}
      >
        <Link to="/" className="flex items-center gap-2.5 no-underline">
          <BrandMark size={24} />
          <span
            className="text-[16px] font-medium tracking-[-0.02em]"
            style={{ color: "var(--p-ink)" }}
          >
            PulseGrid
          </span>
        </Link>
        <button
          type="button"
          onClick={() => setMobileNavOpen((o) => !o)}
          aria-expanded={mobileNavOpen}
          aria-label="Toggle navigation menu"
          className="pg-btn pg-btn--secondary h-11 w-11 p-0"
        >
          {mobileNavOpen ? (
            <X className="h-5 w-5" />
          ) : (
            <Menu className="h-5 w-5" />
          )}
        </button>
      </header>

      {/* Mobile slide-over drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div
            className="fixed inset-0 bg-black/65"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <aside
            className="fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] border-r"
            style={{
              backgroundColor: "var(--p-surface)",
              borderColor: "var(--p-line-strong)",
            }}
          >
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Desktop persistent rail */}
      <aside
        className="hidden w-[252px] shrink-0 border-r lg:sticky lg:top-0 lg:block lg:h-screen lg:overflow-y-auto"
        style={{
          backgroundColor: "var(--p-surface)",
          borderColor: "var(--p-line)",
        }}
      >
        {sidebarContent}
      </aside>

      {/* Main Content */}
      <main id="main-content" className="min-w-0 flex-1">
        <div className="mx-auto w-full max-w-[1200px] px-5 py-7 sm:px-8 lg:px-10 lg:py-9">
          {children}
        </div>
      </main>
    </div>
  );
}
