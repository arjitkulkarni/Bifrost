import { describe, expect, it } from 'vitest';
import { aiAnalysisOutputSchema } from '@bifrost/shared';
import { explainFacts, type Explanation, type ExplanationTexts } from '../src/modules/ai/explain';
import {
  ADDED_FIELD,
  API,
  MIGRATION,
  RENAME,
  RENAME_SAFELY,
  WEB,
  apiFiles,
  editApi,
  editWeb,
  examine,
  idOf,
  notRun,
  placeOf,
  runnerCheck,
  unreadable,
  type Change,
  type Edits,
} from './ai.fixtures';

/**
 * The built-in explanation, over evidence as the engine really produces it. This is the text that
 * most people read, so the tests ask what a reader asks: what broke, where, who notices, what now.
 */

const explain = (change: Change): Explanation & { facts: ReturnType<typeof examine>['facts'] } => {
  const { facts } = examine(change);
  return { facts, ...explainFacts(facts) };
};
const passed = runnerCheck('unit_tests', 'passed', { total: 47, failed: 0 });

const allTexts = (texts: ExplanationTexts): string => JSON.stringify(texts);

const sentencesOf = (text: string): string[] => text.split(/(?<=[.!?])\s+/);

describe('a field disappears while another repository still reads it', () => {
  const { texts, facts } = explain({ edits: RENAME, extra: [passed] });
  const read = placeOf('src/components/UserCard.tsx', 'user.name');
  const [finding] = texts.findings;

  it('says in the headline who breaks', () => {
    expect(texts.headline).toBe(`Do not merge yet: ${WEB} still reads name`);
    expect(texts.overallSeverity).toBe('critical');
  });

  it('answers in the summary what, where and who notices', () => {
    expect(texts.summary).toContain('This pull request removes `name`');
    expect(texts.summary).toContain('`GET /api/users/:param`');
    expect(texts.summary).toContain(`${WEB} still reads it at \`${read}\``);
    expect(texts.summary).toContain(
      'People using Accounts web app would see an empty space where `name` belongs',
    );
    expect(texts.summary).toMatch(/\(E-\d{3}(?:, E-\d{3})*\)/);
  });

  it('tells one cause once, with the evidence of both endpoints', () => {
    const contracts = facts.evidence.filter(
      (e) => e.category === 'api_contract' && e.status === 'failed',
    );
    expect(contracts).toHaveLength(2);
    expect(finding!.evidenceIds).toEqual(contracts.map((e) => e.evidenceId));
    expect(finding!.title).toBe(`${WEB} still reads name, which this pull request removes`);
    expect(finding!.severity).toBe('critical');
  });

  it('names the new field, the line that builds the answer, and why the tests are green', () => {
    expect(finding!.explanation).toContain('The field looks renamed');
    expect(finding!.explanation).toContain('`fullName`');
    expect(finding!.explanation).toMatch(/`src\/services\/userService\.ts:\d+`/);
    expect(finding!.explanation).toContain(`The tests of ${API} pass (${idOf(facts, 'runner:')})`);
    expect(finding!.explanation).toContain(`because the code that breaks is in ${WEB}`);
  });

  it('gives two different ways to fix it, each with names and places', () => {
    expect(finding!.remediation).toHaveLength(2);
    const [keep, move] = finding!.remediation as [string, string];
    expect(keep).toContain('Keep the old field for now');
    expect(keep).toContain('return name next to fullName');
    expect(move).toContain(`let ${WEB} read fullName and fall back to name at ${read}`);
  });

  it('puts the steps in the order in which they have to happen', () => {
    const at = (words: string): number => {
      const index = texts.remediationPlan.findIndex((step) => step.includes(words));
      expect(index, words).toBeGreaterThanOrEqual(0);
      return index;
    };
    expect(at(`Let ${API} keep returning`)).toBeLessThan(at('Let the analysis run again'));
    expect(at('Let the analysis run again')).toBeLessThan(at(`After the release, move ${WEB}`));
    expect(at(`After the release, move ${WEB}`)).toBeLessThan(at('Only then remove'));
  });

  it('mentions the migration without making it the main news', () => {
    expect(texts.findings).toHaveLength(2);
    expect(texts.findings[1]!.title).toContain('rename-user-name.js');
    expect(texts.summary).toContain('Worth a look as well: a migration renames stored data');
  });

  it('asks the reviewer what no check can know', () => {
    expect(texts.reviewerChecklist[0]).toContain(`Read ${'`'}${read}${'`'} in ${WEB}`);
    expect(texts.reviewerChecklist.join(' ')).toContain('Does anything outside the connected');
  });

  it('is written in short sentences', () => {
    const long = [texts.summary, ...texts.findings.map((f) => f.explanation)]
      .flatMap(sentencesOf)
      .filter((sentence) => sentence.split(' ').length > 35);
    expect(long).toEqual([]);
  });

  it('is the same every time', () => {
    const again = explain({ edits: RENAME, extra: [passed] });
    expect(again.texts).toEqual(texts);
  });
});

