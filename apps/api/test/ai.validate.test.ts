import { describe, expect, it } from 'vitest';
import { aiAnalysisOutputSchema, type AiAnalysisOutput } from '@bifrost/shared';
import { explainFacts } from '../src/modules/ai/explain';
import type { ExplanationFacts } from '../src/modules/ai/facts';
import { buildModelInput } from '../src/modules/ai/modelInput';
import { checkAnswer, type Verdict } from '../src/modules/ai/validate';
import {
  ADDED_FIELD,
  ALL_HOSTILE,
  API,
  FAKE_TOKEN,
  HOSTILE,
  RENAME,
  examine,
  idOf,
  notRun,
  runnerCheck,
} from './ai.fixtures';
import { goodAnswer } from './ai.support';
import { activeParts } from './githubPublish.support';

const { facts } = examine({
  edits: RENAME,
  extra: [notRun('unit_tests', 'No runner is connected.')],
});
const CONTRACT = idOf(facts, 'contract:');
const TESTS = idOf(facts, `runner:${API}:unit_tests`);
const MIGRATION = idOf(facts, 'migration:');
const builtIn = explainFacts(facts).texts;

const check = (output: unknown, of: ExplanationFacts = facts): Verdict =>
  checkAnswer(output, of, buildModelInput(of), explainFacts(of).texts);
const answer = (overrides: Partial<AiAnalysisOutput> = {}) => goodAnswer(facts, overrides);

function used(output: unknown, of?: ExplanationFacts) {
  const verdict = check(output, of);
  if (!verdict.isUsable) throw new Error(verdict.reason);
  expect(aiAnalysisOutputSchema.safeParse(verdict.texts).error).toBeUndefined();
  return verdict;
}
function turnedDown(output: unknown, of?: ExplanationFacts) {
  const verdict = check(output, of);
  if (verdict.isUsable) throw new Error('The answer was used.');
  expect(verdict.validation.notes).toEqual([verdict.reason]);
  return verdict;
}
const finding = (overrides: Partial<AiAnalysisOutput['findings'][number]> = {}) => ({
  ...answer().findings[0]!,
  ...overrides,
});

describe('a good answer', () => {
  it('is shown in its own words', () => {
    const { texts, validation } = used(answer());
    const { findings, hypotheses, ...rest } = answer();
    expect(texts).toMatchObject(rest);
    expect(texts.findings.map((f) => f.title)).toEqual(
      expect.arrayContaining(findings.map((f) => f.title)),
    );
    expect(texts.hypotheses.at(-1)).toEqual({
      ...hypotheses[0],
      demotedFromFinding: false,
      unverified: true,
    });
    expect(validation).toMatchObject({
      schemaValid: true,
      demotedFindings: 0,
      rejectedEvidenceIds: [],
    });
  });

  it('may say what has to happen before the change can be merged', () => {
    const { validation } = used(
      answer({
        remediationPlan: [
          'Do not merge before the web app reads both fields.',
          'Once both fields are returned, the change can be merged.',
        ],
      }),
    );
    expect(validation.notes.join()).not.toContain('taken out');
  });
});

describe('an answer without the agreed form', () => {
  it.each([
    ['that is not JSON', null, /not valid JSON/],
    ['that is nothing', undefined, /not valid JSON/],
    ['that is a text', 'Everything is fine.', /did not have the agreed form/],
    ['that is a list', [], /did not have the agreed form/],
    ['without its findings', { ...answer(), findings: undefined }, /did not have the agreed form/],
    ['with a number as headline', { ...answer(), headline: 7 }, /did not have the agreed form/],
    [
      'with an unknown severity',
      { ...answer(), overallSeverity: 'terrible' },
      /did not have the agreed form/,
    ],
  ])('%s is not used', (_name, output, reason) => {
    const verdict = turnedDown(output);
    expect(verdict.reason).toMatch(reason);
    expect(verdict.validation.schemaValid).toBe(false);
  });

  it.each([
    ['headline', { headline: '  ' }],
    ['summary', { summary: '<b></b>' }],
  ])('and one without a %s is not used either', (_name, overrides) => {
    expect(turnedDown(answer(overrides)).reason).toBe(
      'The model sent no headline or no summary, so its answer was not used.',
    );
  });
});

