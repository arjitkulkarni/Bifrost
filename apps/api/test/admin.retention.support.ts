import { Types } from 'mongoose';
import {
  AiAnalysis,
  ChangeAnalysis,
  EvidenceRecord,
  PullRequest,
  RiskAssessment,
  ValidationRun,
  type IPullRequest,
} from '../src/db/models';
import type { TestSession } from './helpers';

/** Shared by the tests of the data retention. */

export const DAY = 24 * 3600_000;
export const now = new Date();
/** The last one, in UTC like everything that retention calculates. */
export const midnight = new Date(now.toISOString().slice(0, 10)).getTime();
export const daysAgo = (days: number) => new Date(now.getTime() - days * DAY);
export const DATA = { ChangeAnalysis, ValidationRun, EvidenceRecord, RiskAssessment, AiAnalysis };

let number = 0;
interface Given {
  closedDaysAgo: number | null;
  decided?: boolean;
  /** Age of the stored analysis; by default it is a day older than the closing. */
  analysedDaysAgo?: number;
  projectId?: Types.ObjectId;
}

/** A pull request with one document in every collection that retention looks after. */
export async function pullRequest(session: TestSession, given: Given): Promise<IPullRequest> {
  const { closedDaysAgo, decided = true } = given;
  const closedAt = closedDaysAgo === null ? null : daysAgo(closedDaysAgo);
  const createdAt = daysAgo(given.analysedDaysAgo ?? (closedDaysAgo ?? 0) + 1);
  const ids = Object.fromEntries(Object.keys(DATA).map((name) => [name, new Types.ObjectId()]));
  const _id = new Types.ObjectId();
  number++;
  const doc: IPullRequest = {
    _id,
    organizationId: session.organizationId,
    projectId: given.projectId ?? new Types.ObjectId(),
    repositoryId: new Types.ObjectId(),
    repoKey: 'acme/customer-api',
    repoFullName: 'acme/customer-api',
    number,
    title: `Change ${number}`,
    body: '',
    author: 'ada',
    htmlUrl: null,
    baseBranch: 'main',
    baseSha: 'b'.repeat(40),
    headBranch: 'feature',
    headSha: 'a'.repeat(40),
    fromFork: false,
    githubState: closedAt ? 'merged' : 'open',
    pipelineState: 'reported',
    pipelineError: null,
    latest: {
      headSha: 'a'.repeat(40),
      analysisId: decided ? ids.ChangeAnalysis! : null,
      validationRunId: decided ? ids.ValidationRun! : null,
      assessmentId: decided ? ids.RiskAssessment! : null,
      aiAnalysisId: decided ? ids.AiAnalysis! : null,
      decision: decided ? 'BLOCKED' : null,
      riskScore: decided ? 71 : null,
      riskBand: decided ? 'high' : null,
      impactCoveragePercent: decided ? 80 : null,
      affectedComponents: decided ? 2 : 0,
      decidedAt: decided ? createdAt : null,
    },
    openedAt: createdAt,
    closedAt,
    mergedAt: closedAt,
    mergeSha: closedAt ? 'c'.repeat(40) : null,
    lastEventAt: createdAt,
    createdAt,
    updatedAt: closedAt ?? createdAt,
  };
  await PullRequest.collection.insertOne(doc as never);
  for (const [name, model] of Object.entries(DATA)) {
    await model.collection.insertOne({
      _id: ids[name]!,
      organizationId: session.organizationId,
      pullRequestId: _id,
      // Unique indexes of runs and evidence.
      correlationId: String(ids[name]),
      validationRunId: ids.ValidationRun,
      evidenceId: 'E-001',
      key: 'k',
      createdAt,
    } as never);
  }
  return doc;
}

/** In how many of the five collections a pull request still has data. */
export async function left(pr: IPullRequest): Promise<number> {
  const found = await Promise.all(
    Object.values(DATA).map((model) => model.collection.countDocuments({ pullRequestId: pr._id })),
  );
  return found.filter((n) => n > 0).length;
}

export const reload = async (pr: IPullRequest) => (await PullRequest.findById(pr._id).lean())!;
