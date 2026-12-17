import type { ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router';
import { Toaster } from 'sonner';
import { vi } from 'vitest';
import type { MeDTO, Role } from '@bifrost/shared';
import { AuthProvider } from '@/app/auth';
import { WorkspaceViewProvider, type LiveView } from '@/data/view';
import { API_BASE, CSRF_COOKIE, setActiveOrganization } from '@/lib/api';
import { createQueryClient } from '@/lib/queryClient';

/** For tests of the live workspace: a stand-in for the API, and a page rendered as if signed in. */

// ── the API ──

export interface FakeRequest {
  method: string;
  /** Without the /api/v1 prefix and the query string. */
  path: string;
  /** Values of the ":name" parts of the route. */
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  headers: Record<string, string>;
}

/** A value that is sent as JSON, an ApiFailure, or a function that returns either. */
export type Answer = object | null | ((request: FakeRequest) => unknown);

class ApiFailure {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {}
}

/** An error the way the API sends it. Validation details: [{ path: 'a.b', message }]. */
export const fail = (status: number, code: string, message: string, details?: unknown) =>
  new ApiFailure(status, { error: { code, message, details, requestId: 'req-test' } });

/** The answer of a server that cannot be reached. */
export const UNREACHABLE = new ApiFailure(0, null);

/** Answers with 204. */
export const NOTHING = null;

const toPattern = (path: string) =>
  new RegExp(`^${path.replace(/:(\w+)/g, (_, name: string) => `(?<${name}>[^/]+)`)}$`);

/**
 * Replaces fetch. Routes look like 'GET /projects/:id'; the first one that fits answers. A request
 * without a route gets a 404 and is listed in `unhandled`, so a test can insist on there being none.
 */
export function fakeApi(routes: Record<string, Answer> = {}) {
  const table = new Map<string, Answer>(Object.entries(routes));
  const calls: FakeRequest[] = [];
  const unhandled: string[] = [];

  const answer = (request: FakeRequest): unknown => {
    for (const [route, value] of table) {
      const [method, path] = route.split(' ') as [string, string];
      const match = method === request.method && toPattern(path).exec(request.path);
      if (!match) continue;
      request.params = { ...match.groups };
      return typeof value === 'function' ? value(request) : value;
    }
    unhandled.push(`${request.method} ${request.path}`);
    return fail(404, 'not_found', `The test has no answer for ${request.method} ${request.path}`);
  };

  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, window.location.origin);
    const request: FakeRequest = {
      method: init.method ?? 'GET',
      path: url.pathname.slice(API_BASE.length),
      params: {},
      query: url.searchParams,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      headers: { ...(init.headers as Record<string, string>) },
    };
    calls.push(request);
    const result = await answer(request);
    if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (result === UNREACHABLE) throw new TypeError('Failed to fetch');
    if (result === null || result === undefined) return new Response(null, { status: 204 });
    const failed = result instanceof ApiFailure;
    return new Response(JSON.stringify(failed ? result.body : result), {
      status: failed ? result.status : 200,
      headers: { 'content-type': 'application/json' },
    });
  });

  return {
    calls,
    unhandled,
    /** Adds routes or replaces answers while a test runs, for example after something was saved. */
    set: (more: Record<string, Answer>) => {
      for (const [route, value] of Object.entries(more)) table.set(route, value);
    },
    /** The requests that a route got, for example sent('POST /projects')[0].body. */
    sent: (route: string) => {
      const [method, path] = route.split(' ') as [string, string];
      return calls.filter((c) => c.method === method && toPattern(path).test(c.path));
    },
  };
}

/** What the API says about a page of a list. */
export const pageOf = <T,>(items: T[], { page = 1, pageSize = 20, total = items.length } = {}) => ({
  items,
  page,
  pageSize,
  total,
  totalPages: Math.max(1, Math.ceil(total / pageSize)),
});

// ── somebody who is signed in ──

export const ME: MeDTO = {
  user: {
    id: 'a0000000000000000000001a',
    name: 'Ada Lindqvist',
    email: 'ada@example.com',
    createdAt: '2026-12-01T09:00:00.000Z',
  },
  memberships: [
    {
      organizationId: 'b0000000000000000000001b',
      organizationName: 'Northwind',
      organizationSlug: 'northwind',
      role: 'owner',
    },
  ],
  activeOrganizationId: 'b0000000000000000000001b',
  role: 'owner',
  csrfToken: 'csrf-token-0123456789',
};

/** The same person with another role in the organisation. */
export const meAs = (role: Role): MeDTO => ({
  ...ME,
  role,
  memberships: ME.memberships.map((m) => ({ ...m, role })),
});

export const viewOf = (me: MeDTO = ME): LiveView => ({
  kind: 'live',
  organizationId: me.activeOrganizationId,
  organizationName: me.memberships.find((m) => m.organizationId === me.activeOrganizationId)!
    .organizationName,
  actor: { id: me.user.id, name: me.user.name, email: me.user.email, role: me.role, sample: false },
});

/** The readable cookie that comes with a session. Pass null to take it away. */
export const setSessionCookie = (token: string | null = ME.csrfToken) => {
  document.cookie = `${CSRF_COOKIE}=${token ?? ''}; path=/${token === null ? '; max-age=0' : ''}`;
};

/**
 * Renders pages on the live workspace, without the shell around them:
 *   const { user, router } = renderLive([{ path: '/app/projects', Component: ProjectsPage }], '/app/projects')
 * Call fakeApi() first. It has to answer 'GET /auth/me' only when a page uses useAuth.
 */
export function renderLive(routes: RouteObject[], url: string, { me = ME } = {}) {
  setSessionCookie(me.csrfToken);
  setActiveOrganization(me.activeOrganizationId);
  const client = createQueryClient();
  const router = createMemoryRouter(routes, { initialEntries: [url] });
  const wrap = (children: ReactNode) => (
    <QueryClientProvider client={client}>
      <AuthProvider>
        <WorkspaceViewProvider view={viewOf(me)}>{children}</WorkspaceViewProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
  render(
    wrap(
      <>
        <RouterProvider router={router} />
        <Toaster />
      </>,
    ),
  );
  return { user: userEvent.setup(), router, client };
}