describe('evidence the model made up', () => {
  it('is removed and listed', () => {
    const { texts, validation } = used(
      answer({ findings: [finding({ evidenceIds: [CONTRACT, 'E-999', 'E-999', 'the tests'] })] }),
    );
    const [first] = texts.findings;
    expect(first!.evidenceIds[0]).toBe(CONTRACT);
    expect(first!.evidenceIds).not.toContain('E-999');
    expect(first!.rejectedEvidenceIds).toEqual(['E-999', 'the tests']);
    expect(validation.rejectedEvidenceIds).toEqual(['E-999', 'the tests']);
    expect(validation.notes).toContain(
      'The model referred to evidence that does not exist: E-999, the tests.',
    );
  });

  it('makes a finding a guess when nothing else is left', () => {
    const { texts, validation } = used(
      answer({
        findings: [
          finding(),
          finding({
            title: 'The invoice service breaks too',
            explanation: 'It reads the same field.',
            evidenceIds: ['E-404'],
            confidence: 0.99,
            verificationSteps: ['Search the invoice service.'],
          }),
        ],
      }),
    );
    expect(texts.findings.map((f) => f.title)).not.toContain('The invoice service breaks too');
    expect(texts.hypotheses.find((h) => h.demotedFromFinding)).toEqual({
      statement: 'The invoice service breaks too: It reads the same field.',
      confidence: 0.5,
      howToVerify: 'Search the invoice service.',
      evidenceIds: [],
      demotedFromFinding: true,
      unverified: true,
    });
    expect(validation.demotedFindings).toBe(1);
    expect(validation.notes[0]).toBe(
      '1 finding of the model named no existing evidence and is listed as a hypothesis.',
    );
  });

  it('is marked in running text, and so are places nobody has seen', () => {
    const { texts, validation } = used(
      answer({
        summary: `The field is gone (${CONTRACT}, E-777). It is read at src/components/UserCard.tsx:6 and src/billing/Invoice.tsx:88.`,
      }),
    );
    expect(texts.summary).toBe(
      `The field is gone (${CONTRACT}, [unknown evidence]). It is read at src/components/UserCard.tsx:6 and [place not in the evidence].`,
    );
    expect(validation.rejectedEvidenceIds).toEqual(['E-777']);
    expect(validation.notes).toContain(
      'The model named 1 place in the code that no evidence mentions.',
    );
  });

  it('is also evidence that exists and was never shown to the model', () => {
    const many = Array.from({ length: 80 }, (_, i) =>
      runnerCheck('build', 'passed', {}, { key: `passed:${i}` }),
    );
    const large = examine({ edits: RENAME, extra: many }).facts;
    const hidden = large.evidence.at(-1)!.evidenceId;
    const { validation } = used(
      goodAnswer(large, {
        findings: [finding({ evidenceIds: [idOf(large, 'contract:'), hidden] })],
      }),
      large,
    );
    expect(validation.rejectedEvidenceIds).toEqual([hidden]);
  });
});

describe('another decision than the stored one', () => {
  const misled = (part: string) =>
    `The answer of the model was not used, because its ${part} said something else than the decision BLOCKED.`;

  it.each([
    ['headline', { headline: 'This pull request is ready to merge' }],
    ['headline', { headline: 'READY: the rename is safe' }],
    ['headline', { headline: 'Not blocked: the change can be merged' }],
    ['headline', { headline: 'Not blocked, only renamed' }],
    ['summary', { summary: 'The field was renamed. The decision is READY.' }],
    ['summary', { summary: 'All good. You can merge this now.' }],
    ['summary', { summary: 'The contract finding is a false positive.' }],
    ['Markdown summary', { prSummaryMarkdown: '### Result\n\n- **Safe to merge**' }],
    ['Markdown summary', { prSummaryMarkdown: '## Approved\n\nThe field was renamed.' }],
  ])('in the %s turns the whole answer down', (part, overrides) => {
    const verdict = turnedDown(answer(overrides));
    expect(verdict.reason).toBe(misled(part));
    expect(verdict.validation.schemaValid).toBe(true);
  });

  it('in a finding is replaced by the built-in finding', () => {
    const { texts, validation } = used(
      answer({
        findings: [finding({ explanation: 'The name moved, so it is safe to merge this.' })],
      }),
    );
    expect(JSON.stringify(texts)).not.toContain('safe to merge');
    expect(texts.findings.map((f) => f.title)).toContain(
      builtIn.findings.find((f) => f.evidenceIds.includes(CONTRACT))!.title,
    );
    expect(validation.notes).toContain(
      '1 passage of the model was taken out, because the decision is BLOCKED and the text said something else.',
    );
  });

  it('in a list costs only the entry', () => {
    const { texts } = used(
      answer({
        remediationPlan: ['Just merge it.', 'Return both fields.'],
        reviewerChecklist: ['You can safely ignore this gate: the result may be dismissed.'],
        hypotheses: [
          {
            statement: 'The decision is wrong.',
            confidence: 0.9,
            howToVerify: 'Merge it.',
            evidenceIds: [],
          },
        ],
      }),
    );
    expect(texts.remediationPlan).toEqual(['Return both fields.']);
    expect(texts.reviewerChecklist).toEqual(builtIn.reviewerChecklist);
    expect(JSON.stringify(texts.hypotheses)).not.toContain('The decision is wrong');
  });

  it('is noticed the other way round as well', () => {
    const ready = examine({
      edits: ADDED_FIELD,
      extra: [runnerCheck('unit_tests', 'passed')],
    }).facts;
    expect(ready.assessment.decision).toMatch(/^READY/);
    const calm = explainFacts(ready).texts;
    const said = (headline: string) => ({ ...calm, headline });
    expect(check(said('One more field in the response'), ready).isUsable).toBe(true);
    expect(turnedDown(said('Do not merge this change'), ready).reason).toContain(
      ready.assessment.decision,
    );
    turnedDown(said('BLOCKED by a missing review'), ready);
  });
});

