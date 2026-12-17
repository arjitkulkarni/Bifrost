import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Types } from 'mongoose';
import { AI_PROMPT_VERSION } from '@bifrost/shared';
import { setConfigForTests } from '../src/config/env';
import { AiAnalysis, Organization, RiskAssessment, type IAiAnalysis } from '../src/db/models';
import { logger } from '../src/lib/logger';
import { BUILT_IN_VERSION, explainFacts } from '../src/modules/ai/explain';
import { AiProviderError } from '../src/modules/ai/grokError';
import { buildModelInput } from '../src/modules/ai/modelInput';
import { AI_OUTPUT_JSON_SCHEMA } from '../src/modules/ai/schema';
import type { StoredValidation } from '../src/modules/ai/store';
import {
  FAKE_TOKEN,
  RENAME,
  createPull,
  createStage,
  reload,
  sha,
  storeResult,
  type Stage,
  type Stored,
} from './ai.fixtures';
import { explain, explanationOf, explanations, goodAnswer } from './ai.support';
import { loadAllJobHandlers, resetDatabase } from './helpers';
import { fakes, resetFakes } from './setup';

let stage: Stage;
let stored: Stored;

beforeAll(loadAllJobHandlers);
beforeEach(async () => {
  await resetDatabase();
  resetFakes();
  setConfigForTests({ XAI_MODEL: 'grok-4.3', AI_DAILY_LIMIT_PER_ORG: '50' });
  stage = await createStage();
  stored = await storeResult(await createPull(stage), { edits: RENAME });
});

const connectModel = (): void => {
  fakes.ai.configured = true;
  fakes.ai.respond = () => goodAnswer(stored.facts);
};
const settings = (set: Record<string, unknown>) =>
  Organization.updateOne(
    { _id: stage.organizationId },
    { $set: Object.fromEntries(Object.entries(set).map(([k, v]) => [`settings.${k}`, v])) },
  );
async function explained(force = false): Promise<IAiAnalysis> {
  const job = await explain(stored.assessment, force);
  expect(job.status).toBe('succeeded');
  return explanationOf(job);
}
const validationOf = (row: IAiAnalysis) => row.validation as StoredValidation;

/** An explanation that was paid for some time ago. */
const paid = (hoursAgo: number, overrides: Partial<IAiAnalysis> = {}) =>
  AiAnalysis.collection.insertOne({
    organizationId: stage.organizationId,
    source: 'grok',
    validation: {},
    createdAt: new Date(Date.now() - hoursAgo * 3_600_000),
    ...overrides,
  });

describe('without the language model', () => {
  const builtIn = () => explainFacts(stored.facts).texts;

  it('explains by fixed rules and says what would have to be done', async () => {
    const row = await explained();
    expect(row).toMatchObject({
      ...builtIn(),
      source: 'deterministic',
      model: null,
      usage: null,
      promptVersion: BUILT_IN_VERSION,
      decisionAtGeneration: 'BLOCKED',
      headSha: stored.pull.headSha,
      error: 'No language model is connected, because XAI_API_KEY is not set on this server.',
    });
    expect(row.validation.notes).toContain('Written by fixed rules from the evidence.');
    expect((await reload(stored.pull)).latest.aiAnalysisId).toEqual(row._id);
  });

  it('respects the switch of the organisation before anything else', async () => {
    connectModel();
    await settings({ aiEnabled: false });
    setConfigForTests({ AI_DAILY_LIMIT_PER_ORG: '0' });
    const row = await explained(true);
    expect(row.source).toBe('deterministic');
    expect(row.error).toBe(
      'The language model is switched off for this organisation. An admin can switch it on in the settings.',
    );
    expect(fakes.ai.inputs).toEqual([]);
  });

  it('keeps to the daily limit and says when the next one is possible', async () => {
    connectModel();
    setConfigForTests({ AI_DAILY_LIMIT_PER_ORG: '3' });
    const oldest = new Date(Date.now() - 20 * 3_600_000);
    await paid(20, { createdAt: oldest });
    await paid(2);
    // An answer that could not be used was paid for as well.
    await paid(1, { source: 'deterministic', validation: { modelAnswered: true } as never });
    const row = await explained();
    expect(row.source).toBe('deterministic');
    const next = new Date(oldest.getTime() + 24 * 3_600_000).toISOString();
    expect(row.error).toBe(
      `The 3 explanations by Grok that this organisation can have in 24 hours are used up. The next one is possible from ${next.slice(0, 16).replace('T', ' ')} UTC.`,
    );
    expect(fakes.ai.inputs).toEqual([]);
  });

  it('does not count what was free, is older than a day, or belongs to others', async () => {
    connectModel();
    setConfigForTests({ AI_DAILY_LIMIT_PER_ORG: '1' });
    await paid(25);
    await paid(1, { validation: { reusedFrom: 'x' } as never });
    await paid(1, { source: 'deterministic' });
    await paid(1, { organizationId: new Types.ObjectId() });
    expect((await explained()).source).toBe('grok');
  });

  it('is what a limit of 0 means', async () => {
    connectModel();
    setConfigForTests({ AI_DAILY_LIMIT_PER_ORG: '0' });
    expect((await explained()).error).toBe(
      'This server does not use the language model, because AI_DAILY_LIMIT_PER_ORG is 0.',
    );
    expect(fakes.ai.inputs).toEqual([]);
  });

  it('asks nothing when the stored result cannot be put into a question', async () => {
    connectModel();
    const spy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    await RiskAssessment.collection.updateOne(
      { _id: stored.assessment._id },
      { $set: { 'factors.$[].rationale': null, 'factors.$[].contribution': 5 } },
    );
    const row = await explained();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    expect(row.source).toBe('deterministic');
    expect(row.error).toBe(
      'The evidence of this pull request has a form that cannot be sent to the language model.',
    );
    expect(row.headline).toBe(builtIn().headline);
    expect(fakes.ai.inputs).toEqual([]);
  });
});

