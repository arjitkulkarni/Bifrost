import {
  DEFAULT_RISK_POLICY,
  evidenceDraftSchema,
  formatEvidenceId,
  nodeId,
  type Criticality,
  type EvidenceDraft,
  type EvidenceStatus,
  type RiskAssessmentResult,
  type RunnerCheckKind,
} from '@bifrost/shared';
import { expect } from 'vitest';
import { analyzeChange, assessRisk, extractRepoModel } from '../../src';
import type {
  ChangeAnalysisInput,
  ChangeAnalysisResult,
  FileChange,
  FileMap,
  RepoSnapshot,
} from '../../src';
import { loadExample } from '../extract/helpers';

/**
 * The demo project as the product sees it: two repositories read from examples/, a pull request
 * given as edited files, and the three calls a server makes (extract, analyse, assess).
 */

export const API = 'acme/customer-api';
export const WEB = 'acme/customer-web';
export const BASE_SHA = 'ba5e'.repeat(10);
export const HEAD_SHA = 'cafe'.repeat(10);
const WEB_SHA = 'feed'.repeat(10);

export const apiFiles = loadExample('demo-api');
export const webFiles = loadExample('demo-web');
export const scenario = (name: string): FileMap => loadExample(`scenarios/rename-fullname/${name}`);

/** New content per path; `null` deletes the file. */
export type Edits = Record<string, string | null>;

interface Options {
  /** Repository of the pull request; the other one stays as it is. */
  repo?: typeof API | typeof WEB;
  environmentKeys?: ChangeAnalysisInput['environmentKeys'];
  previewConfigured?: boolean;
  truncated?: { base?: RepoSnapshot['truncated']; head?: RepoSnapshot['truncated'] };
  /** Paths in the file list of the pull request, when it differs from the edited snapshot. */
  reportedChanges?: string[];
}

export interface PullRequest {
  input: ChangeAnalysisInput;
  result: ChangeAnalysisResult;
  /** Files of the PR repository at the head commit. */
  head: FileMap;
}

const snapshot = (
  repoKey: string,
  sha: string,
  files: FileMap,
  truncated?: RepoSnapshot['truncated'],
): RepoSnapshot => ({ repoKey, ref: 'main', sha, files, ...(truncated ? { truncated } : {}) });

export function applyEdits(files: FileMap, edits: Edits): FileMap {
  const next = { ...files };
  for (const [path, text] of Object.entries(edits)) {
    if (text === null) delete next[path];
    else next[path] = text;
  }
  return next;
}

/** The file list a source provider reports for the same edits. */
export function changesOf(repoKey: string, files: FileMap, edits: Edits): FileChange[] {
  return Object.entries(edits).map(([path, text]) => ({
    repoKey,
    path,
    status: text === null ? 'removed' : path in files ? 'modified' : 'added',
  }));
}

/** Runs the pipeline. Every input is frozen, so a step that modified one would throw. */
export function openPullRequest(edits: Edits, options: Options = {}): PullRequest {
  const { repo = API, environmentKeys, previewConfigured = false, truncated } = options;
  const isReported = (path: string) => options.reportedChanges?.includes(path) ?? true;
  const files = repo === API ? apiFiles : webFiles;
  const head = applyEdits(files, edits);
  const base = extractRepoModel(snapshot(repo, BASE_SHA, files, truncated?.base));
  const changed = extractRepoModel(snapshot(repo, HEAD_SHA, head, truncated?.head));
  const other = extractRepoModel(
    repo === API ? snapshot(WEB, WEB_SHA, webFiles) : snapshot(API, WEB_SHA, apiFiles),
  );
  const input = deepFreeze<ChangeAnalysisInput>({
    base: [base, other],
    head: [changed, other],
    changes: changesOf(repo, files, edits).filter((c) => isReported(c.path)),
    prRepoKey: repo,
    baseSha: BASE_SHA,
    headSha: HEAD_SHA,
    ...(environmentKeys ? { environmentKeys } : {}),
    previewConfigured,
  });
  const result = analyzeChange(input);
  expectStorable(result);
  return { input, result, head };
}