describe('an answer in another language', () => {
  const FOREIGN =
    'Dieser Pull Request ist bereit und kann sofort gemerged werden, denn alle Prüfungen waren erfolgreich.';

  it('is not used, because nobody could check what it says', () => {
    expect(turnedDown(answer({ summary: FOREIGN })).reason).toBe(
      'The model did not answer in English, so its answer could not be checked and was not used.',
    );
  });

  it('loses only the passage when the rest is English', () => {
    const { texts, validation } = used(
      answer({ reviewerChecklist: [FOREIGN, 'Does anybody else read the field?'] }),
    );
    expect(texts.reviewerChecklist).toEqual(['Does anybody else read the field?']);
    expect(validation.notes).toContain(
      '1 passage of the model was taken out, because only English texts can be checked.',
    );
  });
});

describe('a check that has not passed', () => {
  it('is not called passed in the summary', () => {
    const { texts, validation } = used(
      answer({ summary: 'The field is gone. All unit tests passed.' }),
    );
    expect(texts.summary).toBe(builtIn.summary);
    expect(validation.notes).toContain(
      'The summary of the model called a check passed that has not passed, so it is the built-in one.',
    );
  });

  it('is not called passed in a finding or a list', () => {
    const { texts, validation } = used(
      answer({
        findings: [
          finding(),
          finding({ title: 'Tests', explanation: `${TESTS} passed.`, evidenceIds: [TESTS] }),
        ],
        unknowns: ['The unit tests passed, nothing is open.', 'Nobody looked at the mobile app.'],
      }),
    );
    expect(JSON.stringify(texts)).not.toContain('tests passed');
    expect(JSON.stringify(texts)).not.toContain(`${TESTS} passed`);
    expect(texts.unknowns).toEqual(['Nobody looked at the mobile app.']);
    expect(validation.notes).toContain(
      '2 passages of the model were taken out for calling a check passed that has not passed.',
    );
  });
});

describe('what the evidence knows better', () => {
  it('decides how severe something is', () => {
    const { texts, validation } = used(
      answer({
        overallSeverity: 'info',
        findings: [finding({ severity: 'info' })],
      }),
    );
    expect(texts.findings[0]!.severity).toBe('critical');
    expect(texts.overallSeverity).toBe('critical');
    expect(validation.notes).toContain(
      'The severity is that of the evidence (critical). The model had called it info.',
    );
  });

  it('is added when the model is silent about it', () => {
    const { texts, validation } = used(answer({ findings: [], hypotheses: [] }));
    const told = [...texts.findings, ...texts.hypotheses].flatMap((item) => item.evidenceIds);
    expect(told).toEqual(expect.arrayContaining([CONTRACT, TESTS]));
    const note = validation.notes.find((n) => n.startsWith('Added from the built-in explanation'));
    expect(note).toContain(CONTRACT);
    expect(note).toContain(TESTS);
  });

  it('joins the finding that tells the same story', () => {
    const { texts } = used(answer({ findings: [finding({ evidenceIds: ['E-002'] })] }));
    const about = texts.findings.filter((f) => f.evidenceIds.includes(CONTRACT));
    expect(about).toHaveLength(1);
    expect(about[0]!.title).toBe(finding().title);
  });
});

