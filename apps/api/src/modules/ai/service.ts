import type { Types } from 'mongoose';
import { AI_PROMPT_VERSION } from '@bifrost/shared';
import { getConfig } from '../../config/env';
import { providers } from '../../context';
import {
  Organization,
  PullRequest,
  Repository,
  RiskAssessment,
  type IAiAnalysis,
  type IOrganization,
  type IPullRequest,
  type IRepository,
  type IRiskAssessment,
} from '../../db/models';
import { enqueue } from '../../jobs/queue';
import type { JobPayloads } from '../../jobs/types';
import { hmacSha256Hex, sha256Hex } from '../../lib/crypto';
import { logger } from '../../lib/logger';
import { currentResult } from '../pullRequests/current';
import { builtInDraft, copyOf, interimDraft, utc } from './drafts';
import { explainFacts, type Explanation } from './explain';
import { loadFacts, type ExplanationFacts } from './facts';
import { AiProviderError } from './grokError';
import { buildModelInput, type ModelInput } from './modelInput';
import { estimateCostUsd } from './pricing';
import { modelText } from './safeText';
import { AI_OUTPUT_JSON_SCHEMA, AI_OUTPUT_SCHEMA_NAME } from './schema';
import {
  findAnswer,
  findFinished,
  limitedUntil,
  linkExplanation,
  rowIdOf,
  saveExplanation,
  type Draft,
} from './store';
import { checkAnswer } from './validate';

/**
 * Explains a stored decision in words. It never makes one, and nothing waits for it.
 *
 * A language model is asked when the organisation allows it, the server has a key and the daily
 * limit is not used up. In every other case, and whenever something goes wrong, the explanation is
 * put together from the evidence by fixed rules, and `error` says why.
 */

export type ExplainResult =
  { skipped: string } | { explanationId: string; source: IAiAnalysis['source'] };

interface Work {
  rowId: Types.ObjectId;
  assessment: IRiskAssessment;
  facts: ExplanationFacts;
  builtIn: Explanation;
  /** Null when the question could not be put together. The built-in text does not need it. */
  input: ModelInput | null;
  inputHash: string;
  force: boolean;
}

export async function explainAssessment(
  { assessmentId, force = false }: JobPayloads['ai.explain'],
  jobId: string,
): Promise<ExplainResult> {
  const assessment = await RiskAssessment.findById(assessmentId).lean<IRiskAssessment>();
  if (!assessment) return { skipped: 'The assessment was deleted.' };
  const pullRequest = await PullRequest.findOne({
    _id: assessment.pullRequestId,
    organizationId: assessment.organizationId,
  }).lean<IPullRequest>();
  const isCurrent =
    pullRequest && String(currentResult(pullRequest)?.assessmentId) === String(assessment._id);
  if (!isCurrent) return { skipped: 'Another result has taken its place.' };

  const rowId = rowIdOf(jobId);
  const finished = await findFinished(rowId, assessment, force);
  if (finished) {
    await linkExplanation(finished._id, assessment);
    await publish(pullRequest, finished._id, finished.source, force);
    return { explanationId: String(finished._id), source: finished.source };
  }

  const facts = await loadFacts(pullRequest, assessment);
  const input = inputFrom(facts);
  const inputHash = input?.inputHash ?? sha256Hex(`no input:${assessmentId}`);
  const work: Work = {
    rowId,
    assessment,
    facts,
    builtIn: explainFacts(facts),
    input,
    inputHash,
    force,
  };
  const draft = await write(work);
  await saveExplanation(rowId, assessment, inputHash, draft);
  await publish(pullRequest, rowId, draft.source, force);
  return { explanationId: String(rowId), source: draft.source };
}

function inputFrom(facts: ExplanationFacts): ModelInput | null {
  try {
    return buildModelInput(facts);
  } catch (err) {
    logger.error({ err }, 'the question for the model could not be put together');
    return null;
  }
}