export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  Object.values(value).forEach(deepFreeze);
  return value;
}

/** What the database needs: valid drafts, unique keys, and values that come back unchanged. */
export function expectStorable(result: ChangeAnalysisResult): void {
  for (const draft of result.staticEvidence) {
    const parsed = evidenceDraftSchema.safeParse(draft);
    expect(parsed.success, `${draft.key}: ${parsed.error?.message ?? ''}`).toBe(true);
  }
  const keys = result.staticEvidence.map((e) => e.key);
  expect(new Set(keys).size).toBe(keys.length);
  expect(keys).toEqual([...keys].sort());
  expect(JSON.parse(JSON.stringify(result))).toStrictEqual(result);
  expect(keysIn(result).filter((key) => key.startsWith('$'))).toEqual([]);
}

function keysIn(value: unknown): string[] {
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, item]) => [key, ...keysIn(item)]);
}

/**
 * Adds results for every planned runner check and assesses the risk, as the server does after a
 * validation run. Checks pass unless another status is given.
 */
export function assess(
  { input, result }: PullRequest,
  outcomes: Partial<Record<RunnerCheckKind, EvidenceStatus>> = {},
): RiskAssessmentResult & { idOf(key: string): string } {
  const executed = result.plan.checks.map((check) => ({
    key: check.checkId,
    category: check.category,
    status: (check.runnerKind && outcomes[check.runnerKind]) ?? ('passed' as const),
    severity: 'high' as const,
    required: check.required,
    executor: check.executor,
    relatedNodeIds: check.targetNodeIds,
  }));
  const evidence = [...result.staticEvidence, ...executed].map((item, i) => ({
    ...item,
    evidenceId: formatEvidenceId(i + 1),
  }));
  const componentCriticality: Record<string, Criticality> = {};
  for (const { repoKey, config } of input.head)
    for (const c of config?.components ?? [])
      componentCriticality[nodeId.component(repoKey, c.id)] = c.criticality;

  const assessment = assessRisk({
    evidence,
    impact: result.impact,
    componentCriticality,
    policy: DEFAULT_RISK_POLICY,
  });
  return {
    ...assessment,
    idOf: (key) => evidence.find((e) => e.key === key)?.evidenceId ?? `no evidence ${key}`,
  };
}

/** The one draft with this key. */
export function evidence(result: ChangeAnalysisResult, key: string): EvidenceDraft {
  const found = result.staticEvidence.find((e) => e.key === key);
  if (!found) {
    const known = result.staticEvidence.map((e) => e.key).join('\n  ') || 'none';
    throw new Error(`No evidence ${key}; found:\n  ${known}`);
  }
  return found;
}

export const outcome = (e: EvidenceDraft): string =>
  `${e.status}/${e.severity}/${e.required ? 'required' : 'optional'}`;

/** Every evidence item as "key → status", for tests that state the complete result. */
export const summary = (result: ChangeAnalysisResult): Record<string, string> =>
  Object.fromEntries(result.staticEvidence.map((e) => [e.key, e.status]));

/** Replaces text that must occur exactly once, so that a changed example fails loudly. */
export function edit(files: FileMap, path: string, ...pairs: Array<[from: string, to: string]>) {
  let text = files[path];
  if (text === undefined) throw new Error(`${path} does not exist`);
  for (const [from, to] of pairs) {
    if (text.split(from).length !== 2) throw new Error(`"${from}" is not unique in ${path}`);
    text = text.replace(from, () => to);
  }
  return { [path]: text };
}

/** 1-based lines that contain the text. */
export const linesWith = (source: string | undefined, text: string): number[] =>
  (source ?? '').split('\n').flatMap((line, i) => (line.includes(text) ? [i + 1] : []));
