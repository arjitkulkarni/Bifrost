import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_RISK_POLICY, type PolicyPreviewDTO, type RiskPolicy } from '@bifrost/shared';
import { Project } from '../src/db/models';
import { previewPolicyChange, requestReassessment } from '../src/modules/pipeline/service';
import { client, createProjectFixture, loginAs, resetDatabase, type TestSession } from './helpers';
import { resetFakes } from './setup';
import { auditEntries, updatedProjectDto } from './projects.support';

vi.mock('../src/modules/pipeline/service');

const NO_EFFECT: PolicyPreviewDTO = { changes: [], assessed: 0 };
const EFFECT: PolicyPreviewDTO = {
  assessed: 3,
  changes: [
    {
      pullRequestId: 'a'.repeat(24),
      number: 48,
      title: 'Rename name to fullName',
      repoFullName: 'acme/customer-api',
      from: 'READY',
      to: 'BLOCKED',
      fromScore: 30,
      toScore: 72,
    },
  ],
};

const stricter: RiskPolicy = { ...DEFAULT_RISK_POLICY, warnAtScore: 20, blockAtScore: 60 };

async function setUp() {
  const admin = await loginAs('admin');
  const project = await createProjectFixture(admin, 'Checkout');
  return { admin, project, url: `/api/v1/projects/${String(project._id)}` };
}

const save = (session: TestSession, url: string, policy: unknown) =>
  client(session).patch(url, { policy });

