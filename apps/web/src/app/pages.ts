/**
 * Every page as a lazy import, in one place, so that the router and the links that preload a page
 * on hover share the same chunk.
 */
export const pages = {
  landing: () => import('@/pages/landing/LandingPage'),
  tryMe: () => import('@/pages/tryme/TryMePage'),
  login: () => import('@/pages/auth/LoginPage'),
  register: () => import('@/pages/auth/RegisterPage'),
  overview: () => import('@/pages/overview/OverviewPage'),
  pullRequests: () => import('@/pages/pulls/PullRequestsPage'),
  pullRequest: () => import('@/pages/pulls/PullRequestPage'),
  projects: () => import('@/pages/projects/ProjectsPage'),
  project: () => import('@/pages/projects/ProjectPage'),
  releases: () => import('@/pages/releases/ReleasesPage'),
  analytics: () => import('@/pages/analytics/AnalyticsPage'),
  automations: () => import('@/pages/automations/AutomationsPage'),
  audit: () => import('@/pages/audit/AuditPage'),
  settings: () => import('@/pages/settings/SettingsPage'),
  notFound: () => import('./NotFound'),
} as const;

export type PageKey = keyof typeof pages;

/** Fetch a page's code ahead of a likely click. A failure is ignored: the click will retry. */
export function preloadPage(key: PageKey) {
  void pages[key]().catch(() => undefined);
}
