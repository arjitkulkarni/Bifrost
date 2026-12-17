import { nodeId, type EvidenceDraft, type SourceLocation } from '@bifrost/shared';
import type { ChangeAnalysisInput, RepoModel } from '../types';
import { toPosix } from '../util/paths';
import {
  compareText,
  findRepo,
  listText,
  locationText,
  MAX_DETAIL_ITEMS,
  plural,
  sortedUnique,
} from './common';
import {
  changedKeys,
  knownEnvironments,
  type ChangedKey,
  type KnownEnvironment,
} from './environmentKeys';

/**
 * Environment check: do the variables this pull request starts to rely on exist where the code
 * will run? Only names are compared. Values are never read, and never appear in evidence.
 */

export interface EnvironmentCheckInput {
  base: RepoModel[];
  head: RepoModel[];
  prRepoKey: string;
  environmentKeys?: ChangeAnalysisInput['environmentKeys'];
  baseSha: string;
  headSha: string;
}

const CONFIG_FILE = 'bifrost.config.json';
/** A variable missing on a developer's machine is a nuisance; missing in production is an outage. */
const DEVELOPMENT_ENVIRONMENT = /^(?:dev|development|local|test|testing)$/i;

export function checkEnvironment(input: EnvironmentCheckInput): EvidenceDraft[] {
  const head = findRepo(input.head, input.prRepoKey);
  if (!head) return [];
  const keys = changedKeys(findRepo(input.base, input.prRepoKey), head);
  const environments = knownEnvironments(head, input.environmentKeys);

  const drafts: EvidenceDraft[] = [];
  for (const key of keys) {
    const draft = keyEvidence(key, environments, head, input);
    if (draft) drafts.push(draft);
  }
  // Removing a declaration does not change what is set in the environments.
  const relied = keys.filter((k) => k.reason !== 'no_longer_declared');
  if (environments.length === 0 && relied.length > 0) drafts.push(notRunEvidence(relied, input));
  return drafts.sort((a, b) => compareText(a.key, b.key));
}

function keyEvidence(
  key: ChangedKey,
  environments: KnownEnvironment[],
  head: RepoModel,
  input: EnvironmentCheckInput,
): EvidenceDraft | null {
  const { prRepoKey } = input;
  const compared = key.reason === 'no_longer_declared' ? [] : environments;
  const missing = compared.filter((e) => !e.keys.has(key.name)).map((e) => e.name);

  // Declared, but no environment to compare with: the single not_run item speaks for it.
  if (key.declaration !== 'none' && compared.length === 0) return null;

  const status =
    key.declaration === 'none'
      ? 'warning'
      : key.declaration === 'required' && missing.length > 0
        ? 'failed'
        : 'passed';
  const missingWhereDeployed = missing.some((name) => !DEVELOPMENT_ENVIRONMENT.test(name));

  return {
    ...commonParts(input, key.references[0]),
    key: `environment:${prRepoKey}:${key.name}`,
    status,
    severity:
      status === 'passed'
        ? 'info'
        : status === 'failed' && missingWhereDeployed
          ? 'high'
          : 'medium',
    required: status === 'failed',
    title: titleFor(status, key, missing),
    summary: `${usageText(key, prRepoKey)} ${verdictText(key, missing, compared, head)} Only variable names were compared, never values.`,
    details: {
      variable: key.name,
      reason: key.reason,
      declaration: key.declaration,
      environments: compared.map((e) => ({
        name: e.name,
        defined: e.keys.has(key.name),
        source: e.source,
      })),
      missingIn: missing,
      references: key.references
        .slice(0, MAX_DETAIL_ITEMS)
        .map((r) => ({ file: r.file, line: r.line })),
      referencesTotal: key.references.length,
    },
    relatedNodeIds: relatedNodes(key, status, missing, head),
    reproduce: {
      description:
        status === 'warning'
          ? `Search the repository for ${key.name}, then add it to env.required or env.optional in ${CONFIG_FILE}.`
          : `List the variable names set in ${listText(compared.map((e) => e.name))} and look for ${key.name}.`,
    },
  };
}