describe('with the language model', () => {
  beforeEach(connectModel);

  it('shows its checked answer, and what it cost', async () => {
    const row = await explained();
    expect(row).toMatchObject({
      source: 'grok',
      model: 'grok-4.3',
      promptVersion: AI_PROMPT_VERSION,
      decisionAtGeneration: 'BLOCKED',
      headline: goodAnswer(stored.facts).headline,
      summary: goodAnswer(stored.facts).summary,
      error: null,
      usage: {
        inputTokens: 1_200,
        outputTokens: 400,
        reasoningTokens: 0,
        cachedInputTokens: 0,
        estimatedCostUsd: 0.0025,
        latencyMs: 12,
        attempts: 1,
      },
    });
    expect(validationOf(row).isInterim).toBeUndefined();
    expect((await reload(stored.pull)).latest.aiAnalysisId).toEqual(row._id);
    expect(await explanations(stored.assessment)).toHaveLength(1);
  });

  it('sends the stored result and a pseudonym, and nothing about people', async () => {
    await explained();
    const [input, ...others] = fakes.ai.inputs;
    expect(others).toEqual([]);
    const { system, user } = buildModelInput(stored.facts);
    expect(input).toMatchObject({ system, user, model: 'grok-4.3' });
    expect(input!.jsonSchema).toBe(AI_OUTPUT_JSON_SCHEMA);
    expect(input!.safetyIdentifier).toMatch(/^[0-9a-f]{32}$/);
    const sent = JSON.stringify(input);
    for (const secret of [
      String(stage.organizationId),
      String(stage.owner.userId),
      stage.owner.email,
      stored.pull.body,
      stored.pull.author,
      stored.pull.headBranch,
      stored.pull.htmlUrl,
    ]) {
      expect(secret).toBeTruthy();
      expect(sent).not.toContain(`"${secret}"`);
      if (secret!.length > 4) expect(sent).not.toContain(secret);
    }
  });

  it('asks the model that the organisation has chosen', async () => {
    await settings({ aiModel: 'grok-4.7' });
    const row = await explained();
    expect(fakes.ai.inputs[0]!.model).toBe('grok-4.7');
    expect(row.model).toBe('grok-4.7');
  });

  it.each([
    ['a text that is not JSON', null, 'The answer of the model was not valid JSON'],
    ['another form', { headline: 'x' }, 'The answer of the model did not have the agreed form'],
    [
      'another decision',
      { headline: 'This is ready to merge' },
      'its headline said something else than the decision BLOCKED',
    ],
  ])('falls back for %s, which counts as paid', async (_name, change, error) => {
    setConfigForTests({ AI_DAILY_LIMIT_PER_ORG: '1' });
    fakes.ai.respond = () =>
      change && 'headline' in change && change.headline !== 'x'
        ? goodAnswer(stored.facts, change)
        : change;
    vi.spyOn(fakes.ai, 'generate').mockImplementationOnce((input) =>
      Promise.resolve({
        output: fakes.ai.respond!(input),
        rawText: '',
        model: 'grok-4.3',
        usage: { inputTokens: 1, outputTokens: 1, reasoningTokens: 0, cachedInputTokens: 0 },
        latencyMs: 1,
        attempts: 1,
      }),
    );
    const row = await explained();
    expect(row.source).toBe('deterministic');
    expect(row.model).toBeNull();
    expect(row.usage).toBeNull();
    expect(row.error).toContain(error);
    expect(row.validation.notes[0]).toBe(row.error);
    expect((await explained(true)).error).toContain('are used up');
  });

  it.each([
    ['rate_limited', false],
    ['timeout', false],
    ['authentication', false],
    ['truncated', true],
    ['refused', true],
  ] as const)('falls back when the provider reports %s', async (kind, isPaid) => {
    fakes.ai.error = new AiProviderError(kind, `What happened: ${kind}.`);
    const row = await explained();
    expect(row).toMatchObject({ source: 'deterministic', model: null, usage: null });
    expect(row.error).toBe(`What happened: ${kind}.`);
    expect(Boolean(validationOf(row).modelAnswered)).toBe(isPaid);
    expect(row.headline).toBe(explainFacts(stored.facts).texts.headline);
  });

  it('survives an unknown error and cleans its text', async () => {
    const spy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    fakes.ai.error = new Error(`Socket <b>closed</b> for ${FAKE_TOKEN}`);
    const row = await explained();
    expect(row.error).toBe('The language model could not be used: Socket closed for [REDACTED]');
    expect(JSON.stringify(spy.mock.calls)).not.toContain(FAKE_TOKEN);
    spy.mockRestore();
  });

  it('tells the reader what the model was not shown', async () => {
    fakes.ai.respond = () => goodAnswer(stored.facts);
    await RiskAssessment.updateOne(
      { _id: stored.assessment._id },
      { $set: { decisionReasons: Array.from({ length: 25 }, (_, i) => `Reason ${i}`) } },
    );
    expect((await explained()).validation.notes).toContain(
      'Not shown to the model: 5 more reasons for the decision.',
    );
  });
});