describe('the same change without the break', () => {
  it('is not blocked, and says the one thing to look at', () => {
    const { texts, facts } = explain({ edits: RENAME_SAFELY, extra: [passed] });
    expect(facts.assessment.decision).toBe('READY_WITH_WARNINGS');
    expect(texts.headline).toBe(
      'Ready to merge, with one point to read first: a migration renames stored data',
    );
    expect(texts.findings).toHaveLength(1);
    expect(texts.findings[0]!.remediation[0]).toContain('Split it into two releases');
    expect(texts.remediationPlan.join(' ')).not.toContain('analysis run again');
  });

  it('has nothing to say about a field that was added', () => {
    const { texts } = explain({ edits: ADDED_FIELD, extra: [passed] });
    expect(texts.headline).toBe('Ready to merge: no check found a problem');
    expect(texts.overallSeverity).toBe('info');
    expect(texts.findings).toEqual([]);
    expect(texts.hypotheses).toEqual([]);
    expect(texts.remediationPlan).toEqual([]);
    expect(texts.reviewerChecklist).toEqual([
      'Read the change once. No check found a problem in it.',
    ]);
  });
});

describe('other contract problems', () => {
  const removedRoute: Edits = editApi('src/routes/users.ts', [
    "usersRouter.get('/:id', async (req, res) => {\n  const user = await getUser(req.params.id);\n  res.json(toUserResponse(user));\n});\n",
    '',
  ]);

  it('explains an endpoint that is gone', () => {
    const { texts } = explain({ edits: removedRoute });
    expect(texts.headline).toContain(`${WEB} still calls GET /api/users/:param`);
    expect(texts.findings[0]!.explanation).toContain(placeOf('src/api/users.ts', 'getUser'));
    expect(texts.findings[0]!.remediation).toHaveLength(2);
  });

  it('explains a field that the pull request of the reader asks for too early', () => {
    const edits = {
      ...editWeb('src/components/UserCard.tsx', ['user.email', 'user.phone']),
      ...editWeb('src/api/users.ts', ['  email: string;', '  phone: string;']),
    };
    const { texts, facts } = explain({ in: WEB, edits });
    expect(facts.assessment.decision).toBe('BLOCKED');
    expect(texts.headline).toContain('phone');
    const [first, second] = texts.findings[0]!.remediation as [string, string];
    expect(first).toContain(`Let ${API}`);
    expect(first).toContain('release it, and merge this pull request after that');
    expect(second).toContain('Or change the code at');
  });

  it('explains a call that nobody answers', () => {
    const edits = editWeb('src/api/users.ts', ["'/api/users'", "'/api/people'"]);
    const { texts } = explain({ in: WEB, edits });
    const texted = allTexts(texts);
    expect(texted).toContain('No connected repository answers GET /api/people');
    expect(texted).toContain('connect the repository of that service');
  });
});

