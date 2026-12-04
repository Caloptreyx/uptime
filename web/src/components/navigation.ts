import {
  Activity,
  AlertTriangle,
  Bell,
  Building2,
  CalendarClock,
  Globe,
  KeyRound,
  LayoutGrid,
  RadioTower,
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
  /** Shown in the phone tab bar (the rest live under "More"). */
  tab?: boolean;
}

export interface NavGroup {
  label: string;
  /** Rail position: work areas at the top, workspace settings at the bottom. */
  placement: "top" | "bottom";
  items: NavItem[];
}

/** One navigation model for the rail, the phone tab bar and "More" sheet, and the command menu. */
export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Monitoring",
    placement: "top",
    items: [
      { to: "/", label: "Overview", icon: LayoutGrid, end: true, tab: true, keywords: "home dashboard wall" },
      { to: "/monitors", label: "Monitors", icon: Activity, tab: true, keywords: "checks targets uptime" },
      { to: "/incidents", label: "Incidents", icon: AlertTriangle, tab: true, keywords: "outages alerts" },
      { to: "/maintenance", label: "Maintenance", icon: CalendarClock, keywords: "windows planned downtime" },
    ],
  },
  {
    label: "Publish",
    placement: "top",
    items: [
      { to: "/status-pages", label: "Status pages", icon: Globe, tab: true, keywords: "public subscribers badge" },
      { to: "/workers", label: "Probes", icon: RadioTower, keywords: "workers regions agents" },
    ],
  },
  {
    label: "Workspace",
    placement: "bottom",
    items: [
      {
        to: "/integrations",
        label: "Notifications",
        icon: Bell,
        keywords: "integrations channels slack discord telegram ntfy email webhook alertmanager",
      },
      { to: "/organization", label: "Organization", icon: Building2, keywords: "members invite team" },
      { to: "/security", label: "Security & API", icon: KeyRound, keywords: "2fa two-factor tokens password" },
      { to: "/admin", label: "Server admin", icon: Shield, keywords: "users organizations ban", adminOnly: true },
    ],
  },
];

export const NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap((g) => g.items);

export function isActive(item: NavItem, pathname: string): boolean {
  return item.end ? pathname === item.to : pathname === item.to || pathname.startsWith(`${item.to}/`);
}

/** The page a path belongs to, plus a sub-page label for nested routes. */
export function locate(pathname: string): { item?: NavItem; sub?: string } {
  const item = NAV_ITEMS.find((i) => isActive(i, pathname));
  if (pathname === "/monitors/new") return { item, sub: "New monitor" };
  if (/^\/monitors\/[^/]+\/edit$/.test(pathname)) return { item, sub: "Edit monitor" };
  if (pathname.startsWith("/monitors/")) return { item, sub: "Monitor" };
  return { item };
}
