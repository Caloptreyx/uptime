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
  /** Extra words the command menu matches on. */
  keywords?: string;
  adminOnly?: boolean;
}

export interface NavArea {
  label: string;
  /** Shorter word where five areas share a phone's width. */
  short?: string;
  /** The first page is where the area's link goes; more than one page shows as tabs. */
  items: NavItem[];
}

/** One navigation model for the sign band, its page tabs and the command menu. */
export const NAV_AREAS: NavArea[] = [
  {
    label: "Overview",
    items: [{ to: "/", label: "Overview", icon: LayoutGrid, keywords: "home dashboard board" }],
  },
  {
    label: "Monitors",
    items: [
      { to: "/monitors", label: "Monitors", icon: Activity, keywords: "checks targets uptime" },
      { to: "/workers", label: "Probes", icon: RadioTower, keywords: "workers regions agents" },
    ],
  },
  {
    label: "Incidents",
    items: [
      { to: "/incidents", label: "Incidents", icon: AlertTriangle, keywords: "outages alerts" },
      { to: "/maintenance", label: "Maintenance", icon: CalendarClock, keywords: "windows planned downtime" },
    ],
  },
  {
    label: "Status pages",
    short: "Pages",
    items: [
      { to: "/status-pages", label: "Status pages", icon: Globe, keywords: "public subscribers badge" },
    ],
  },
  {
    label: "Settings",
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

export function isActive(item: NavItem, pathname: string): boolean {
  return pathname === item.to || (item.to !== "/" && pathname.startsWith(`${item.to}/`));
}