describe('commands that failed', () => {
  const failures = [
    {
      name: 'users > returns the full name',
      file: 'test/users.test.ts',
      line: 41,
      message:
        "expected undefined to be 'Ada Lovelace'\n    at Object.<anonymous> (test/users.test.ts:41:20)",
    },
    { name: 'users > lists', message: 'expected 1 to be 2' },
    { name: 'users > sorts', message: 'expected a to be b' },
  ];

  it('counts the tests and quotes the first ones', () => {
    const { texts } = explain({
      edits: ADDED_FIELD,
      extra: [runnerCheck('unit_tests', 'failed', { total: 47, failed: 3, failures })],
    });
    expect(texts.headline).toBe(`Do not merge yet: 3 of 47 unit tests of ${API} fail`);
    const { explanation } = texts.findings[0]!;
    expect(explanation).toContain(
      "The test `users › returns the full name` in `test/users.test.ts:41` reports `expected undefined to be 'Ada Lovelace'`",
    );
    expect(explanation).not.toContain('Object.<anonymous>');
    expect(explanation).toContain('1 more failing test is listed in the evidence');
  });

  it('quotes the line of the output that names the error', () => {
    const logExcerpt = [
      '> tsc --noEmit',
      "src/routes/users.ts(14,7): error TS2339: Property 'nme' does not exist on type 'User'.",
      'Found 1 error.',
    ].join('\n');
    const { texts } = explain({
      edits: ADDED_FIELD,
      extra: [runnerCheck('typecheck', 'failed', { logExcerpt })],
    });
    expect(texts.headline).toBe(`Do not merge yet: the type check of ${API} fails`);
    expect(texts.findings[0]!.explanation).toContain("error TS2339: Property 'nme'");
  });

  it('does not call a command wrong that was stopped', () => {
    const { texts } = explain({
      edits: ADDED_FIELD,
      extra: [
        runnerCheck('build', 'failed', { exitCode: null }, { summary: 'Stopped after 600 s.' }),
      ],
    });
    expect(texts.findings[0]!.title).toBe(`The build of ${API} did not finish`);
    expect(texts.findings[0]!.remediation.join(' ')).toContain('timeoutSeconds');
  });

  it('explains a failed migration run', () => {
    const { texts } = explain({
      edits: RENAME_SAFELY,
      extra: [runnerCheck('migration_up_down', 'failed', { logExcerpt: 'Error: no such field' })],
    });
    expect(texts.headline).toContain(`the test run of the migration of ${API} fails`);
    expect(texts.findings[0]!.remediation).toHaveLength(2);
  });
});

describe('missing results', () => {
  it('are neither good nor bad news', () => {
    const { texts, facts } = explain({
      edits: ADDED_FIELD,
      extra: [
        notRun('unit_tests', 'The runner did not answer within 30 minutes.'),
        unreadable('acme/legacy'),
      ],
    });
    expect(facts.assessment.decision).toBe('INCOMPLETE');
    expect(texts.headline).toBe('Not enough evidence yet: 2 required checks have no result');
    expect(texts.findings).toEqual([]);
    expect(texts.hypotheses.map((h) => h.confidence)).toEqual([0, 0]);
    expect(texts.hypotheses[0]!.statement).toContain('so a problem there would not show up here');
    expect(texts.hypotheses[0]!.howToVerify).toContain('`npm test`');
    expect(texts.unknowns.join(' ')).toContain('The runner did not answer within 30 minutes.');
    expect(texts.unknowns.join(' ')).toContain('acme/legacy could not be read');
    expect(allTexts(texts)).not.toMatch(/tests? (?:passed|failed|fail)\b/);
  });

  it('are named next to something worse', () => {
    const extra = [notRun('integration_tests', 'No MongoDB was available.', { required: false })];
    const { texts } = explain({ edits: RENAME, extra });
    expect(texts.headline).toContain(`${WEB} still reads name`);
    expect(texts.summary).toContain(
      `Without a result so far: the integration tests of ${API} (E-006)`,
    );
  });

  it('can be what blocks, and then the summary does not say that no check does', () => {
    const { facts } = examine({
      edits: ADDED_FIELD,
      extra: [notRun('unit_tests', 'The runner did not answer.')],
    });
    const id = idOf(facts, 'runner:');
    const { texts } = explainFacts({
      ...facts,
      assessment: {
        ...facts.assessment,
        decision: 'BLOCKED',
        score: 90,
        policy: { blockAtScore: 60, warnAtScore: 30 },
        gates: [
          {
            ...facts.assessment.gates[0]!,
            passed: false,
            evidenceIds: [id],
            message: 'A required check has no result.',
          },
        ],
      },
    });
    expect(texts.headline).toBe(`Do not merge yet: the unit tests of ${API} did not run`);
    expect(texts.summary).not.toContain('No single check stands in the way');
  });
});

