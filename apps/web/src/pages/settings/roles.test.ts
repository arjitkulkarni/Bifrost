import { beforeAll, describe, expect, it } from 'vitest';
import type { MemberDTO, Role } from '@bifrost/shared';
import { createApiKey, createWebhook } from '@/data/actions/automations';
import type { Context } from '@/data/actions/common';
import { addMember, removeMember, updateOrganization } from '@/data/actions/organization';
import {
  createProject,
  recordOutcome,
  updateComponent,
  updatePolicy,
} from '@/data/actions/projects';
import { createApproval, setEvidenceOutcome } from '@/data/actions/reviews';
import { applyFix, rerunValidation } from '@/data/actions/runs';
import { SAMPLE_ACTOR } from '@/data/actor';
import { CANONICAL_PULL_REQUEST_ID as PULL } from '@/data/ids';
import type { WorkspaceState } from '@/data/types';
import { workspace } from '@/data/workspace';
import {
  LIVE_CAPABILITIES,
  rightsOver,
  ROLE_ORDER,
  roleAllows,
  rolesToGive,
  SAMPLE_CAPABILITIES,
} from './roles';

/**
 * The tables on the members tab are written by hand. These tests hold them against the code that
 * enforces them, so that neither can drift away from it.
 */

describe('the table of a real organisation', () => {
  const sources = import.meta.glob<string>(
    ['../../../../api/src/app.ts', '../../../../api/src/modules/**/*.ts'],
    { query: '?raw', import: 'default', eager: true },
  );
  const sourceOf = (path: string) => sources[`../../../../api/src/${path}`]!;

  /** "GET /projects/:id" with the lowest role that may call it, as the routers of the API say. */
  function routesOfTheApi(): Map<string, Role> {
    const bases = new Map<string, string>();
    for (const [, base, router] of sourceOf('app.ts').matchAll(
      /app\.use\('\/api\/v1(\/[\w-]+)',[^;]*?(\w+Router)\)/g,
    ))
      bases.set(router!, base!);
    for (const source of Object.values(sources))
      for (const [, parent, child] of source.matchAll(/(\w+Router)\.use\((\w+Routes)\)/g))
        bases.set(child!, bases.get(parent!)!);

    const routes = new Map<string, Role>();
    for (const source of Object.values(sources)) {
      for (const [, router, method, path, guard] of source.matchAll(
        /(\w+)\.(get|post|put|patch|delete)\(\s*['`]([^'`]+)['`],\s*(\w+(?:\([^)]*\))?)/g,
      )) {
        const base = bases.get(router!);
        if (!base) continue;
        // A guard that several routes share has a name of its own.
        const rule = guard!.includes('(')
          ? guard!
          : (new RegExp(`const ${guard} = (requireRole\\w*\\([^)]*\\))`).exec(source)?.[1] ?? '');
        const role = /requireRole(?:OrScope)?\('(\w+)'/.exec(rule)?.[1];
        if (role)
          routes.set(`${method!.toUpperCase()} ${base}${path === '/' ? '' : path}`, role as Role);
      }
    }
    return routes;
  }

  const ROUTES: Record<string, string[]> = {
    'See projects, pull requests, releases and analytics': [
      'GET /projects',
      'GET /projects/:id',
      'GET /projects/:id/graph',
      'GET /projects/:id/components',
      'GET /projects/:id/repositories',
      'GET /projects/:id/decision-inputs',
      'GET /pull-requests',
      'GET /pull-requests/:id',
      'GET /pull-requests/:id/evidence',
      'GET /pull-requests/:id/ai',
      'GET /releases',
      'GET /releases/:id',
      'GET /analytics/overview',
    ],
    'See members, connections and the organisation settings': [
      'GET /org',
      'GET /org/members',
      'GET /integrations',
    ],
    'Have a change analysed and run its checks again': [
      'POST /pull-requests/analyse',
      'POST /pull-requests/:id/rerun',
      'POST /pull-requests/:id/close',
      'GET /projects/:id/repositories/:repositoryId/candidates',
    ],
    'Read a repository again and rebuild the dependency graph': [
      'POST /projects/:id/repositories/:repositoryId/sync',
      'POST /projects/:id/graph/sync',
    ],
    'Have an explanation written again': ['POST /pull-requests/:id/ai/regenerate'],
    'Approve, block or request changes': ['POST /pull-requests/:id/approvals'],
    'Record how a release went': ['POST /releases/:id/outcome'],
    'Change projects, repositories, components and the risk policy': [
      'POST /projects',
      'PATCH /projects/:id',
      'POST /projects/:id/policy/preview',
      'POST /projects/:id/repositories',
      'DELETE /projects/:id/repositories/:repositoryId',
      'POST /projects/:id/components',
      'PATCH /projects/:id/components/:componentId',
      'DELETE /projects/:id/components/:componentId',
      'GET /integrations/local-repositories',
    ],
    'Change the organisation settings, GitHub and Vercel': [
      'PATCH /org',
      'PUT /integrations/github',
      'PUT /integrations/vercel',
      'DELETE /integrations/${provider}',
    ],
    'Add members, change their role and remove them': [
      'POST /org/members',
      'PATCH /org/members/:userId',
      'DELETE /org/members/:userId',
    ],
    'Manage webhooks and API keys': [
      'GET /automations/webhooks',
      'POST /automations/webhooks',
      'PATCH /automations/webhooks/:id',
      'DELETE /automations/webhooks/:id',
      'POST /automations/webhooks/:id/test',
      'GET /automations/webhooks/:id/deliveries',
      'GET /api-keys',
      'POST /api-keys',
      'DELETE /api-keys/:id',
    ],
    'Read the audit log and the state of background work': [
      'GET /audit',
      'GET /audit/verify',
      'GET /jobs/health',
      'POST /jobs/sweep',
    ],
    'Delete a project': ['DELETE /projects/:id'],
  };
  /** These depend on what is asked for, so the route lets more people in and the service decides. */
  const IN_THE_SERVICE = [
    'Approve against a Blocked or Incomplete decision',
    'Make someone an admin, change or remove an admin',
  ];

  it('names the role that the API asks for', () => {
    const enforced = routesOfTheApi();
    const said = Object.entries(ROUTES).flatMap(([label, routes]) => {
      const { from } = LIVE_CAPABILITIES.find((c) => c.label === label)!;
      return routes.map((route) => [route, from] as const);
    });
    // Both ways: no line without its route, and no route that is missing in the table.
    expect(Object.fromEntries(said)).toEqual(Object.fromEntries(enforced));
  });

  it('has no line that is not checked', () => {
    expect(LIVE_CAPABILITIES.map((c) => c.label).sort()).toEqual(
      [...Object.keys(ROUTES), ...IN_THE_SERVICE].sort(),
    );
  });

  it('agrees with the two rules that are no matter of the route', () => {
    expect(sourceOf('modules/pullRequests/approvals.ts')).toMatch(
      /'override_approve' && ROLE_RANK\[user\.role\] < ROLE_RANK\.admin/,
    );
    const members = sourceOf('modules/orgs/members.ts');
    for (const rule of [
      'Only the owner can make someone an admin.',
      'Only the owner can change the role of an admin.',
      'Only the owner can remove another admin.',
      'Nobody can change their own role.',
      'The owner cannot be removed.',
    ])
      expect(members).toContain(rule);
  });
});

describe('who may change whom', () => {
  const member = (role: Role, userId = 'somebody'): MemberDTO => ({
    userId,
    name: 'Somebody',
    email: 'somebody@example.com',
    role,
    joinedAt: '2026-12-01T00:00:00.000Z',
  });
  const as = (role: Role) => ({ ...SAMPLE_ACTOR, id: 'me', role });

  it('leaves the owner alone, and admins to the owner', () => {
    for (const actor of ROLE_ORDER)
      expect(rightsOver(member('owner'), as(actor))).toEqual({ change: false, leave: false });
    expect(rightsOver(member('admin'), as('admin')).change).toBe(false);
    expect(rightsOver(member('admin'), as('owner')).change).toBe(true);
    expect(rightsOver(member('reviewer'), as('admin')).change).toBe(true);
    expect(rightsOver(member('viewer'), as('reviewer')).change).toBe(false);
  });

  it('lets an admin leave but not change the own role', () => {
    expect(rightsOver(member('admin', 'me'), as('admin'))).toEqual({ change: false, leave: true });
    expect(rightsOver(member('viewer', 'me'), as('viewer'))).toEqual({
      change: false,
      leave: false,
    });
  });

  it('offers the admin role only to the owner, and the owner role to nobody', () => {
    const offered = (role: Role) => rolesToGive(as(role)).map((r) => r.value);
    expect(offered('owner')).toEqual(['admin', 'reviewer', 'developer', 'viewer']);
    expect(offered('admin')).toEqual(['reviewer', 'developer', 'viewer']);
  });
});

/** Runs the real action behind each line as every role. */
describe('the table of the sample workspace', () => {
  let s: WorkspaceState;
  beforeAll(async () => {
    await workspace.reset();
    s = await workspace.getState();
  });

  const review = (action: 'block' | 'override_approve') => (ctx: Context) =>
    createApproval(s, PULL, { action, headSha: s.pulls[PULL]!.headSha, comment: 'Reason' }, ctx);

  const ATTEMPTS: Record<string, Array<(ctx: Context) => unknown>> = {
    'Run validation again and push a prepared fix': [
      (ctx) => rerunValidation(s, PULL, ctx),
      (ctx) => applyFix(s, PULL, ctx),
    ],
    'Record the outcome of a release': [
      (ctx) => recordOutcome(s, { id: s.releases[0]!.id, outcome: 'healthy' }, ctx),
    ],
    'Approve, block or request changes': [review('block')],
    'Set the result of a check by hand': [
      (ctx) => {
        const { evidenceId } = s.pulls[PULL]!.evidence[0]!;
        return setEvidenceOutcome(s, PULL, { evidenceId, status: 'passed' }, ctx);
      },
    ],
    'Approve against a Blocked or Incomplete decision': [review('override_approve')],
    'Change the risk policy, projects and components': [
      (ctx) => {
        const [project] = s.projects;
        return updatePolicy(s, { projectId: project!.id, policy: project!.policy }, ctx);
      },
      (ctx) => createProject(s, { name: 'Another project' }, ctx),
      (ctx) => updateComponent(s, { id: s.components[0]!.id, patch: {} }, ctx),
    ],
    'Manage members, webhooks and API keys': [
      (ctx) => addMember(s, { email: 'new@example.com', role: 'viewer' }, ctx),
      (ctx) => removeMember(s, s.members.find((m) => m.role === 'viewer')!.userId, ctx),
      (ctx) =>
        createWebhook(
          s,
          { name: 'Hook', url: 'https://a.example', events: ['release.created'] },
          ctx,
        ),
      (ctx) => createApiKey(s, { name: 'Key', scopes: ['analytics:read'] }, ctx),
    ],
    'Change the organisation settings': [(ctx) => updateOrganization(s, { name: 'Renamed' }, ctx)],
  };

  const codeOf = (run: () => unknown) => {
    try {
      run();
      return 'done';
    } catch (error) {
      return (error as { code: string }).code;
    }
  };

  it.each(Object.keys(ATTEMPTS))('matches what the workspace enforces: %s', (label) => {
    const { from } = SAMPLE_CAPABILITIES.find((c) => c.label === label)!;
    for (const role of ROLE_ORDER) {
      const ctx: Context = { actor: { ...SAMPLE_ACTOR, role }, now: Date.now() };
      for (const attempt of ATTEMPTS[label]!) {
        expect(`${role}: ${codeOf(() => attempt(ctx))}`).toBe(
          `${role}: ${roleAllows(role, from) ? 'done' : 'forbidden'}`,
        );
      }
    }
  });

  it('covers every line that stands for a change', () => {
    const tested = new Set(Object.keys(ATTEMPTS));
    const untested = SAMPLE_CAPABILITIES.filter((c) => !tested.has(c.label)).map((c) => c.from);
    // Reading needs no check, and the owner line is about what others cannot do to an owner.
    expect(untested).toEqual(['viewer', 'owner'] satisfies Role[]);
  });
});
