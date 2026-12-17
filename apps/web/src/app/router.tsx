import { createBrowserRouter, redirect, type RouteObject } from 'react-router';
import { startTour, TOUR_IDS, TOUR_START } from '@/tour/session';
import { LogoMark } from './Logo';
import { pages } from './pages';
import type { RouteHandle } from './pageTitle';
import RootLayout from './RootLayout';
import { RouteError } from './RouteError';
import { chooseSample } from './workspaceChoice';

/**
 * Routes. Everything except the root layout is lazy, so a visitor downloads the landing page or
 * the app, never both.
 *
 * Sign-in pages and /app share one pathless layout route (RootProviders), which keeps the auth
 * state mounted while moving between them. /app needs no account: it runs on the sample workspace.
 */

type PageModule = { default: React.ComponentType };

const page = (load: () => Promise<PageModule>) => async () => ({
  Component: (await load()).default,
});
const titled = (title: string): RouteHandle => ({ title });

const appRoutes: RouteObject[] = [
  { index: true, lazy: page(pages.overview) },
  {
    path: 'pull-requests',
    handle: titled('Pull requests'),
    children: [
      { index: true, lazy: page(pages.pullRequests) },
      { path: ':id', handle: titled('Pull request'), lazy: page(pages.pullRequest) },
    ],
  },
  {
    path: 'projects',
    handle: titled('Projects'),
    children: [
      { index: true, lazy: page(pages.projects) },
      { path: ':id', handle: titled('Project'), lazy: page(pages.project) },
    ],
  },
  { path: 'releases', handle: titled('Releases'), lazy: page(pages.releases) },
  { path: 'analytics', handle: titled('Analytics'), lazy: page(pages.analytics) },
  { path: 'automations', handle: titled('Automations'), lazy: page(pages.automations) },
  { path: 'audit', handle: titled('Audit log'), lazy: page(pages.audit) },
  { path: 'settings', handle: titled('Settings'), lazy: page(pages.settings) },
  { path: '*', handle: titled('Page not found'), lazy: page(pages.notFound) },
];

/**
 * /tryme/autopilot and the other tours are addresses, so that one link starts them. They run in the
 * sample, also for somebody who is signed in.
 */
function openTour(name: string | undefined) {
  const tour = TOUR_IDS.find((id) => id === name);
  if (!tour) return redirect('/tryme');
  chooseSample(true);
  startTour(tour);
  return redirect(TOUR_START[tour]);
}

export const routes: RouteObject[] = [
  {
    Component: RootLayout,
    ErrorBoundary: RouteError,
    HydrateFallback: FirstLoad,
    children: [
      { path: '/', lazy: page(pages.landing) },
      { path: 'tryme', handle: titled('Guided tour'), lazy: page(pages.tryMe) },
      { path: 'tryme/:tour', loader: ({ params }) => openTour(params.tour), element: null },
      {
        lazy: page(() => import('./RootProviders')),
        ErrorBoundary: RouteError,
        children: [
          { path: 'login', handle: titled('Sign in'), lazy: page(pages.login) },
          { path: 'register', handle: titled('Create an account'), lazy: page(pages.register) },
          {
            path: 'app',
            handle: titled('Overview'),
            lazy: page(() => import('./AppShell')),
            // The inner boundary keeps the navigation on screen when a single page fails.
            children: [{ ErrorBoundary: RouteError, children: appRoutes }],
          },
        ],
      },
      { path: '*', handle: titled('Page not found'), lazy: page(pages.notFound) },
    ],
  },
];

/** Shown once, while the first route's code downloads. */
function FirstLoad() {
  return (
    <div role="status" className="grid min-h-dvh place-items-center">
      <LogoMark className="size-9 animate-shimmer text-ink" />
      <span className="sr-only">Loading Bifröst</span>
    </div>
  );
}

export const createRouter = () => createBrowserRouter(routes);
