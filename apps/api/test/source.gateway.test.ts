import { describe, expect, it } from 'vitest';
import { createGitHubGatewayWith } from '../src/providers/github/gateway';
import { TOKEN, brokenBody, json, stubFetch, type Routes } from './source.stubFetch';

/** The real Octokit against a replaced fetch: nothing here reaches the network. */

const BASE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const FORK = 'c'.repeat(40);
const API = '/repos/acme/customer-api';

describe('GitHub gateway: pull requests', () => {
  const raw = (over: Record<string, unknown> = {}) => ({
    number: 7,
    title: 'Rename name to fullName',
    body: null,
    user: { login: 'ada' },
    html_url: 'https://github.com/acme/customer-api/pull/7',
    state: 'open',
    draft: false,
    base: { ref: 'main', sha: BASE, repo: { full_name: 'acme/customer-api' } },
    head: { ref: 'feature/rename', sha: HEAD, repo: { full_name: 'acme/customer-api' } },
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-02T00:00:00Z',
    closed_at: null,
    merged_at: null,
    merge_commit_sha: FORK,
    ...over,
  });
  const gateway = (routes: Routes) => {
    const stub = stubFetch(routes);
    return {
      github: createGitHubGatewayWith(TOKEN, { fetch: stub.fetch, sleep: async () => undefined }),
      ...stub,
    };
  };

  it('reads an open pull request and ignores the temporary test merge', async () => {
    const { github } = gateway({ [`GET ${API}/pulls/7`]: json(raw()) });
    expect(await github.getPullRequest('acme', 'customer-api', 7)).toEqual({
      number: 7,
      title: 'Rename name to fullName',
      body: '',
      author: 'ada',
      htmlUrl: 'https://github.com/acme/customer-api/pull/7',
      state: 'open',
      draft: false,
      baseBranch: 'main',
      baseSha: BASE,
      headBranch: 'feature/rename',
      headSha: HEAD,
      fromFork: false,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-02T00:00:00Z',
      closedAt: null,
      mergedAt: null,
      mergeSha: null,
    });
  });

  it('tells merged from closed', async () => {
    const at = '2026-01-03T00:00:00Z';
    const { github } = gateway({
      [`GET ${API}/pulls/7`]: json(raw({ state: 'closed', closed_at: at, merged_at: at })),
      [`GET ${API}/pulls/8`]: json(raw({ number: 8, state: 'closed', closed_at: at })),
    });
    expect(await github.getPullRequest('acme', 'customer-api', 7)).toMatchObject({
      state: 'merged',
      mergeSha: FORK,
      mergedAt: at,
    });
    expect(await github.getPullRequest('acme', 'customer-api', 8)).toMatchObject({
      state: 'closed',
      mergeSha: null,
      mergedAt: null,
    });
  });

  it('recognises forks, also deleted ones, and accounts that no longer exist', async () => {
    const head = { ref: 'patch-1', sha: HEAD };
    const { github } = gateway({
      [`GET ${API}/pulls/1`]: json(
        raw({ head: { ...head, repo: { full_name: 'eve/customer-api' } } }),
      ),
      [`GET ${API}/pulls/2`]: json(raw({ head: { ...head, repo: null }, user: null, draft: true })),
    });
    expect((await github.getPullRequest('acme', 'customer-api', 1))!.fromFork).toBe(true);
    expect(await github.getPullRequest('acme', 'customer-api', 2)).toMatchObject({
      fromFork: true,
      author: 'unknown',
      draft: true,
    });
  });

  it('answers null for a number that does not exist, and reports other failures', async () => {
    const { github } = gateway({
      [`GET ${API}/pulls/9`]: json({ message: `Forbidden ${TOKEN}` }, 403),
    });
    expect(await github.getPullRequest('acme', 'customer-api', 404)).toBeNull();
    const error = await github.getPullRequest('acme', 'customer-api', 9).catch((err) => err);
    expect(error).toMatchObject({ status: 502, details: { status: 403 } });
    expect(error.message).toContain('get pull request acme/customer-api#9');
    expect(error.message).not.toContain(TOKEN);
  });

  it('lists open pull requests, most recently updated first', async () => {
    const { github, routes } = gateway({ [`GET ${API}/pulls`]: json([raw({ number: 9 }), raw()]) });
    const list = await github.listOpenPullRequests('acme', 'customer-api');
    expect(list.map((pr) => pr.number)).toEqual([9, 7]);
    const query = new URLSearchParams(routes()[0]!.split('?')[1]);
    expect(Object.fromEntries(query)).toEqual({
      state: 'open',
      sort: 'updated',
      direction: 'desc',
      per_page: '100',
    });
  });

  it('fails when the list cannot be read', async () => {
    const { github } = gateway({});
    await expect(github.listOpenPullRequests('acme', 'customer-api')).rejects.toMatchObject({
      status: 502,
      details: { status: 404 },
    });
  });
});