describe('a score that blocks on its own', () => {
  it('says where the score comes from', () => {
    const { texts, facts } = explain({
      edits: RENAME_SAFELY,
      extra: [passed],
      policy: { blockAtScore: 5, warnAtScore: 2 },
    });
    expect(facts.assessment.decision).toBe('BLOCKED');
    expect(texts.headline).toBe('Do not merge yet: the risk score is too high');
    expect(texts.summary).toMatch(/The risk score is [\d.]+, and this project blocks from 5\./);
    expect(texts.summary).toContain('Most of it comes from');
  });
});

describe('limits', () => {
  const many = Array.from({ length: 24 }, (_, i) =>
    runnerCheck(
      'unit_tests',
      'failed',
      { total: 9, failed: 1, failures: [{ name: `case ${i}`, message: 'x'.repeat(3_000) }] },
      { key: `runner:${API}:unit_tests:${i}`, title: `Suite ${i}`, summary: 'y'.repeat(4_000) },
    ),
  );

  it('keeps to the agreed sizes and says what it left out', () => {
    const { texts, notes } = explain({ edits: RENAME, extra: many });
    expect(aiAnalysisOutputSchema.safeParse(texts).error).toBeUndefined();
    expect(texts.findings).toHaveLength(15);
    expect(notes.join(' ')).toContain(
      'Only the 15 most important of 26 problems are explained here. The evidence lists all.',
    );
    expect(texts.remediationPlan).toHaveLength(12);
    expect(texts.remediationPlan.at(-1)).toMatch(/^\d+ more are in the evidence/);
    expect(texts.prSummaryMarkdown.length).toBeLessThanOrEqual(6_000);
  });

  it.each<[string, Change]>([
    ['a rename', { edits: RENAME }],
    ['a safe rename', { edits: RENAME_SAFELY, extra: [passed] }],
    ['an added field', { edits: ADDED_FIELD, extra: [passed] }],
    ['a deleted file', { edits: { 'src/models/User.ts': null } }],
    ['nothing but text', { edits: { 'README.md': 'New.\n' } }],
    ['an empty file', { edits: { 'src/app.ts': '' } }],
    ['a broken file', { edits: { 'src/app.ts': `${apiFiles['src/app.ts']!}\n}}}` } }],
    ['missing results', { edits: RENAME, extra: [notRun('build', 'No runner.'), unreadable(WEB)] }],
  ])('always has the agreed form: %s', (_name, change) => {
    const { texts } = explain(change);
    expect(aiAnalysisOutputSchema.safeParse(texts).error).toBeUndefined();
    expect(texts.headline).not.toContain('undefined');
    expect(allTexts(texts)).not.toMatch(/\bundefined\b|\[object |\bNaN\b/);
  });
});

describe('evidence this version does not know', () => {
  it('is repeated in its own words instead of being left out', () => {
    for (const details of [{}, { endpoint: 12 }, { findings: 'none' }, { failures: [{}] }]) {
      const { texts } = explain({
        edits: ADDED_FIELD,
        extra: [
          runnerCheck('unit_tests', 'failed', details, {
            title: 'Something new failed',
            summary: 'A check from the future says no.',
            category: 'api_contract',
            executor: 'static',
          }),
        ],
      });
      expect(texts.findings[0]!.title).toBe('Something new failed');
      expect(texts.findings[0]!.explanation).toContain('A check from the future says no.');
    }
  });

  it('survives a detail that the database stored as null', () => {
    const { facts } = examine({ edits: RENAME });
    const asStored = JSON.parse(
      JSON.stringify(facts, (_key, value: unknown) => (value === undefined ? null : value)),
    ) as typeof facts;
    expect(explainFacts(asStored).texts.headline).toBe(`Do not merge yet: ${WEB} still reads name`);
  });
});

describe('the Markdown for the pull request', () => {
  it('holds the decision, the problem and the ways to fix it', () => {
    const { texts } = explain({ edits: RENAME });
    expect(texts.prSummaryMarkdown).toContain('### Do not merge yet');
    expect(texts.prSummaryMarkdown).toContain('Decision `BLOCKED`');
    expect(texts.prSummaryMarkdown).toContain('   - Keep the old field for now');
    expect(texts.prSummaryMarkdown).toContain(MIGRATION.split('/').pop()!);
  });
});
