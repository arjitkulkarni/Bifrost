import { describe, expect, it } from 'vitest';
import { createGitHubGatewayWith } from '../src/providers/github/gateway';
import { TOKEN, json, stubFetch, type Routes } from './source.stubFetch';

/** What the gateway writes to GitHub, and how it finds the run it has started. No network. */

const API = '/repos/acme/customer-api';
const SHA = 'a'.repeat(40);

const gateway = (routes: Routes) => {
  const stub = stubFetch(routes);
  const github = createGitHubGatewayWith(TOKEN, {
    fetch: stub.fetch,
    sleep: async () => undefined,
  });
  return { github, ...stub };
};

describe('GitHub gateway: the comment on a pull request', () => {
  const MARKER = '<!-- bifrost:readiness:0123 -->';
  const LIST = `${API}/issues/7/comments`;
  const comment = (id: number, body: string) => ({ id, body });
  /** One page of the conversation, with the link to the next one. */
  const page = (comments: object[], next?: number) =>
    json(
      comments,
      200,
      next ? { link: `<https://api.github.com${LIST}?per_page=100&page=${next}>; rel="next"` } : {},
    );
  const write = (routes: Routes, body = 'READY') => {
    const { github, ...rest } = gateway(routes);
    const result = github.upsertPullRequestComment('acme', 'customer-api', 7, MARKER, body);
    return { result, ...rest };
  };

  it('is added when there is none', async () => {
    const { result, calls } = write({
      [`GET ${LIST}`]: page([comment(1, 'Looks good'), comment(2, '')]),
      [`POST ${LIST}`]: json({ id: 3 }, 201),
    });
    expect(await result).toEqual({ commentId: 3 });
    expect(JSON.parse(calls.at(-1)!.body!)).toEqual({ body: `${MARKER}\nREADY` });
  });

  it('is updated in place, however far down the conversation it is', async () => {
    const { result, calls, routes } = write(
      {
        [`GET ${LIST}?per_page=100`]: page([comment(1, 'Looks good')], 2),
        [`GET ${LIST}?per_page=100&page=2`]: page([comment(205, `${MARKER}\nBLOCKED`)], 3),
        [`PATCH ${API}/issues/comments/205`]: json({ id: 205 }),
      },
      `${MARKER}\nREADY`,
    );
    expect(await result).toEqual({ commentId: 205 });
    expect(routes()).toEqual([
      `GET ${LIST}?per_page=100`,
      `GET ${LIST}?per_page=100&page=2`,
      `PATCH ${API}/issues/comments/205`,
    ]);
    expect(JSON.parse(calls.at(-1)!.body!)).toEqual({ body: `${MARKER}\nREADY` });
  });

  it('is not added again and again to a conversation that is too long to search', async () => {
    const { result, routes } = write({ [`GET ${LIST}`]: page([comment(1, 'Looks good')], 2) });
    await expect(result).rejects.toMatchObject({
      status: 422,
      message: expect.stringContaining('acme/customer-api#7 has more than 3000 comments'),
    });
    expect(routes().every((route) => route.startsWith('GET '))).toBe(true);
  });

  it('is not added when the conversation cannot be read', async () => {
    const { result, routes } = write({
      [`GET ${LIST}`]: json({ message: `Bad token ${TOKEN}` }, 403),
    });
    const error = await result.then(
      () => null,
      (err: Error) => err,
    );
    expect(error).toMatchObject({ code: 'upstream_error', details: { status: 403 } });
    expect(error!.message).not.toContain(TOKEN);
    expect(routes()).toEqual([`GET ${LIST}?per_page=100`]);
  });
});

describe('GitHub gateway: commit statuses', () => {
  const set = async (description: string, targetUrl?: string) => {
    const { github, calls } = gateway({ [`POST ${API}/statuses/${SHA}`]: json({ id: 1 }, 201) });
    await github.setCommitStatus('acme', 'customer-api', SHA, {
      state: 'failure',
      context: 'bifrost/readiness',
      description,
      targetUrl,
    });
    return JSON.parse(calls[0]!.body!) as Record<string, unknown>;
  };

  it('are set with a link to the report', async () => {
    const url = 'https://bifrost.example.com/app/pull-requests/1';
    expect(await set('BLOCKED', url)).toEqual({
      state: 'failure',
      context: 'bifrost/readiness',
      description: 'BLOCKED',
      target_url: url,
    });
  });

  it('have a description that is as long as GitHub accepts', async () => {
    const { description, ...rest } = await set('x'.repeat(200));
    expect(description).toBe(`${'x'.repeat(139)}…`);
    expect(rest).not.toHaveProperty('target_url');
  });
});