describe('GitHub gateway: webhooks', () => {
  const url = 'https://api.example.test/api/v1/webhooks/github?repository=1';
  const input = { url, secret: 'webhook-secret', events: ['push', 'pull_request'] };
  const hook = (id: number, address: string) => ({ id, config: { url: address } });
  const existing = json([hook(5, 'https://elsewhere.example.test'), hook(6, url)]);
  const create = `POST ${API}/hooks`;
  const list = `GET ${API}/hooks`;

  const install = (routes: Routes) => {
    const stub = stubFetch(routes);
    const options = { fetch: stub.fetch, sleep: async () => undefined };
    const github = createGitHubGatewayWith(TOKEN, options);
    return { result: github.createWebhook('acme', 'customer-api', input), ...stub };
  };

  it('installs one', async () => {
    const { result, routes } = install({ [create]: json({ id: 4 }, 201) });
    expect(await result).toEqual({ hookId: 4 });
    expect(routes()).toEqual([create]);
  });

  it('finds the one it created when the answer got lost', async () => {
    const refused = json({ message: 'Validation Failed: Hook already exists' }, 422);
    const repeated = install({
      [create]: [json({ message: 'Bad gateway' }, 502), refused],
      [list]: existing,
    });
    expect(await repeated.result).toEqual({ hookId: 6 });
    const aborted = install({
      [create]: () => Promise.reject(new DOMException('timed out', 'TimeoutError')),
      [list]: existing,
    });
    expect(await aborted.result).toEqual({ hookId: 6 });
  });

  it('reports a refusal without the secret or the token', async () => {
    const forbidden = install({ [create]: json({ message: 'Not Found' }, 404), [list]: existing });
    await expect(forbidden.result).rejects.toMatchObject({ details: { status: 404 } });
    expect(forbidden.routes()).toEqual([create]);

    const invalid = install({
      [create]: json({ message: 'url is not reachable' }, 422),
      [list]: json([hook(5, 'https://elsewhere.example.test')]),
    });
    const error = await invalid.result.then(
      () => new Error('installed'),
      (err: Error) => err,
    );
    expect(error.message).toContain('url is not reachable');
    expect(JSON.stringify(error) + error.message).not.toMatch(/webhook-secret|ghp_/);
  });

  it('takes a webhook that is gone for removed', async () => {
    const stub = stubFetch({ [`DELETE ${API}/hooks/8`]: json({ message: 'boom' }, 500) });
    const github = createGitHubGatewayWith(TOKEN, { fetch: stub.fetch, maxRetries: 0 });
    await expect(github.deleteWebhook('acme', 'customer-api', 7)).resolves.toBeUndefined();
    await expect(github.deleteWebhook('acme', 'customer-api', 8)).rejects.toMatchObject({
      status: 502,
    });
  });
});

