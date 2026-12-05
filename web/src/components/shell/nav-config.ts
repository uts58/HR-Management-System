import {
  BotIcon,
  BriefcaseBusinessIcon,
  Building2Icon,
  CalendarCheckIcon,
  CalendarClockIcon,
  CalendarPlusIcon,
  ClipboardListIcon,
  FileSpreadsheetIcon,
  HistoryIcon,
  LayoutDashboardIcon,
  MegaphoneIcon,
  ScrollTextIcon,
  StarIcon,
  UserPlusIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";

import type { Role } from "@/contracts";

export interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  match?: string[];
}

export interface NavGroup {
  label: string | null;
  items: NavItem[];
  /** Shown only when the MCP env gate is on (ADR-0010). */
  requiresMcp?: boolean;
}

/** Features that hide nav entries when off; read on the server per request. */
export interface NavFeatures {
  mcp: boolean;
}

const dashboard: NavGroup = {
  label: null,
  items: [
    { label: "Dashboard", href: "/dashboard", icon: LayoutDashboardIcon },
  ],
};

export const NAV_BY_ROLE: Record<Role, NavGroup[]> = {
  HR_ADMIN: [
    dashboard,
    {
      label: "Employees",
      items: [
        {
          label: "Manage employees",
          href: "/employees",
          icon: UsersIcon,
          match: ["/employees/"],
        },
        { label: "Add employee", href: "/employees/new", icon: UserPlusIcon },
        { label: "Departments", href: "/org/departments", icon: Building2Icon },
        {
          label: "Positions",
          href: "/org/positions",
          icon: BriefcaseBusinessIcon,
        },
        {
          label: "Import and export",
          href: "/data",
          icon: FileSpreadsheetIcon,
        },
      ],
    },
    {
      label: "Notices",
      items: [
        { label: "Manage notices", href: "/notices", icon: MegaphoneIcon },
      ],
    },
    {
      label: "Leave",
      items: [
        {
          label: "Pending requests",
          href: "/leave/requests",
          icon: CalendarClockIcon,
        },
        { label: "All leave", href: "/leave/all", icon: CalendarCheckIcon },
        {
          label: "Apply for leave",
          href: "/leave/apply",
          icon: CalendarPlusIcon,
        },
        { label: "My leave", href: "/leave/history", icon: HistoryIcon },
      ],
    },
    {
      label: "Appraisals",
      items: [
        { label: "Manage appraisals", href: "/appraisals", icon: StarIcon },
        {
          label: "Add appraisal",
          href: "/appraisals/new",
          icon: ClipboardListIcon,
        },
      ],
    },
    {
      label: "Settings",
      requiresMcp: true,
      items: [
        {
          label: "AI assistant access",
          href: "/settings/ai-access",
          icon: BotIcon,
        },
      ],
    },
    {
      label: "Administration",
      items: [{ label: "Audit log", href: "/audit", icon: ScrollTextIcon }],
    },
  ],
  EMPLOYEE: [
    dashboard,
    {
      label: "Leave",
      items: [
        {
          label: "Apply for leave",
          href: "/leave/apply",
          icon: CalendarPlusIcon,
        },
        { label: "Leave history", href: "/leave/history", icon: HistoryIcon },
      ],
    },
  ],
};

export function navGroupsFor(role: Role, features: NavFeatures): NavGroup[] {
  return NAV_BY_ROLE[role].filter((g) => !g.requiresMcp || features.mcp);
}

export function isActive(item: NavItem, pathname: string, all: NavItem[]) {
  if (pathname === item.href) return true;
  if (all.some((other) => other !== item && other.href === pathname)) {
    return false;
  }
  return item.match?.some((prefix) => pathname.startsWith(prefix)) ?? false;
}
