import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { loadConfig, setConfigForTests } from '../src/config/env';
import { RESULTS_ARTIFACT } from '../src/providers/runners/artifact';
import { runnerAvailability } from '../src/providers/runners/availability';
import { PROGRAM, ROOT } from './runner.helpers';

/** What people copy into their repositories, and when a repository has a runner. */

const TEMPLATE = join(ROOT, 'runner/templates/bifrost-validate.yml');
const examples = readdirSync(join(ROOT, 'examples')).filter((name) =>
  existsSync(join(ROOT, 'examples', name, 'bifrost.config.json')),
);

describe('the examples', () => {
  it('exist', () => expect(examples.sort()).toEqual(['demo-api', 'demo-web']));

  it.each(examples)('%s has the same program and workflow as the originals', (name) => {
    const copy = (file: string) => readFileSync(join(ROOT, 'examples', name, '.github', file));
    expect(copy('bifrost-runner.mjs').equals(readFileSync(PROGRAM))).toBe(true);
    expect(copy('workflows/bifrost-validate.yml').equals(readFileSync(TEMPLATE))).toBe(true);
  });
});

describe('the program', () => {
  it('needs nothing but Node.js', () => {
    const source = readFileSync(PROGRAM, 'utf8');
    const imports = [...source.matchAll(/^(?:import|\}) .*?from '([^']+)';$/gm)].map(
      ([, from]) => from,
    );
    expect(imports.length).toBeGreaterThan(5);
    expect(imports.filter((from) => !from!.startsWith('node:'))).toEqual([]);
    expect(source).not.toMatch(/\bimport\(|\brequire\(/);
  });
});

describe('the workflow', () => {
  interface Step {
    id?: string;
    if?: string;
    uses?: string;
    run?: string;
    with?: Record<string, unknown>;
    env?: Record<string, unknown>;
    'timeout-minutes'?: number;
    'working-directory'?: string;
  }
  interface Job {
    permissions?: unknown;
    'timeout-minutes': number;
    steps: Step[];
  }
  const text = readFileSync(TEMPLATE, 'utf8');
  const workflow = parse(text) as {
    'run-name': string;
    on: { workflow_dispatch: { inputs: Record<string, { required: boolean; type: string }> } };
    permissions: unknown;
    jobs: Record<string, Job>;
  };
  const [job, ...otherJobs] = Object.values(workflow.jobs);
  const steps = job!.steps;
  const checkouts = steps.filter((step) => step.uses?.startsWith('actions/checkout@'));

  it('starts only when it is asked to, with the two inputs that Bifröst sends', () => {
    expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
    const { inputs } = workflow.on.workflow_dispatch;
    expect(inputs).toMatchObject({
      request: { required: true, type: 'string' },
      correlationId: { required: true, type: 'string' },
    });
    expect(Object.keys(inputs)).toHaveLength(2);
    // Webhooks look for the correlation id among the last words of the title.
    expect(workflow['run-name']).toMatch(/ \$\{\{ inputs\.correlationId \}\}$/);
  });

  it('may only read and has no secrets', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(otherJobs).toEqual([]);
    expect(job!.permissions).toBeUndefined();
    expect(text).not.toMatch(/secrets\.|GITHUB_TOKEN|github\.token/);
    expect(checkouts.map((step) => step.with?.['persist-credentials'])).toEqual([false, false]);
    const used = steps.flatMap((step) => step.uses ?? []);
    expect(used.filter((name) => !/^actions\/[a-z-]+@v\d+$/.test(name))).toEqual([]);
  });

  it('takes the program from the default branch and the code from the commit', () => {
    const [own, head] = checkouts;
    expect(own!.with).not.toHaveProperty('ref');
    expect(own!.with).toMatchObject({
      path: 'bifrost',
      'sparse-checkout': '.github/bifrost-runner.mjs',
    });
    expect(head!.with).toMatchObject({
      path: 'head',
      ref: '${{ fromJSON(inputs.request).headSha }}',
    });
    const run = steps.find((step) => step.run?.includes('bifrost-runner.mjs'))!;
    expect(run.run).toContain('"$GITHUB_WORKSPACE/bifrost/.github/bifrost-runner.mjs"');
    expect(run['working-directory']).toBe('head');
  });

  it('never puts an input into a script', () => {
    const scripts = steps.flatMap((step) => step.run ?? []);
    expect(scripts.length).toBeGreaterThan(1);
    for (const script of scripts) expect(script).not.toContain('${{');
  });

  it('hands over the results under the name that Bifröst looks for, whatever happened', () => {
    const upload = steps.at(-1)!;
    expect(upload.uses).toMatch(/^actions\/upload-artifact@/);
    expect(upload.if).toBe('always()');
    expect(upload.with).toMatchObject({
      name: RESULTS_ARTIFACT,
      path: expect.stringMatching(/\/bifrost-results\.json$/) as string,
      'if-no-files-found': 'error',
    });
  });

  it('ends before Bifröst stops waiting', () => {
    const run = steps.find((step) => step.env?.BIFROST_MAX_MINUTES)!;
    const install = steps.find((step) => step.id === 'install')!;
    const needed = Number(run.env!.BIFROST_MAX_MINUTES) + install['timeout-minutes']!;
    expect(needed).toBeLessThan(job!['timeout-minutes']);
    const { RUNNER_TIMEOUT_MINUTES } = loadConfig({ NODE_ENV: 'test' });
    expect(job!['timeout-minutes']).toBeLessThan(RUNNER_TIMEOUT_MINUTES);
  });

  it('passes the program only settings that it knows', () => {
    const run = steps.find((step) => step.env?.BIFROST_MAX_MINUTES)!;
    const names = Object.keys(run.env!).filter((name) => name.startsWith('BIFROST_'));
    const source = readFileSync(PROGRAM, 'utf8');
    for (const name of names) expect(source).toContain(`setting('${name}')`);
  });
});

