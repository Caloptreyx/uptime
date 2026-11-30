import {
  Activity,
  AlertTriangle,
  Bell,
  Building2,
  Globe,
  KeyRound,
  LayoutDashboard,
  Server,
  Shield,
} from "lucide-react";
import type { ComponentType } from "react";

export interface NavItem {
  to: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  end?: boolean;
  /** Extra words the command menu matches on. */
  keywords?: string;
  adminOnly?: boolean;
}

export interface NavGroup {
  /** Heading shown above the group; the first group has none. */
  label?: string;
  items: NavItem[];
}

/** One navigation model for the sidebar, the breadcrumb and the command menu. */
export const NAV_GROUPS: NavGroup[] = [
  {
    items: [
      { to: "/", label: "Overview", icon: LayoutDashboard, end: true, keywords: "home dashboard" },
    ],
  },
  {
    label: "Monitoring",
    items: [
      { to: "/monitors", label: "Monitors", icon: Activity, keywords: "checks targets uptime" },
      { to: "/incidents", label: "Incidents", icon: AlertTriangle, keywords: "outages alerts" },
      { to: "/workers", label: "Probes", icon: Server, keywords: "workers regions agents" },
    ],
  },
  {
    label: "Publish",
    items: [
      {
        to: "/status-pages",
        label: "Status pages",
        icon: Globe,
        keywords: "public maintenance subscribers",
      },
    ],
  },
  {
    label: "Workspace",
    items: [
      {
        to: "/integrations",
        label: "Integrations",
        icon: Bell,
        keywords: "notifications channels slack discord webhook alertmanager",
      },
      { to: "/organization", label: "Organization", icon: Building2, keywords: "members invite team" },
      {
        to: "/security",
        label: "Security & API",
        icon: KeyRound,
        keywords: "2fa two-factor tokens password",
      },
    ],
  },
  {
    label: "Instance",
    items: [
      {
        to: "/admin",
        label: "Server admin",
        icon: Shield,
        keywords: "users organizations ban",
        adminOnly: true,
      },
    ],
  },
];

/** The page a path belongs to, plus a sub-page label for nested routes. */
export function locate(pathname: string): { item?: NavItem; sub?: string } {
  const items = NAV_GROUPS.flatMap((g) => g.items);
  const item =
    items.find((i) => (i.end ? pathname === i.to : pathname === i.to || pathname.startsWith(`${i.to}/`))) ??
    undefined;
  if (pathname === "/monitors/new") return { item, sub: "New monitor" };
  if (/^\/monitors\/[^/]+\/edit$/.test(pathname)) return { item, sub: "Edit monitor" };
  if (pathname.startsWith("/monitors/")) return { item, sub: "Monitor details" };
  return { item };
}