describe('GitHub gateway: results of a workflow run', () => {
  const MB = 1024 * 1024;
  const list = `GET ${API}/actions/runs/5/artifacts`;
  const download = (id: number) => `GET ${API}/actions/artifacts/${id}/zip`;
  const artifact = (id: number, over: Record<string, unknown> = {}) => ({
    id,
    name: 'bifrost-results',
    size_in_bytes: 900,
    expired: false,
    ...over,
  });
  const zip =
    (body: ConstructorParameters<typeof Response>[0] = 'PK-content') =>
    () =>
      new Response(body, { headers: { 'content-type': 'application/zip' } });
  const read = (routes: Routes) => {
    const stub = stubFetch(routes);
    const options = { fetch: stub.fetch, sleep: async () => undefined };
    const github = createGitHubGatewayWith(TOKEN, options);
    return {
      result: github.downloadRunArtifact('acme', 'customer-api', 5, 'bifrost-results'),
      ...stub,
    };
  };
  const text = (bytes: Uint8Array | null) => (bytes ? Buffer.from(bytes).toString() : null);

  it('downloads the newest one of that name', async () => {
    const others = [artifact(9, { name: 'bifrost-results-old' }), artifact(8, { expired: true })];
    const { result, calls } = read({
      [list]: json({ artifacts: [artifact(6), artifact(7), ...others] }),
      [download(7)]: zip(),
    });
    expect(text(await result)).toBe('PK-content');
    expect(calls).toHaveLength(2);
  });

  it('answers null when there is none, or when it has expired', async () => {
    const missing = read({ [list]: json({ artifacts: [artifact(8, { expired: true })] }) });
    expect(await missing.result).toBeNull();
    const expired = read({
      [list]: json({ artifacts: [artifact(7)] }),
      [download(7)]: json({ message: 'Artifact has expired' }, 410),
    });
    expect(await expired.result).toBeNull();
  });

  it('refuses one that is far too large before it is downloaded', async () => {
    const { result, routes } = read({
      [list]: json({ artifacts: [artifact(7, { size_in_bytes: 3000 * MB })] }),
      [download(7)]: zip(),
    });
    await expect(result).rejects.toMatchObject({
      status: 422,
      message:
        'Artifact bifrost-results of workflow run 5 is too large: its archive has more than 20 MB',
    });
    expect(routes()).toHaveLength(1);
  });

  it('stops the download when the size was not true', async () => {
    let sent = 0;
    const endless = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            sent += MB;
            controller.enqueue(new Uint8Array(MB));
          },
        }),
      );
    const { result } = read({
      [list]: json({ artifacts: [artifact(7)] }),
      [download(7)]: endless,
    });
    await expect(result).rejects.toMatchObject({ status: 422 });
    expect(sent).toBeLessThan(25 * MB);
  });

  it('does not take a download that breaks off for the results', async () => {
    const { result } = read({
      [list]: json({ artifacts: [artifact(7)] }),
      [download(7)]: () => zip(brokenBody('PK'))(),
    });
    await expect(result).rejects.toMatchObject({ status: 502, code: 'upstream_error' });
  });

  it('follows a redirect that fetch has not followed, without the token', async () => {
    const storage = 'https://storage.example.test/signed?key=1';
    const { result, calls } = read({
      [list]: json({ artifacts: [artifact(7)] }),
      [download(7)]: () => new Response(null, { status: 302, headers: { location: storage } }),
      'GET /signed': zip(),
    });
    expect(text(await result)).toBe('PK-content');
    expect(calls.map((call) => [call.host, call.authorization])).toEqual([
      ['api.github.com', `token ${TOKEN}`],
      ['api.github.com', `token ${TOKEN}`],
      ['storage.example.test', null],
    ]);
    const gone = read({
      [list]: json({ artifacts: [artifact(7)] }),
      [download(7)]: () => new Response(null, { status: 302, headers: { location: storage } }),
      'GET /signed': () => new Response('expired', { status: 403 }),
    });
    await expect(gone.result).rejects.toMatchObject({ status: 502, details: { status: 403 } });
  });
});

describe('GitHub gateway: answers that break off', () => {
  const headers = { 'content-type': 'application/json; charset=utf-8' };

  it('are failures and not answers without content', async () => {
    const { fetch } = stubFetch({
      [`GET ${API}/actions/runs/5`]: () => new Response(brokenBody('{"id":5,"na'), { headers }),
      [`GET ${API}`]: () => new Response('{"id":9,"full_name":"acme/cus', { headers }),
    });
    const github = createGitHubGatewayWith(TOKEN, { fetch, sleep: async () => undefined });
    const brokenOff = {
      code: 'upstream_error',
      message: expect.stringContaining('the connection broke off while the answer was read'),
    };
    await expect(github.getWorkflowRun('acme', 'customer-api', 5)).rejects.toMatchObject(brokenOff);
    await expect(github.getRepository('acme', 'customer-api')).rejects.toMatchObject(brokenOff);
  });

  it('do not concern requests that have no answer to read', async () => {
    const { fetch } = stubFetch({
      [`POST ${API}/actions/workflows/validate.yml/dispatches`]: () =>
        new Response(null, { status: 204 }),
    });
    const github = createGitHubGatewayWith(TOKEN, { fetch });
    await expect(
      github.dispatchWorkflow('acme', 'customer-api', 'validate.yml', 'main', { request: '{}' }),
    ).resolves.toBeUndefined();
  });
});
