import {
  Activity,
  AlertTriangle,
  Bell,
  Building2,
  ChevronDown,
  Globe,
  LayoutDashboard,
  LogOut,
  Plus,
  Radio,
  Server,
  Shield,
} from "lucide-react";
import { useState } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import type { AuthMeResponse } from "../lib/api";
import { authClient } from "../lib/auth-client";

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
  const [orgMenuOpen, setOrgMenuOpen] = useState(false);
  const [creatingOrg, setCreatingOrg] = useState(false);
  const [newOrgName, setNewOrgName] = useState("");
  const [orgErr, setOrgErr] = useState<string | null>(null);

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
    { to: "/status-pages", label: "Status Pages", icon: Globe },
    { to: "/workers", label: "Probes", icon: Server },
    { to: "/integrations", label: "Integrations", icon: Bell },
    { to: "/organization", label: "Organization", icon: Building2 },
  ];

  return (
    <div className="flex min-h-screen bg-slate-950 text-slate-100">
      {/* Sidebar */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-slate-800/80 bg-slate-950/90">
        <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-4">
          <Link to="/" className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30">
              <Radio className="h-4 w-4" />
            </div>
            <div>
              <div className="text-sm font-semibold tracking-tight text-white">
                PulseGrid
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    liveConnected ? "bg-emerald-400 animate-pulse" : "bg-slate-600"
                  }`}
                />
                {liveConnected ? "Live stream" : "Connecting..."}
              </div>
            </div>
          </Link>
        </div>

        {/* Organization Switcher */}
        <div className="relative border-b border-slate-800/80 p-3">
          <button
            type="button"
            onClick={() => setOrgMenuOpen((o) => !o)}
            className="flex w-full items-center justify-between rounded-lg border border-slate-800 bg-slate-900/80 px-3 py-2 text-left text-xs transition hover:border-slate-700"
          >
            <div className="min-w-0">
              <div className="truncate font-medium text-slate-100">
                {activeOrg?.name ?? "No organization"}
              </div>
              <div className="mt-0.5 text-[11px] capitalize text-slate-400">
                Role: {me.active_organization_role ?? (me.is_server_admin ? "server admin" : "none")}
              </div>
            </div>
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
          </button>

          {orgMenuOpen && (
            <div className="absolute left-3 right-3 top-full z-30 mt-1 rounded-xl border border-slate-800 bg-slate-900 p-2 shadow-2xl">
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Organizations
              </div>
              <div className="max-h-48 space-y-0.5 overflow-y-auto">
                {me.memberships.map((m) => (
                  <button
                    key={m.organizationId}
                    type="button"
                    onClick={async () => {
                      await onSwitchOrg(m.organizationId);
                      setOrgMenuOpen(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs ${
                      m.organizationId === activeOrg?.organizationId
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "text-slate-300 hover:bg-slate-800"
                    }`}
                  >
                    <span className="truncate">{m.name}</span>
                    <span className="ml-2 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-400">
                      {m.role}
                    </span>
                  </button>
                ))}
              </div>
              <div className="mt-2 border-t border-slate-800 pt-2">
                {creatingOrg ? (
                  <form onSubmit={handleCreateOrg} className="space-y-2">
                    <input
                      type="text"
                      value={newOrgName}
                      onChange={(e) => setNewOrgName(e.target.value)}
                      placeholder="Organization name"
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-emerald-500 focus:outline-none"
                    />
                    {orgErr && <p className="text-[11px] text-rose-400">{orgErr}</p>}
                    <div className="flex gap-1.5">
                      <button
                        type="submit"
                        className="flex-1 rounded-lg bg-emerald-600 px-2 py-1 text-xs font-medium text-white hover:bg-emerald-500"
                      >
                        Create
                      </button>
                      <button
                        type="button"
                        onClick={() => setCreatingOrg(false)}
                        className="rounded-lg border border-slate-700 px-2 py-1 text-xs text-slate-300"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : (
                  <button
                    type="button"
                    onClick={() => setCreatingOrg(true)}
                    className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-emerald-400 hover:bg-slate-800"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    New organization
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Navigation */}
        <nav className="flex-1 space-y-1 p-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition ${
                    isActive
                      ? "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/25"
                      : "text-slate-400 hover:bg-slate-900 hover:text-slate-100"
                  }`
                }
              >
                <Icon className="h-4 w-4" />
                {item.label}
              </NavLink>
            );
          })}

          {me.is_server_admin && (
            <div className="mt-4 border-t border-slate-800/80 pt-4">
              <div className="mb-1.5 px-3 text-[10px] font-semibold uppercase tracking-wider text-amber-400/80">
                Instance Admin
              </div>
              <NavLink
                to="/admin"
                className={({ isActive }) =>
                  `flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition ${
                    isActive
                      ? "bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30"
                      : "text-amber-200/75 hover:bg-slate-900 hover:text-amber-200"
                  }`
                }
              >
                <Shield className="h-4 w-4" />
                Server Admin
              </NavLink>
            </div>
          )}
        </nav>

        {/* User Footer */}
        <div className="border-t border-slate-800/80 p-3">
          <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-900/60 px-3 py-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-xs font-medium text-slate-200">
                  {me.user.name}
                </span>
                {me.is_server_admin && (
                  <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-amber-300">
                    Admin
                  </span>
                )}
              </div>
              <div className="truncate text-[11px] text-slate-500">{me.user.email}</div>
            </div>
            <button
              type="button"
              onClick={handleSignOut}
              title="Sign out"
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-rose-400"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-7xl px-6 py-8">{children}</div>
      </main>
    </div>
  );
}
