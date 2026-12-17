import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it } from 'vitest';
import type { OutboundEventEnvelope } from '@bifrost/shared';
import { encryptSecret } from '../src/lib/crypto';
import { sendEvent } from '../src/modules/automations/send';
import { fakes, resetFakes } from './setup';

/** The workflow in automations/n8n has to understand what the API sends. */

const SECRET = 'whsec_secret-of-this-test';
const EVENT: OutboundEventEnvelope = {
  id: 'b7a5f0d2-0c53-4f0e-9d6e-8f3a2f3f7c11',
  type: 'pull_request.blocked',
  occurredAt: '2026-12-16T09:00:00.000Z',
  organizationId: 'a'.repeat(24),
  projectId: 'b'.repeat(24),
  data: {
    repository: 'acme/customer-api',
    number: 184,
    title: 'Rename name to fullName – für alle',
    score: 44.4,
    reasons: ['GET /api/users/:param does not return name, which acme/customer-web reads'],
    url: 'https://bifrost.example.com/app/pull-requests/1',
  },
};

interface WorkflowNode {
  name: string;
  type: string;
  parameters: Record<string, unknown>;
}
interface Workflow {
  nodes: WorkflowNode[];
  connections: Record<string, { main: Array<Array<{ node: string }>> }>;
}
const read = (file: string) =>
  JSON.parse(
    readFileSync(new URL(`../../../automations/n8n/${file}`, import.meta.url), 'utf8'),
  ) as Workflow;
const nodeOf = (workflow: Workflow, name: string) =>
  workflow.nodes.find((node) => node.name === name)!;

/** Runs the code of the node the way n8n does: the input, the helpers as `this`, and require. */
async function run(request: { headers: Record<string, string>; body: string }, secret = SECRET) {
  const { jsCode } = nodeOf(read('blocked-pull-request.json'), 'Check the signature').parameters;
  const code = String(jsCode).replace('PASTE_THE_SIGNING_SECRET', secret);
  const AsyncFunction = (async () => undefined).constructor as FunctionConstructor;
  const execute = new AsyncFunction('$input', 'require', code) as unknown as (
    this: object,
    input: object,
    load: NodeJS.Require,
  ) => Promise<Array<{ json: { text: string } }>>;
  const item = { json: { headers: request.headers } };
  const helpers = { getBinaryDataBuffer: async () => Buffer.from(request.body) };
  const [result] = await execute.call(
    { helpers },
    { first: () => item },
    createRequire(import.meta.url),
  );
  return result!.json.text;
}

/** A request as the API sends it and as a receiver gets it, with header names in lower case. */
async function delivered(event = EVENT) {
  // An address instead of a name, so that nothing has to be looked up.
  const url = 'https://93.184.215.14/hook';
  fakes.fetchRoutes = [{ prefix: url, status: 200, body: '' }];
  const { headers, error } = await sendEvent({ url, secretEnc: encryptSecret(SECRET) }, event);
  expect(error).toBeNull();
  const lower = Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]);
  return {
    headers: Object.fromEntries(lower) as Record<string, string>,
    body: String(fakes.fetchCalls.at(-1)!.init!.body),
  };
}

beforeEach(() => void resetFakes());

describe('the n8n workflow for blocked pull requests', () => {
  it('turns a signed event into a message', async () => {
    expect((await run(await delivered())).split('\n')).toEqual([
      'Blocked: acme/customer-api#184 Rename name to fullName – für alle',
      '• GET /api/users/:param does not return name, which acme/customer-web reads',
      'Risk 44.4 of 100. https://bifrost.example.com/app/pull-requests/1',
    ]);
  });

  it('answers the test request of the app', async () => {
    const test = { ...EVENT, data: { ...EVENT.data, test: true, reasons: undefined } };
    expect(await run(await delivered(test))).toContain('Test from Bifröst: pull_request.blocked');
  });

  it('refuses a changed body, another secret, a missing signature and an old request', async () => {
    const request = await delivered();
    const changed = { ...request, body: request.body.replace('184', '185') };
    await expect(run(changed)).rejects.toThrow('was not signed');
    await expect(run(request, 'whsec_another')).rejects.toThrow('was not signed');
    await expect(run({ ...request, headers: {} })).rejects.toThrow('was not signed');

    fakes.now = new Date(Date.now() - 10 * 60_000);
    await expect(run(await delivered())).rejects.toThrow('too old');
  });
});

describe('every workflow', () => {
  it.each(['blocked-pull-request.json', 'background-work.json'])(
    '%s connects all of its nodes and holds no real address or secret',
    (file) => {
      const workflow = read(file);
      const reached = Object.values(workflow.connections).flatMap((c) =>
        c.main.flat().map((target) => target.node),
      );
      const [trigger, ...others] = workflow.nodes.map((node) => node.name);
      expect(Object.keys(workflow.connections)).toContain(trigger);
      expect(reached.sort()).toEqual(others.sort());
      const urls = JSON.stringify(workflow).match(/https?:\/\/[^\s"\\]+/g) ?? [];
      for (const url of urls) expect(new URL(url).hostname).toMatch(/(^|\.)example\.com$/);
    },
  );
});