describe('GitHub gateway: workflow runs', () => {
  const LIST = `${API}/actions/workflows/bifrost-validate.yml/runs`;
  const run = (id: number, displayTitle: string, createdAt: string) => ({
    id,
    name: 'Bifröst validation',
    display_title: displayTitle,
    status: 'completed',
    conclusion: 'success',
    head_sha: SHA,
    html_url: `https://github.com/acme/customer-api/actions/runs/${id}`,
    created_at: createdAt,
    path: '.github/workflows/bifrost-validate.yml',
  });
  const find = (runs: object[]) => {
    const { github, routes } = gateway({ [`GET ${LIST}`]: json({ workflow_runs: runs }) });
    const result = github.findWorkflowRun(
      'acme',
      'customer-api',
      'bifrost-validate.yml',
      'bifrost-42',
    );
    return { result, routes };
  };

  it('are started with the id they can be found by', async () => {
    const path = `${API}/actions/workflows/bifrost-validate.yml/dispatches`;
    const { github, calls } = gateway({
      [`POST ${path}`]: () => new Response(null, { status: 204 }),
    });
    const inputs = { request: '{}', correlationId: 'bifrost-42' };
    await github.dispatchWorkflow('acme', 'customer-api', 'bifrost-validate.yml', 'main', inputs);
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]!.body!)).toEqual({ ref: 'main', inputs });
  });

  it('are found by it, the newest one first', async () => {
    const { result, routes } = find([
      run(1, 'Bifröst validation bifrost-42', '2026-01-01T10:00:00Z'),
      run(2, 'Bifröst validation bifrost-7', '2026-01-01T12:00:00Z'),
      run(3, 'Bifröst validation bifrost-42', '2026-01-01T11:00:00Z'),
    ]);
    expect(await result).toEqual({
      id: 3,
      name: 'Bifröst validation',
      displayTitle: 'Bifröst validation bifrost-42',
      status: 'completed',
      conclusion: 'success',
      headSha: SHA,
      htmlUrl: 'https://github.com/acme/customer-api/actions/runs/3',
      createdAt: '2026-01-01T11:00:00Z',
    });
    expect(routes()[0]).toContain('event=workflow_dispatch');
  });

  it('are null as long as GitHub does not list them', async () => {
    expect(await find([]).result).toBeNull();
    const other = run(2, 'Bifröst validation bifrost-7', '2026-01-01T12:00:00Z');
    expect(await find([other]).result).toBeNull();
  });
});

describe('GitHub gateway: the account and the repository', () => {
  it('reads whose token it is', async () => {
    const { github, calls } = gateway({ 'GET /user': json({ login: 'octo', id: 42, plan: {} }) });
    expect(await github.getAuthenticatedUser()).toEqual({ login: 'octo', id: 42 });
    expect(calls[0]).toMatchObject({ host: 'api.github.com', authorization: `token ${TOKEN}` });
  });

  it.each([
    [{ admin: true, push: true, pull: true }, true],
    [{ admin: false, push: true, pull: true }, false],
    // GitHub leaves it out for some tokens.
    [undefined, false],
  ])('reads what the account may do with a repository: %j', async (permissions, canAdmin) => {
    const { github } = gateway({
      [`GET ${API}`]: json({
        id: 9,
        full_name: 'acme/customer-api',
        default_branch: 'develop',
        html_url: 'https://github.com/acme/customer-api',
        private: true,
        permissions,
      }),
    });
    expect(await github.getRepository('acme', 'customer-api')).toEqual({
      id: 9,
      fullName: 'acme/customer-api',
      defaultBranch: 'develop',
      htmlUrl: 'https://github.com/acme/customer-api',
      private: true,
      canAdmin,
    });
  });
});
