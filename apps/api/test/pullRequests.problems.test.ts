import { beforeAll, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import {
  DEFAULT_RISK_POLICY,
  type PreviewEvidenceDetails,
  type RunnerEvidenceDetails,
  type SecurityEvidenceDetails,
} from '@bifrost/shared';
import { Approval, RiskAssessment } from '../src/db/models';
import { coversProblems, problemsOf } from '../src/modules/pullRequests/problems';
import { CONTRACT, TESTS, contract, setPolicy, tests, type Check } from './pullRequests.fixtures';
import { Story, approvalsOf, setTheStage, stage } from './pullRequests.story';

/** What an override accepts, and what is a new problem although the check has the same name. */

beforeAll(setTheStage);

const policyWith = (...categories: Array<'environment' | 'preview'>) => ({
  gates: [
    ...DEFAULT_RISK_POLICY.gates,
    ...categories.map((category) => ({
      id: category,
      description: `A failed check of ${category} blocks.`,
      category,
      when: 'failed' as const,
      requiredOnly: true,
      enabled: true,
    })),
  ],
});

/** What could break. Checks that also list what is fine list all of them. */
const THINGS = ['one', 'two'];
const MIGRATION = {
  key: 'migration:acme/customer-api/migrations/7-names.ts',
  category: 'database_migration',
  status: 'failed',
} as const;

/** Checks that find several things at once, with the details that the real ones store. */
const checks: Array<[finds: string, check: (broken: readonly string[]) => Check]> = [
  [
    'fields that another repository reads',
    (broken) => ({
      ...contract('failed'),
      details: {
        findings: THINGS.map((field) => ({
          status: broken.includes(field) ? 'failed' : 'warning',
          field,
          text: `Something about ${field}`,
          locations: [],
        })),
      },
    }),
  ],
  [
    'failing tests',
    (broken) => {
      const details: RunnerEvidenceDetails = {
        command: 'npm test',
        exitCode: 1,
        failed: broken.length,
        failures: broken.map((name) => ({ file: 'test/users.test.ts', name, message: 'No' })),
      };
      return { ...tests('failed'), details: { ...details } };
    },
  ],
  [
    'test files that cannot run',
    (broken) => {
      const details: RunnerEvidenceDetails = {
        command: 'npm test',
        exitCode: 1,
        // The runner has the same name for all of them.
        failures: broken.map((name) => ({
          file: `test/${name}.test.ts`,
          name: 'the file could not be run',
          message: 'No',
        })),
      };
      return { ...tests('failed'), details: { ...details } };
    },
  ],
  [
    'environments without a variable',
    (broken) => ({
      key: 'environment:acme/customer-api:API_URL',
      category: 'environment',
      status: 'failed',
      details: { variable: 'API_URL', missingIn: broken },
    }),
  ],
  [
    'preview routes with a wrong answer',
    (broken) => {
      const details: PreviewEvidenceDetails = {
        deployment: 'https://preview.example.com',
        routes: THINGS.map((name) => ({
          path: `/${name}`,
          expectStatus: 200,
          status: broken.includes(name) ? 500 : 200,
          durationMs: 20,
          ...(broken.includes(name) ? { error: 'The answer was 500.' } : {}),
        })),
      };
      return {
        key: 'preview:acme/customer-api',
        category: 'preview',
        status: 'failed',
        details: { ...details },
      };
    },
  ],
  [
    'credentials in the code',
    (broken) => {
      const details: SecurityEvidenceDetails = {
        scannedFiles: 3,
        findings: broken.map((name) => ({
          file: `src/${name}.ts`,
          line: 4,
          rule: 'private_key',
          message: 'A private key',
        })),
      };
      return {
        key: 'secrets:acme/customer-api',
        category: 'security',
        status: 'failed',
        details: { ...details },
      };
    },
  ],
  [
    'fields that a migration drops too early',
    (broken) => ({
      ...MIGRATION,
      details: {
        findings: [
          { rule: 'no_rollback', status: 'warning', message: 'No down step', references: [] },
          ...broken.map((name) => ({
            rule: 'still_referenced',
            status: 'failed',
            message: `${name} is still used`,
            line: THINGS.indexOf(name) + 10,
            references: [{ repoKey: 'acme/customer-api', file: 'src/a.ts', line: 1 }],
          })),
        ],
      },
    }),
  ],
  [
    'repositories that still use what a migration drops',
    (broken) => ({
      ...MIGRATION,
      details: {
        findings: [
          {
            rule: 'still_referenced',
            status: 'failed',
            message: 'name is still used',
            line: 12,
            references: broken.map((name) => ({ repoKey: `acme/${name}`, file: 'a.ts', line: 1 })),
          },
        ],
      },
    }),
  ],
];

describe.each(checks)('a check that finds %s', (_finds, check) => {
  it.each<[found: string, accepted: string[], now: string[], counts: boolean]>([
    ['the same again', ['one'], ['one'], true],
    ['one more', ['one'], ['one', 'two'], false],
    ['another one instead', ['one'], ['two'], false],
    ['one less', ['one', 'two'], ['two'], true],
  ])('%s', async (_found, accepted, now, counts) => {
    const story = await Story.begin();
    await setPolicy(stage.projectId, policyWith('environment', 'preview'));
    await story.run([check(accepted)]);
    await story.does('ada', 'override_approve');
    expect((await approvalsOf(story.pull)).overriddenBy).toBe('ada');

    await story.run([check(now)]);
    expect(story.pull.latest.decision).toBe('BLOCKED');
    expect((await approvalsOf(story.pull)).overriddenBy).toBe(counts ? 'ada' : null);
  });
});

it('tells by the number that more tests fail than the list can show', async () => {
  const failing = (failed: number): Check => ({
    ...tests('failed'),
    details: { failed, failures: [{ file: 'test/a.test.ts', name: 'one', message: 'No' }] },
  });
  const story = await Story.begin();
  await story.run([failing(60)]);
  await story.does('ada', 'override_approve');
  await story.run([failing(60)]);
  expect((await approvalsOf(story.pull)).overriddenBy).toBe('ada');
  await story.run([failing(61)]);
  expect((await approvalsOf(story.pull)).overriddenBy).toBeNull();
});

describe('problems that are not a single check', () => {
  it('accepts a blocking score only together with the failures behind it', async () => {
    const story = await Story.begin();
    await setPolicy(stage.projectId, { gates: [], blockAtScore: 10, warnAtScore: 5 });
    await story.run([contract('failed'), tests('passed')]);
    expect(story.pull.latest.decision).toBe('BLOCKED');
    await story.does('ada', 'override_approve');
    const [approval] = await Approval.find({ pullRequestId: story.pull._id }).lean();
    expect(approval!.acceptedProblems).toEqual(['policy:score', `policy:score:${CONTRACT}`]);

    const isReleased = async () => (await approvalsOf(story.pull)).state.approvedForRelease;
    expect(await isReleased()).toBe(true);
    await story.run([contract('failed'), tests('warning')]);
    expect(await isReleased()).toBe(true);
    await story.run([contract('failed'), tests('failed')]);
    expect(await isReleased()).toBe(false);

    // With the gates back the same evidence is a confirmed contract break, which nobody accepted.
    await story.run([contract('failed'), tests('passed')]);
    expect(await isReleased()).toBe(true);
    await setPolicy(stage.projectId, {});
    await story.assessAgain();
    expect(story.pull.latest.decision).toBe('BLOCKED');
    expect(await isReleased()).toBe(false);
  });

  it('treats a run in which nothing gave a result as a problem of its own', async () => {
    const story = await Story.begin();
    await story.does('ada', 'override_approve');
    await story.run([
      { key: 'preview:/', category: 'preview', status: 'not_run', required: false },
    ]);
    expect(story.pull.latest.decision).toBe('INCOMPLETE');
    const assessment = await RiskAssessment.findOne({ pullRequestId: story.pull._id }).lean();
    expect(assessment!.missingRequired).toEqual([]);
    expect((await approvalsOf(story.pull)).state.approvedForRelease).toBe(false);

    await story.does('olga', 'override_approve');
    expect((await approvalsOf(story.pull)).state.approvedForRelease).toBe(true);
    const latest = await Approval.findOne({ userName: 'olga', pullRequestId: story.pull._id });
    expect(latest!.acceptedProblems).toEqual(['policy:no_proof']);
  });

  it('stores what was accepted as keys that mean the same in every run', async () => {
    const story = await Story.begin();
    await story.run([contract('passed', 'contract:other'), contract('failed'), tests('not_run')]);
    await story.does('ada', 'override_approve');
    const [approval] = await Approval.find({ pullRequestId: story.pull._id }).lean();
    expect(approval).toMatchObject({
      decisionAtTime: 'BLOCKED',
      assessmentId: story.pull.latest.assessmentId,
      acceptedProblems: [CONTRACT, `missing:${TESTS}`],
    });
  });

  const assessment = {
    organizationId: new Types.ObjectId(),
    validationRunId: new Types.ObjectId(),
    missingRequired: [] as string[],
  };
  const failed = (details: Record<string, unknown>) => ({
    evidenceId: 'E-001',
    key: CONTRACT,
    status: 'failed' as const,
    details,
  });
  const gate = (evidenceIds: string[], passed = false) => ({
    gateId: 'security',
    description: '',
    passed,
    evidenceIds,
    message: '',
  });

  it('names a failed gate that has no evidence', () => {
    expect(problemsOf({ ...assessment, decision: 'BLOCKED', gates: [gate([])] }, [])).toEqual([
      'gate:security',
    ]);
  });

  it('does not mistake evidence whose record is gone for a check of another run', () => {
    expect(
      problemsOf({ ...assessment, decision: 'BLOCKED', gates: [gate(['E-001'])] }, []),
    ).toEqual([`evidence:${String(assessment.validationRunId)}:E-001`]);
  });

  it('has no problems for a ready decision, whatever its gates cite', () => {
    const evidence = [failed({ findings: [{ status: 'failed', field: 'name' }] })];
    expect(
      problemsOf({ ...assessment, decision: 'READY', gates: [gate(['E-001'], true)] }, evidence),
    ).toEqual([]);
  });

  it('keeps a missing result behind a gate apart from a failed one', () => {
    // A gate on optional evidence: nothing is in missingRequired.
    const evidence = [{ ...failed({ missingIn: ['production'] }), status: 'unknown' as const }];
    expect(
      problemsOf({ ...assessment, decision: 'BLOCKED', gates: [gate(['E-001'])] }, evidence),
    ).toEqual([`missing:${CONTRACT}`]);
  });

  it.each<[what: string, details: unknown, parts: string[]]>([
    ['no details', undefined, []],
    ['null', null, []],
    ['nothing in them', {}, []],
    [
      'another form than expected',
      { findings: 'many', failures: {}, failed: 'all', missingIn: 'production', routes: null },
      [],
    ],
    ['rows that are none', { findings: [null, 7], failures: ['x'], routes: [null] }, []],
    [
      'values that the database has turned into null',
      { findings: [{ status: null, field: null, file: 'src/a.ts', line: null, rule: 'token' }] },
      ['src/a.ts token'],
    ],
  ])('names what it can when the details are %s', (_what, details, parts) => {
    expect(
      problemsOf({ ...assessment, decision: 'BLOCKED', gates: [gate(['E-001'])] }, [
        failed(details as Record<string, unknown>),
      ]),
    ).toEqual([CONTRACT, ...parts.map((part) => `part:${CONTRACT}:${part}`)]);
  });

  it.each<[accepted: string[], problems: string[], covered: boolean]>([
    [['a'], [], true],
    [[], [], true],
    [[], ['a'], false],
    [['a', 'b'], ['b'], true],
    [['a'], ['a', 'b'], false],
    [['a'], ['missing:a'], true],
    [['missing:a'], ['a'], false],
    [['missing:a'], ['missing:a'], true],
    [['a', 'part:a:x'], ['a', 'part:a:x'], true],
    [['a', 'part:a:x'], ['a', 'part:a:y'], false],
    [['a', 'part:a:x'], ['missing:a'], true],
  ])('accepted %j covers %j: %s', (accepted, problems, covered) => {
    expect(coversProblems(accepted, problems)).toBe(covered);
  });
});
