import {
  nodeId,
  type BifrostRepoConfig,
  type EvidenceDraft,
  type SecurityEvidenceDetails,
} from '@bifrost/shared';
import { acceptConfig, CONFIG_FILE } from '../extract/core/config';
import { DiagnosticSink } from '../extract/core/diagnostics';
import type { RepoModel } from '../types';
import { listText, MAX_DETAIL_ITEMS, plural, sortedUnique } from './common';
import { weakenedRules } from './manifestChanges';
import { findingOf, sentence, type WeakerRule } from './manifestRules';

/**
 * Does a pull request weaken the rules it is checked with? bifrost.config.json is part of the
 * repository, so whoever changes the code can also remove the check that would fail. The new rules
 * apply at once. That can be fine, and it must not go unnoticed: this is a warning and never blocks.
 */

/** The manifest, or the model of a repository that holds it. Null when there is none. */
export type ManifestVersion = BifrostRepoConfig | Pick<RepoModel, 'config'> | null | undefined;

export interface ManifestPolicyInput {
  repoKey: string;
  base: ManifestVersion;
  head: ManifestVersion;
  baseSha: string;
  headSha: string;
}

export function checkManifestPolicy(input: ManifestPolicyInput): EvidenceDraft | null {
  const base = manifestOf(input.base);
  const head = manifestOf(input.head);
  // Without rules before, nothing can be weaker.
  if (!base) return null;
  const weaker = head ? weakenedRules(input.repoKey, base, head) : [withoutRules(base)];
  return weaker.length > 0 ? evidenceFor(weaker, input) : null;
}

function manifestOf(version: ManifestVersion): BifrostRepoConfig | null {
  const config = version && 'config' in version ? version.config : (version ?? null);
  // A file that the analysis refuses to use has no effect, so it counts as missing here as well.
  return config && acceptConfig(config, new DiagnosticSink());
}

function withoutRules(base: BifrostRepoConfig): WeakerRule {
  const checks = Object.entries(base.checks).flatMap(([name, check]) => (check ? [name] : []));
  const declared = [
    checks.length > 0 && `${plural(checks.length, 'check')} (${checks.join(', ')})`,
    `${plural(base.components.length, 'component')} (${listText(base.components.map((c) => c.id))})`,
    base.preview.routes.length > 0 && plural(base.preview.routes.length, 'preview route'),
    base.env.required.length > 0 && plural(base.env.required.length, 'required variable'),
  ].filter((part) => part !== false);
  return {
    rule: 'config-removed',
    change: `${CONFIG_FILE} was removed or can no longer be read`,
    detail: `It declared ${listText(declared, declared.length)}. None of this applies any more.`,
  };
}

/** Evidence text stays readable: the details hold every change. */
const MAX_NAMED = 5;
const MAX_TITLE = 140;

function evidenceFor(weaker: WeakerRule[], input: ManifestPolicyInput): EvidenceDraft {
  const { repoKey, baseSha, headSha } = input;
  const findings = weaker.slice(0, MAX_DETAIL_ITEMS).map(findingOf);
  const details: SecurityEvidenceDetails = { scannedFiles: 1, findings };
  const isOne = weaker.length === 1;
  const changes = weaker.slice(0, MAX_NAMED).map((w) => w.change);
  const hidden = weaker.length - changes.length;

  return {
    key: `manifest:${repoKey}`,
    category: 'security',
    checkName: 'Repository rules',
    status: 'warning',
    severity: 'high',
    required: false,
    executor: 'static',
    title: titleOf(weaker),
    summary: [
      isOne
        ? findings[0]!.message
        : `${sentence(changes.join('; '))}${hidden > 0 ? `; and ${hidden} more` : ''}.`,
      weaker.length > findings.length &&
        `The details list the first ${findings.length} of ${weaker.length} changes.`,
      'This pull request is already checked with the new rules. Approve it only if the change is intended, for example because the code behind a rule is gone as well.',
    ]
      .filter(Boolean)
      .join(' '),
    source: { repoKey, file: CONFIG_FILE, baseSha, headSha },
    details: { ...details },
    relatedNodeIds: sortedUnique([
      nodeId.repository(repoKey),
      ...weaker.slice(0, MAX_DETAIL_ITEMS).flatMap((w) => w.nodeIds ?? []),
    ]),
    reproduce: {
      description: `Compare ${CONFIG_FILE} at commit ${baseSha.slice(0, 7)} with commit ${headSha.slice(0, 7)}.`,
    },
  };
}

function titleOf(weaker: readonly WeakerRule[]): string {
  if (weaker.length > 1) return `${weaker.length} rules in ${CONFIG_FILE} became weaker`;
  const { change } = weaker[0]!;
  if (change.startsWith(CONFIG_FILE)) return change;
  return change.length <= MAX_TITLE
    ? `${CONFIG_FILE}: ${change}`
    : `A rule in ${CONFIG_FILE} became weaker`;
}
