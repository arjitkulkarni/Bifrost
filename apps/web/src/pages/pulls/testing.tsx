import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { AuthProvider } from '@/app/auth';
import { findPull } from '@/data/actions/common';
import { getActingUser } from '@/data/actor';
import { buildReport } from '@/data/report';
import type { PullRequestReport } from '@/data/types';
import { workspace } from '@/data/workspace';
import { createQueryClient } from '@/lib/queryClient';
import OverviewPage from '../overview/OverviewPage';
import PullRequestPage from './PullRequestPage';
import PullRequestsPage from './PullRequestsPage';

/** Shared by the tests of the overview and the pull request pages. */

/** Opens a URL of the app on the sample workspace, with the pages these tests move between. */
export function visit(url: string) {
  const router = createMemoryRouter(
    [
      { path: '/app', Component: OverviewPage },
      { path: '/app/pull-requests', Component: PullRequestsPage },
      { path: '/app/pull-requests/:id', Component: PullRequestPage },
    ],
    { initialEntries: [url] },
  );
  render(
    <QueryClientProvider client={createQueryClient()}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { router, user: userEvent.setup() };
}

/** The reports of all open pull requests, by pull request number. */
export async function openReports(): Promise<Map<number, PullRequestReport>> {
  const state = await workspace.getState();
  const open = Object.values(state.pulls).filter((p) => p.githubState === 'open');
  const reports = await Promise.all(
    open.map((p) => buildReport(state, findPull(state, p.id), getActingUser())),
  );
  return new Map(reports.map((r) => [r.pullRequest.number, r]));
}