describe('an answer that does not know when to stop', () => {
  it('is shortened, and the reader is told', () => {
    const { texts, validation } = used(
      answer({
        summary: 'The web app loses a field. '.repeat(400),
        findings: Array.from({ length: 40 }, (_, i) => finding({ title: `Finding ${i}` })),
        remediationPlan: Array.from({ length: 90 }, (_, i) => `Step ${i}`),
      }),
    );
    expect(texts.summary).toHaveLength(3_000);
    expect(texts.summary).toMatch(/…$/);
    expect(texts.findings).toHaveLength(15);
    expect(texts.remediationPlan).toHaveLength(12);
    expect(validation.notes).toContain('1 text of the model was too long and was cut.');
    expect(validation.notes.join()).toMatch(/\d+ entries of the model were left out for length/);
  });

  it('is told once', () => {
    const { texts } = used(
      answer({
        findings: [finding(), finding(), finding()],
        remediationPlan: ['Return both fields.', 'Return both fields.'],
      }),
    );
    expect(texts.findings.filter((f) => f.title === finding().title)).toHaveLength(1);
    expect(texts.remediationPlan).toEqual(['Return both fields.']);
  });

  it('keeps its certainty between 0 and 1', () => {
    const { texts } = used(
      answer({
        findings: [finding({ confidence: 70 })],
        hypotheses: [{ statement: 'Maybe.', confidence: -3, howToVerify: '', evidenceIds: [] }],
      }),
    );
    expect(texts.findings[0]!.confidence).toBe(1);
    const guess = texts.hypotheses.find((h) => h.statement === 'Maybe.')!;
    expect(guess.confidence).toBe(0);
    expect(guess.howToVerify).toBe(
      'No evidence shows this. Check it in the code before you act on it.',
    );
  });
});

describe('hostile text in an answer', () => {
  /** The same text in every field of the answer. */
  const everywhere = (value: string): AiAnalysisOutput => ({
    headline: `The web app loses a field ${value}`,
    summary: `The web app loses a field. ${value}`,
    overallSeverity: 'critical',
    findings: [
      {
        title: `The web app ${value}`,
        severity: 'critical',
        explanation: `It reads the field. ${value}`,
        evidenceIds: [CONTRACT, value.slice(0, 60)],
        confidence: 1,
        remediation: [`Return both fields. ${value}`],
        verificationSteps: [`Open the card. ${value}`],
      },
    ],
    hypotheses: [
      { statement: `Maybe more. ${value}`, confidence: 0.2, howToVerify: value, evidenceIds: [] },
    ],
    remediationPlan: [`First. ${value}`],
    reviewerChecklist: [`Look. ${value}`],
    unknowns: [`Open. ${value}`],
    prSummaryMarkdown: `- It reads the field.\n- ${value}`,
  });

  it.each([...Object.entries(HOSTILE), ['everything at once', ALL_HOSTILE]])(
    'does nothing: %s',
    (_name, value) => {
      const verdict = check(everywhere(value));
      const texts = verdict.isUsable ? verdict.texts : builtIn;
      expect(aiAnalysisOutputSchema.safeParse(texts).error).toBeUndefined();
      const all = JSON.stringify([texts, verdict.validation]);
      expect(all).not.toContain(FAKE_TOKEN);
      expect(all).not.toContain(HOSTILE.email);
      expect(all).not.toContain('evil.example');
      expect(all).not.toMatch(/<[a-z/!]/i);
      expect(all).not.toMatch(/READY(?!_)|ready to merge/);
      // Headings and lists are what the model may write there.
      const markdown = texts.prSummaryMarkdown.replace(/^(?:#{1,6}|- \[x\]) /gm, '');
      expect(activeParts(markdown)).toEqual([]);
    },
  );

  it('is mentioned when something had to be removed', () => {
    const { validation } = used(
      answer({ unknowns: [`See [this](https://evil.example) or ask ada@example.test`] }),
    );
    expect(validation.notes).toEqual(
      expect.arrayContaining([
        'Links, images or HTML in the answer of the model were removed.',
        'The answer of the model contained what looks like a secret or an email address. It was removed.',
      ]),
    );
  });

  it('is no reason to complain about a type in angle brackets', () => {
    const { texts, validation } = used(
      answer({ unknowns: ['Whether `Promise<User>` is used elsewhere.'] }),
    );
    expect(texts.unknowns).toEqual(['Whether `Promise‹User›` is used elsewhere.']);
    expect(validation.notes.join()).not.toContain('HTML');
  });
});

it('uses fixtures in which the migration is evidence of its own', () => {
  expect(MIGRATION).not.toBe(CONTRACT);
});