async function write(work: Work): Promise<Draft> {
  const { assessment, builtIn, input, inputHash, force } = work;
  const { organizationId } = assessment;
  const { XAI_MODEL, AI_DAILY_LIMIT_PER_ORG: limit } = getConfig();
  const organization = await Organization.findById(organizationId)
    .select('settings')
    .lean<Pick<IOrganization, 'settings'>>();
  if (!organization?.settings.aiEnabled) {
    return builtInDraft(
      builtIn,
      'The language model is switched off for this organisation. An admin can switch it on in the settings.',
    );
  }
  if (!providers().ai().isConfigured()) {
    return builtInDraft(
      builtIn,
      'No language model is connected, because XAI_API_KEY is not set on this server.',
    );
  }
  const until = await limitedUntil(organizationId, limit);
  if (until) {
    return builtInDraft(
      builtIn,
      limit === 0
        ? 'This server does not use the language model, because AI_DAILY_LIMIT_PER_ORG is 0.'
        : `The ${limit} explanations by Grok that this organisation can have in 24 hours are used up. The next one is possible from ${utc(until)}.`,
    );
  }
  if (!input) {
    return builtInDraft(
      builtIn,
      'The evidence of this pull request has a form that cannot be sent to the language model.',
    );
  }
  const model = organization.settings.aiModel || XAI_MODEL;
  const question = { inputHash, model, promptVersion: AI_PROMPT_VERSION };
  const earlier = force ? null : await findAnswer(assessment, question);
  if (earlier) return copyOf(earlier);

  // The answer can take minutes. Until it is there, people read the built-in explanation.
  if (!force) {
    await saveExplanation(work.rowId, assessment, inputHash, interimDraft(builtIn));
  }
  return askModel(work, input, model);
}

async function askModel(work: Work, input: ModelInput, model: string): Promise<Draft> {
  const { facts, builtIn, assessment } = work;
  try {
    const result = await providers()
      .ai()
      .generate({
        system: input.system,
        user: input.user,
        jsonSchema: AI_OUTPUT_JSON_SCHEMA,
        schemaName: AI_OUTPUT_SCHEMA_NAME,
        model,
        safetyIdentifier: pseudonym(assessment.organizationId),
      });
    const verdict = checkAnswer(result.output, facts, input, builtIn.texts);
    if (!verdict.isUsable) {
      logger.warn({ model: result.model, reason: verdict.reason }, 'answer of the model not used');
      return builtInDraft(builtIn, verdict.reason, { ...verdict.validation, modelAnswered: true });
    }
    return {
      source: 'grok',
      model: result.model,
      promptVersion: AI_PROMPT_VERSION,
      texts: verdict.texts,
      validation: {
        ...verdict.validation,
        notes: [...input.notes, ...verdict.validation.notes],
      },
      usage: {
        ...result.usage,
        estimatedCostUsd: estimateCostUsd(result.model, result.usage).costUsd,
        latencyMs: result.latencyMs,
        attempts: result.attempts,
      },
      error: null,
    };
  } catch (err) {
    if (err instanceof AiProviderError) {
      return builtInDraft(builtIn, err.message, err.wasAnswered ? { modelAnswered: true } : {});
    }
    // Not a failure the provider knows. Its text may hold anything, so it is cleaned first.
    const reason = modelText(err instanceof Error ? err.message : String(err), 300);
    logger.error({ reason }, 'explanation by the model failed unexpectedly');
    return builtInDraft(
      builtIn,
      `The language model could not be used: ${reason || 'unknown error'}`,
    );
  }
}

/** The comment on GitHub quotes the model, so it has to follow when that text comes or goes. */
async function publish(
  { _id, organizationId, repositoryId, headSha }: IPullRequest,
  explanationId: Types.ObjectId,
  source: IAiAnalysis['source'],
  force: boolean,
): Promise<void> {
  if (source !== 'grok' && !force) return;
  const repository = await Repository.findOne({ _id: repositoryId, organizationId })
    .select('provider')
    .lean<Pick<IRepository, 'provider'>>();
  if (repository?.provider !== 'github') return;
  await enqueue(
    'github.publish',
    { pullRequestId: String(_id), headSha },
    {
      organizationId: String(organizationId),
      dedupeKey: `publish:${String(_id)}:explanation:${String(explanationId)}`,
    },
  );
}

/** xAI wants to tell customers apart. It does not need to know which ones they are. */
const pseudonym = (organizationId: Types.ObjectId): string =>
  hmacSha256Hex(getConfig().encryptionKey.toString('hex'), `xai:${String(organizationId)}`).slice(
    0,
    32,
  );
