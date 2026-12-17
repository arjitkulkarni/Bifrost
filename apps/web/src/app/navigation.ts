import {
  Boxes,
  ChartNoAxesColumn,
  GitPullRequest,
  LayoutDashboard,
  Link2,
  Settings2,
  Tag,
  Webhook,
  type LucideIcon,
} from 'lucide-react';
import type { PageKey } from './pages';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Page to preload when the pointer reaches the link. */
  page: PageKey;
  /** Match the exact path only (the overview is a prefix of every other path). */
  end?: boolean;
  /** Extra words the command palette matches. */
  keywords: string;
}

/** The rail's two groups: the work itself, then running the workspace. */
export const NAV_GROUPS: ReadonlyArray<{ label: string; items: readonly NavItem[] }> = [
  {
    label: 'Assurance',
    items: [
      {
        to: '/app',
        label: 'Overview',
        icon: LayoutDashboard,
        page: 'overview',
        end: true,
        keywords: 'home dashboard start',
      },
      {
        to: '/app/pull-requests',
        label: 'Pull requests',
        icon: GitPullRequest,
        page: 'pullRequests',
        keywords: 'prs changes decisions evidence',
      },
      {
        to: '/app/projects',
        label: 'Projects',
        icon: Boxes,
        page: 'projects',
        keywords: 'repositories components graph policy',
      },
      {
        to: '/app/releases',
        label: 'Releases',
        icon: Tag,
        page: 'releases',
        keywords: 'deployments outcomes incidents',
      },
      {
        to: '/app/analytics',
        label: 'Analytics',
        icon: ChartNoAxesColumn,
        page: 'analytics',
        keywords: 'metrics trends calibration charts',
      },
    ],
  },
  {
    label: 'Workspace',
    items: [
      {
        to: '/app/automations',
        label: 'Automations',
        icon: Webhook,
        page: 'automations',
        keywords: 'webhooks n8n api keys events',
      },
      {
        to: '/app/audit',
        label: 'Audit log',
        icon: Link2,
        page: 'audit',
        keywords: 'history hash chain verify',
      },
      {
        to: '/app/settings',
        label: 'Settings',
        icon: Settings2,
        page: 'settings',
        keywords: 'organisation members account',
      },
    ],
  },
];

export const NAV_ITEMS: readonly NavItem[] = NAV_GROUPS.flatMap((group) => group.items);