describe('risk policy of a project', () => {
  beforeEach(async () => {
    resetFakes();
    vi.resetAllMocks();
    vi.mocked(previewPolicyChange).mockResolvedValue(NO_EFFECT);
    await resetDatabase();
  });

  it('works out the effect before the policy is stored, then assesses again', async () => {
    const { admin, project, url } = await setUp();
    const order: string[] = [];
    vi.mocked(previewPolicyChange).mockImplementation(async (projectId, policy) => {
      const stored = await Project.findById(projectId).lean().orFail();
      order.push(`preview with ${policy.version} while ${stored.policy.version} is stored`);
      return EFFECT;
    });
    vi.mocked(requestReassessment).mockImplementation(async (projectId) => {
      const stored = await Project.findById(projectId).lean().orFail();
      order.push(`assess with ${stored.policy.version}`);
      return 3;
    });

    const res = await save(admin, url, { ...stricter, version: 'whatever the client sends' });

    expect(res.status).toBe(200);
    expect(updatedProjectDto.parse(res.body)).toMatchObject({
      policy: { ...stricter, version: 'policy@2' },
      policyImpact: EFFECT,
    });
    expect(order).toEqual([
      'preview with policy@2 while policy@1 is stored',
      'assess with policy@2',
    ]);
    const entries = await auditEntries(admin);
    expect(entries.map((e) => [e.action, e.metadata])).toEqual([
      [
        'policy.updated',
        {
          name: 'Checkout',
          changed: ['blockAtScore', 'warnAtScore'],
          decisionsChanged: [48],
          version: 'policy@2',
        },
      ],
    ]);
    expect(entries[0]?.target).toEqual({ type: 'project', id: String(project._id) });
  });

  it('does nothing when the policy stays the same', async () => {
    const { admin, project, url } = await setUp();
    const res = await save(admin, url, { ...DEFAULT_RISK_POLICY, version: 'policy@9' });
    expect(res.status).toBe(200);
    expect(res.body.policyImpact).toBeNull();
    expect(res.body.policy.version).toBe('policy@1');
    expect(previewPolicyChange).not.toHaveBeenCalled();
    expect(requestReassessment).not.toHaveBeenCalled();
    expect(await auditEntries(admin)).toEqual([]);
    const stored = await Project.findById(project._id).lean().orFail();
    expect(stored.updatedAt).toEqual(project.updatedAt);
  });

  it('saves a name and a policy together as two records', async () => {
    const { admin, url } = await setUp();
    const res = await client(admin).patch(url, { name: 'Payments', policy: stricter });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'Payments', policy: { version: 'policy@2' } });
    expect((await auditEntries(admin)).map((e) => [e.action, e.metadata.name])).toEqual([
      ['project.updated', 'Payments'],
      ['policy.updated', 'Payments'],
    ]);
  });

  const { weights, bands, gates } = DEFAULT_RISK_POLICY;
  it.each<[string, unknown, string]>([
    ['no policy', null, 'policy'],
    ['weights above 1', { ...stricter, weights: { ...weights, C: 0.9 } }, 'weights'],
    ['a negative weight', { ...stricter, weights: { ...weights, C: -0.1, D: 0.55 } }, 'weights'],
    ['bands out of order', { ...stricter, bands: { ...bands, high: 10 } }, 'bands'],
    ['blocking before warning', { ...stricter, warnAtScore: 70, blockAtScore: 60 }, 'blockAtScore'],
    ['a gate twice', { ...stricter, gates: [gates[0], gates[0]] }, 'gates.1.id'],
    ['a score above 100', { ...stricter, warnAtScore: 101 }, 'warnAtScore'],
  ])('refuses a policy with %s', async (_what, policy, path) => {
    const { admin, project, url } = await setUp();
    for (const res of [
      await save(admin, url, policy),
      await client(admin).post(`${url}/policy/preview`, { policy }),
    ]) {
      expect(res.status).toBe(400);
      const paths = (res.body.error.details as { path: string }[]).map((issue) => issue.path);
      expect(paths.some((p) => p.includes(path))).toBe(true);
    }
    expect(previewPolicyChange).not.toHaveBeenCalled();
    const stored = await Project.findById(project._id).lean().orFail();
    expect(stored.policy).toEqual(DEFAULT_RISK_POLICY);
  });

  it('shows the effect of a policy without storing anything', async () => {
    const { admin, project, url } = await setUp();
    vi.mocked(previewPolicyChange).mockResolvedValue(EFFECT);
    const res = await client(admin).post(`${url}/policy/preview`, { policy: stricter });
    expect(res.status).toBe(200);
    expect(res.body).toEqual(EFFECT);
    expect(previewPolicyChange).toHaveBeenCalledWith(String(project._id), {
      ...stricter,
      version: 'policy@2',
    });
    const stored = await Project.findById(project._id).lean().orFail();
    expect(stored.policy).toEqual(DEFAULT_RISK_POLICY);
    expect(requestReassessment).not.toHaveBeenCalled();
    expect(await auditEntries(admin)).toEqual([]);
    expect((await client(admin).post(`${url}/policy/preview`, {})).status).toBe(400);
  });

  it('gives two policies that are saved at once different versions', async () => {
    const { admin, project, url } = await setUp();
    const answers = await Promise.all([
      save(admin, url, { ...stricter, warnAtScore: 21 }),
      save(admin, url, { ...stricter, warnAtScore: 22 }),
      save(admin, url, { ...stricter, warnAtScore: 23 }),
    ]);
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200]);
    const versions = (await auditEntries(admin, 'policy.updated')).map((e) => e.metadata.version);
    expect(versions.sort()).toEqual(['policy@2', 'policy@3', 'policy@4']);
    const stored = await Project.findById(project._id).lean().orFail();
    expect(stored.policy.version).toBe('policy@4');
  });

  it('keeps the old policy when its effect cannot be worked out', async () => {
    const { admin, project, url } = await setUp();
    vi.mocked(previewPolicyChange).mockRejectedValue(new Error('database is gone'));
    expect((await save(admin, url, stricter)).status).toBe(500);
    const stored = await Project.findById(project._id).lean().orFail();
    expect(stored.policy).toEqual(DEFAULT_RISK_POLICY);
    expect(await auditEntries(admin)).toEqual([]);
  });
});
