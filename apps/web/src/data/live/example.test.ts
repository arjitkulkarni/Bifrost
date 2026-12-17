import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnalysisCandidateDTO, ProjectDTO, RepositoryDTO } from '@bifrost/shared';
import { fail, fakeApi, type FakeRequest } from '@/testing/live';
import { setUpExample, type ExampleStep } from './example';

const REPOSITORIES = [
  { fullName: 'acme/customer-api', localPath: '/demo/acme/customer-api' },
  { fullName: 'acme/customer-web', localPath: '/demo/acme/customer-web' },
];

/** An organisation without anything in it. Repositories are read as soon as they are asked for. */
function emptyOrganisation() {
  const projects: Partial<ProjectDTO>[] = [];
  const repositories: Partial<RepositoryDTO>[] = [];
  const analysed: string[] = [];
  const branches: Record<string, string[]> = {
    'acme/customer-api': ['member-since', 'rename-full-name'],
    'acme/customer-web': ['phone-number'],
  };
  const server = fakeApi({
    'GET /projects': () => projects,
    'POST /projects': ({ body }) => {
      projects.push({ id: 'p1', ...(body as object) });
      return projects[0];
    },
    'GET /projects/p1/repositories': () => repositories,
    'POST /projects/p1/repositories': ({ body }) => {
      const { fullName } = body as { fullName: string };
      const repository = { id: fullName.replace('/', '-'), fullName, lastSyncedAt: '2026-12-16' };
      repositories.push(repository);
      return repository;
    },
    'GET /projects/p1/repositories/:id/candidates': ({ params }) =>
      branches[params.id!.replace('-', '/')]!.map((headRef): Partial<AnalysisCandidateDTO> => ({
        headRef,
        title: `Change on ${headRef}`,
        pullRequestId: analysed.includes(headRef) ? 'known' : null,
      })),
    'POST /pull-requests/analyse': ({ body }) => {
      analysed.push((body as { headRef: string }).headRef);
      return { id: 'pr' };
    },
  });
  return { server, repositories, analysed };
}

describe('setting up the example', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** Runs to the end without waiting for the pauses between two looks. */
  const run = async (onStep?: (step: ExampleStep) => void) => {
    const done = setUpExample({ repositories: REPOSITORIES, onStep });
    const outcome = done.then(
      (value) => ({ value, error: null }),
      (error: Error) => ({ value: null, error }),
    );
    await vi.advanceTimersByTimeAsync(120_000);
    return outcome;
  };

  it('creates a project, connects both repositories and analyses every branch', async () => {
    const { server, analysed } = emptyOrganisation();
    const steps: ExampleStep[] = [];
    const { value } = await run((step) => steps.push(step));

    expect(value).toEqual({ projectId: 'p1' });
    expect(steps).toEqual(['project', 'repositories', 'reading', 'analysing']);
    expect(server.sent('POST /projects/p1/repositories').map((r) => r.body)).toEqual(
      REPOSITORIES.map((r) => ({ provider: 'local', ...r })),
    );
    expect(analysed).toEqual(['member-since', 'rename-full-name', 'phone-number']);
    expect(server.sent('POST /pull-requests/analyse')[2]!.body).toEqual({
      repositoryId: 'acme-customer-web',
      headRef: 'phone-number',
      title: 'Change on phone-number',
    });
    expect(server.unhandled).toEqual([]);
  });

  it('waits until the repositories were read before it analyses anything', async () => {
    const { server, repositories } = emptyOrganisation();
    let looks = 0;
    server.set({
      'GET /projects/p1/repositories': () => {
        const isReading = repositories.length === 2 && ++looks < 4;
        return repositories.map((r) => (isReading ? { ...r, lastSyncedAt: null } : r));
      },
    });
    const { value } = await run();
    expect(value).not.toBeNull();
    const paths = server.calls.map((c: FakeRequest) => c.path);
    expect(paths.lastIndexOf('/projects/p1/repositories')).toBeLessThan(
      paths.indexOf('/pull-requests/analyse'),
    );
    expect(looks).toBe(4);
  });

  it('goes on where it stopped when it is called again after a failure', async () => {
    const { server, analysed } = emptyOrganisation();
    server.set({
      'POST /pull-requests/analyse': ({ body }) => {
        const { headRef } = body as { headRef: string };
        if (headRef === 'rename-full-name') return fail(503, 'unavailable', 'Try again shortly.');
        analysed.push(headRef);
        return { id: 'pr' };
      },
    });
    expect((await run()).error?.message).toBe('Try again shortly.');
    expect(analysed).toEqual(['member-since']);

    server.set({
      'POST /pull-requests/analyse': ({ body }) => {
        analysed.push((body as { headRef: string }).headRef);
        return { id: 'pr' };
      },
    });
    expect((await run()).value).toEqual({ projectId: 'p1' });
    expect(analysed).toEqual(['member-since', 'rename-full-name', 'phone-number']);
    expect(server.sent('POST /projects')).toHaveLength(1);
    expect(server.sent('POST /projects/p1/repositories')).toHaveLength(2);
  });

  it('says which repository could not be read, and why', async () => {
    const { server, repositories } = emptyOrganisation();
    server.set({
      'GET /projects/p1/repositories': () =>
        repositories.map((r, i) =>
          i === 1 ? { ...r, lastSyncedAt: null, syncError: 'The folder is gone.' } : r,
        ),
    });
    expect((await run()).error?.message).toBe('acme/customer-web: The folder is gone.');
    expect(server.sent('POST /pull-requests/analyse')).toHaveLength(0);
  });

  it('reads a repository again that could not be read the first time', async () => {
    const { server, repositories, analysed } = emptyOrganisation();
    let isRepaired = false;
    let asked = 0;
    server.set({
      'GET /projects/p1/repositories': () =>
        repositories.map((r, i) =>
          i === 1 && !(isRepaired && asked > 0)
            ? { ...r, lastSyncedAt: null, syncError: 'The folder is gone.' }
            : r,
        ),
      'GET /projects/p1/graph': { generatedAt: '2026-12-16' },
      'POST /projects/p1/repositories/:id/sync': () => {
        asked += 1;
        return null;
      },
    });
    expect((await run()).error?.message).toContain('The folder is gone.');
    expect(asked).toBe(0);

    isRepaired = true;
    expect((await run()).value).toEqual({ projectId: 'p1' });
    expect(asked).toBe(1);
    expect(analysed).toHaveLength(3);
  });

  it('does not wait for ever', async () => {
    const { server, repositories } = emptyOrganisation();
    server.set({
      'GET /projects/p1/repositories': () =>
        repositories.map((r) => ({ ...r, lastSyncedAt: null })),
    });
    expect((await run()).error?.message).toContain('takes longer than expected');
  });
});