function commonParts(input: EnvironmentCheckInput, reference?: SourceLocation) {
  const { prRepoKey: repoKey, baseSha, headSha } = input;
  // A key without any use in code is there because the manifest declares it.
  const place = reference ? { file: reference.file, line: reference.line } : { file: CONFIG_FILE };
  return {
    category: 'environment',
    checkName: 'Environment variables',
    executor: 'static',
    source: { repoKey, ...place, baseSha, headSha },
  } as const;
}

function relatedNodes(
  key: ChangedKey,
  status: 'failed' | 'warning' | 'passed',
  missing: string[],
  head: RepoModel,
): string[] {
  const ids = [nodeId.envVar(head.repoKey, key.name)];
  // That a variable is set says nothing about the code reading it, so a pass links to the variable only.
  if (status !== 'passed') {
    const migrations = new Set(head.migrations.map((m) => toPosix(m.file)));
    for (const r of key.references) {
      const file = toPosix(r.file);
      const id = migrations.has(file) ? nodeId.migration : nodeId.module;
      ids.push(id(head.repoKey, file));
    }
  }
  if (status === 'failed') {
    const declared = new Set(Object.keys(head.config?.env.environments ?? {}));
    for (const name of missing) {
      if (declared.has(name)) ids.push(nodeId.environment(head.repoKey, name));
    }
  }
  return sortedUnique(ids);
}

function titleFor(
  status: 'failed' | 'warning' | 'passed',
  key: ChangedKey,
  missing: string[],
): string {
  if (status === 'failed') return `${key.name} is not set in ${listText(missing)}`;
  if (status === 'warning') return `${key.name} is not declared in ${CONFIG_FILE}`;
  return missing.length > 0
    ? `${key.name} is optional and not set in ${listText(missing)}`
    : `${key.name} is set in every known environment`;
}

function usageText(key: ChangedKey, repoKey: string): string {
  const places = [...new Set(key.references.map((r) => locationText(r, repoKey)))];
  switch (key.reason) {
    case 'newly_referenced':
      return `This pull request starts to use ${key.name} at ${listText(places)}.`;
    case 'newly_required':
      return `This pull request declares ${key.name} as required${places.length > 0 ? `; it is used at ${listText(places)}` : ''}.`;
    case 'no_longer_declared':
      return `This pull request removes ${key.name} from ${CONFIG_FILE}, but code still uses it at ${listText(places)}.`;
    case 'newly_absent':
      return `This pull request changes which variables the environments in ${CONFIG_FILE} list, and ${key.name} is not in every list${places.length > 0 ? `; it is used at ${listText(places)}` : ''}.`;
  }
}

function verdictText(
  key: ChangedKey,
  missing: string[],
  compared: KnownEnvironment[],
  head: RepoModel,
): string {
  const availability =
    missing.length > 0
      ? `It is not set in ${listText(missing)}.`
      : compared.length > 0
        ? `It is set in ${listText(compared.map((e) => e.name))}.`
        : '';
  switch (key.declaration) {
    case 'required':
      return `It is declared as required. ${availability}`;
    case 'optional':
      return `It is declared as optional, so it may be absent. ${availability}`;
    case 'none': {
      const undeclared = head.config
        ? 'It is listed neither as required nor as optional, so whether the code works without it is not known.'
        : `The repository has no readable ${CONFIG_FILE}, so there is no list of expected variables.`;
      return availability ? `${undeclared} ${availability}` : undeclared;
    }
  }
}

function notRunEvidence(keys: ChangedKey[], input: EnvironmentCheckInput): EvidenceDraft {
  const names = keys.map((k) => k.name);
  const verb = names.length === 1 ? 'is' : 'are';
  const reference = keys.find((k) => k.references.length > 0)?.references[0];
  return {
    ...commonParts(input, reference),
    key: `environment:${input.prRepoKey}`,
    status: 'not_run',
    severity: 'medium',
    required: false,
    title: `Not checked: whether ${plural(names.length, 'variable')} ${verb} set`,
    summary: `This pull request relies on ${listText(names)}, but the variable names of its environments are not known, so nothing was compared. Connect a deployment provider, or list the names under env.environments in ${CONFIG_FILE}.`,
    details: { variables: names.slice(0, MAX_DETAIL_ITEMS), variablesTotal: names.length },
    relatedNodeIds: sortedUnique(names.map((n) => nodeId.envVar(input.prRepoKey, n))),
    reproduce: {
      description: `Check in each environment that ${listText(names)} ${verb} set before releasing.`,
    },
  };
}