describe('the same result again', () => {
  beforeEach(connectModel);

  /** A push that changes nothing about the result. */
  async function nextCommit(): Promise<void> {
    const pull = await reload(stored.pull);
    const headSha = sha('a later commit');
    await Promise.all([
      Organization.db
        .collection('pullrequests')
        .updateOne({ _id: pull._id }, { $set: { headSha } }),
    ]);
    stored = await storeResult({ ...pull, headSha }, { edits: RENAME });
  }

  it('is explained by the answer that is there already, for free', async () => {
    const first = await explained();
    await nextCommit();
    const second = await explained();
    expect(fakes.ai.inputs).toHaveLength(1);
    expect(second._id).not.toEqual(first._id);
    expect(second).toMatchObject({
      source: 'grok',
      model: 'grok-4.3',
      headline: first.headline,
      findings: first.findings,
      headSha: stored.pull.headSha,
      assessmentId: stored.assessment._id,
      usage: null,
      error: null,
    });
    expect(validationOf(second).reusedFrom).toBe(String(first._id));
    expect(second.validation.notes.join()).toMatch(
      /Grok wrote this for the same result on \d{4}-\d\d-\d\d \d\d:\d\d UTC\. The model was not asked again\./,
    );

    await nextCommit();
    const third = await explained();
    expect(validationOf(third).reusedFrom).toBe(String(first._id));
    expect(third.validation.notes.filter((n) => n.startsWith('Grok wrote this'))).toHaveLength(1);
  });

  it('is explained anew on request', async () => {
    await explained();
    const again = await explained(true);
    expect(fakes.ai.inputs).toHaveLength(2);
    expect(validationOf(again).reusedFrom).toBeUndefined();
    expect((await reload(stored.pull)).latest.aiAnalysisId).toEqual(again._id);
  });

  it.each([
    ['another model', { model: 'grok-4.7' }],
    ['other rules', { promptVersion: 'integration-analysis@0.9.0' }],
    ['another question', { inputHash: 'x' }],
    ['another pull request', { pullRequestId: new Types.ObjectId() }],
    ['another organisation', { organizationId: new Types.ObjectId() }],
  ])('does not take the answer of %s', async (_name, change) => {
    const first = await explained();
    await AiAnalysis.collection.updateOne({ _id: first._id }, { $set: change });
    await nextCommit();
    expect(validationOf(await explained()).reusedFrom).toBeUndefined();
    expect(fakes.ai.inputs).toHaveLength(2);
  });

  it('counts the limit first, as the order of the checks demands', async () => {
    await explained();
    setConfigForTests({ AI_DAILY_LIMIT_PER_ORG: '1' });
    await nextCommit();
    expect((await explained()).error).toContain('are used up');
  });
});