describe('whether checks can run', () => {
  afterEach(() => {
    setConfigForTests({ ALLOW_LOCAL_RUNNER: 'true' });
  });
  const github = {
    provider: 'github' as const,
    fullName: 'acme/customer-api',
    runner: { mode: 'github_actions' as const, workflowFile: 'bifrost-validate.yml' },
  };
  const local = {
    ...github,
    provider: 'local' as const,
    runner: { ...github.runner, mode: 'local' as const },
  };
  const ready = { hasToken: true, fromFork: false };
  const reasonOf = (...args: Parameters<typeof runnerAvailability>) => {
    const answer = runnerAvailability(...args);
    return answer.available ? null : answer.reason;
  };

  it('they can with a token on GitHub, and locally when that is allowed', () => {
    expect(runnerAvailability(github, ready)).toEqual({ available: true, kind: 'github_actions' });
    expect(runnerAvailability(local, { hasToken: false, fromFork: false })).toEqual({
      available: true,
      kind: 'local',
    });
  });

  it('never for a pull request from a fork', () => {
    for (const repository of [github, local]) {
      expect(reasonOf(repository, { hasToken: true, fromFork: true })).toMatch(
        /comes from a fork\. Its code is not executed, .* push the commits to a branch of acme\/customer-api after reviewing them/,
      );
    }
  });

  it('not without a token', () => {
    expect(reasonOf(github, { hasToken: false, fromFork: false })).toMatch(
      /No GitHub token .* acme\/customer-api .* Connect GitHub under Settings/,
    );
  });

  it('not on this machine unless the setting allows it', () => {
    setConfigForTests({ ALLOW_LOCAL_RUNNER: 'false' });
    expect(reasonOf(local, ready)).toMatch(
      /Set ALLOW_LOCAL_RUNNER=true on the API .* It is not a sandbox: it runs .* with your rights/,
    );
    expect(reasonOf(github, ready)).toBeNull();
  });

  it('not without a runner, or with one that cannot reach the repository', () => {
    const runner = { ...github.runner, mode: 'none' as const };
    for (const repository of [github, local]) {
      expect(reasonOf({ ...repository, runner }, ready)).toMatch(/No runner is set up/);
    }
    expect(reasonOf({ ...github, runner: local.runner }, ready)).toMatch(/does not match where/);
    expect(reasonOf({ ...local, runner: github.runner }, ready)).toMatch(/does not match where/);
  });
});
