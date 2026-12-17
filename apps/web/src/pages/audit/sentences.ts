import type { Decision } from '@bifrost/shared';
import { DECISION_LOOK } from '@/components/ui/StatusBadge';
import { formatDate, humanize, pluralize, shortSha } from '@/lib/format';
import { fieldWords } from './labels';

/**
 * One sentence for every action, and a second line with the facts that explain it. The titles say
 * what happened and not who did it, because the person has a place of their own next to them.
 */

/** The metadata of an entry, read without trusting it: it can be older than this version. */
export interface Facts {
  text: (key: string) => string;
  list: (key: string) => string[];
  value: (key: string) => unknown;
  /** The sample workspace says what a person would see happen, but it sends nothing anywhere. */
  isLive: boolean;
}
export type Sentence = (facts: Facts) => readonly [title: string, detail?: string];

const inWords = new Intl.ListFormat('en-GB', { type: 'conjunction' });
const and = (items: readonly string[]) => inWords.format(items);
const sentenceCase = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const lower = (text: string) => humanize(text).toLowerCase();
const changedFields = (f: Facts) => sentenceCase(and(f.list('changed').map(fieldWords)));

/** "customer-api #184". The owner is among the facts below the title. */
const pull = (f: Facts) =>
  `${f.text('repository').split('/').pop() || 'a repository'} #${String(f.value('number') ?? '?')}`;
const commit = (f: Facts) => (f.text('headSha') ? `commit ${shortSha(f.text('headSha'))}` : '');

const decision = (value: unknown) =>
  DECISION_LOOK[value as Decision]?.label ?? humanize(String(value ?? 'no decision'));

const REVIEW: Record<string, string> = {
  approve: 'Approved',
  request_changes: 'Requested changes on',
  block: 'Blocked by hand:',
  override_approve: 'Overrode the decision and approved',
};

const TRIGGER: Record<string, string> = {
  webhook: 'reported by GitHub',
  manual: 'asked for by hand',
  rerun: 'asked for again',
};

const ABOUT_PULL_REQUESTS: Record<string, Sentence> = {
  'analysis.requested': (f) => [
    f.text('trigger') === 'rerun'
      ? `Asked to check ${pull(f)} again`
      : `Asked for an analysis of ${pull(f)}`,
    sentenceCase(commit(f)),
  ],
  'pull_request.synchronized': (f) => [
    `New commit on ${pull(f)}`,
    f.text('message') || sentenceCase(commit(f)),
  ],
  'validation.started': (f) => [
    `Started validation of ${pull(f)}`,
    sentenceCase([commit(f), TRIGGER[f.text('trigger')]].filter(Boolean).join(', ')),
  ],
  'decision.recorded': (f) => [
    `${decision(f.value('decision'))}: ${pull(f)}`,
    [
      f.value('score') === undefined || f.value('score') === null
        ? ''
        : `Risk score ${String(f.value('score'))}`,
      commit(f) && `at ${commit(f)}`,
    ]
      .filter(Boolean)
      .join(', '),
  ],
  'pipeline.failed': (f) => [`The analysis of ${pull(f)} failed`, f.text('reason')],
  'approval.recorded': (f) => [
    `${REVIEW[f.text('action')] ?? 'Reviewed'} ${pull(f)}`,
    sentenceCase(
      [
        f.value('decision')
          ? `the decision was ${decision(f.value('decision')).toLowerCase()}`
          : 'there was no decision',
        commit(f) && `at ${commit(f)}`,
      ]
        .filter(Boolean)
        .join(', '),
    ),
  ],
  'explanation.requested': (f) => [
    `Asked for a new explanation of ${pull(f)}`,
    sentenceCase(commit(f)),
  ],
  'evidence.overridden': (f) => [
    `Set ${f.text('evidenceId')} to ${lower(f.text('status'))} on ${pull(f)}`,
    `It was reported as ${lower(f.text('reported'))}. The decision is now ${decision(f.value('decisionAfter')).toLowerCase()}`,
  ],
  'pull_request.closed': (f) => [
    f.value('merged') === true ? `Merged ${pull(f)}` : `Closed ${pull(f)} without merging it`,
  ],
  'release.created': (f) => [
    `Released ${pull(f)}`,
    f.text('mergeSha') && `Merged as commit ${shortSha(f.text('mergeSha'))}`,
  ],
  'release.outcome_recorded': (f) => {
    const [now, before] = [lower(f.text('outcome')), f.text('previous')];
    if (!before || before === 'pending')
      return [`Recorded ${now} for the release of ${pull(f)}`, 'The first outcome of this release'];
    if (before === f.text('outcome'))
      return [`Edited the outcome of ${pull(f)}`, `Still ${now}, with another note or link`];
    return [`Corrected the outcome of ${pull(f)} to ${now}`, `It was ${lower(before)} before`];
  },
  'evidence.expired': (f) => [
    `Deleted the details of ${pluralize(Number(f.value('analyses') ?? 0), 'old analysis', 'old analyses')}`,
    f.text('closedBefore') &&
      `Pull requests closed before ${formatDate(f.text('closedBefore'))}. Their decisions and releases stay`,
  ],
};

const ABOUT_PEOPLE: Record<string, Sentence> = {
  'auth.register': (f) => [
    `Registered the organisation ${f.text('organizationName')}`,
    'The first entry of every organisation',
  ],
  'auth.login': () => ['Signed in'],
  'auth.logout': () => ['Signed out'],
  'auth.switch_org': () => [
    'Switched to this organisation',
    'They belong to more than one and were working in another',
  ],
  'auth.refresh_reuse_detected': () => [
    'An old sign-in token was used again, so the sign-in was ended',
    'That is how a copied token shows. The person has to sign in again',
  ],
  'member.added': (f) => [`Added ${f.text('email') || 'a member'}`, `As ${f.text('role')}`],
  'member.role_changed': (f) => [
    `Changed the role of ${f.text('email') || 'a member'}`,
    `From ${f.text('from')} to ${f.text('to')}`,
  ],
  'member.removed': (f) => {
    const keys = f.list('activeApiKeys');
    const left = keys.length
      ? `. ${pluralize(keys.length, 'API key')} they created still ${keys.length === 1 ? 'works' : 'work'}: ${and(keys)}`
      : '';
    return [`Removed ${f.text('email') || 'a member'}`, `Was ${f.text('role')}${left}`];
  },
  'organization.created': (f) => [`Created the organisation ${f.text('name')}`],
  'organization.updated': (f) => [
    'Edited the organisation settings',
    sentenceCase(and(settingsOf(f))),
  ],
};

/** The entry holds the new values, so they can be named and not only the settings. */
function settingsOf(f: Facts): string[] {
  const [name, ai, model, days] = ['name', 'aiEnabled', 'aiModel', 'dataRetentionDays'].map(
    f.value,
  );
  return [
    name !== undefined && `the name is now ${String(name)}`,
    ai !== undefined && `AI explanations switched ${ai ? 'on' : 'off'}`,
    model !== undefined && (model === null ? 'the default AI model' : `AI model ${String(model)}`),
    days !== undefined && `details kept for ${String(days)} days`,
  ].filter((part) => typeof part === 'string');
}

const POLICY_PART: Record<string, string> = {
  weights: 'factor weights',
  bands: 'risk bands',
  blockAtScore: 'the score that blocks',
  warnAtScore: 'the score that warns',
  gates: 'gates',
  approvalsRequired: 'approvals needed',
};
const PROVIDER: Record<string, string> = { github: 'GitHub', vercel: 'Vercel' };
const provider = (f: Facts) => PROVIDER[f.text('provider')] ?? humanize(f.text('provider'));
const repository = (f: Facts) => f.text('repository') || 'a repository';

/** What could not be cleaned up on GitHub, because somebody may have to do it by hand. */
function leftOnGitHub(f: Facts): string {
  const [webhooks, statuses] = [f.list('webhooksLeftOnGitHub'), f.list('pendingOnGitHub')];
  return [
    webhooks.length &&
      (webhooks.length === 1
        ? `The webhook of ${webhooks[0]} is still on GitHub`
        : `The webhooks of ${and(webhooks)} are still on GitHub`),
    statuses.length && `${and(statuses)} may still show a check on GitHub that never ends`,
  ]
    .filter(Boolean)
    .join('. ');
}

const ABOUT_PROJECTS: Record<string, Sentence> = {
  'project.created': (f) => [`Created the project ${f.text('name')}`],
  'project.updated': (f) => [`Edited the project ${f.text('name')}`, changedFields(f)],
  'project.deleted': (f) => [
    `Deleted the project ${f.text('name')}`,
    leftOnGitHub(f) || 'With its repositories, pull requests and releases',
  ],
  'policy.updated': (f) => {
    const parts = f.list('changed').map((part) => POLICY_PART[part] ?? fieldWords(part));
    const pulls = f.list('decisionsChanged');
    return [
      `Changed the risk policy of ${f.text('name')}`,
      [
        sentenceCase(and(parts)),
        pulls.length
          ? `${pluralize(pulls.length, 'decision')} changed: ${pulls.map((n) => `#${n}`).join(', ')}`
          : 'No decision changed',
      ]
        .filter(Boolean)
        .join('. '),
    ];
  },
  'repository.connected': (f) => [
    `Connected ${repository(f)}`,
    f.text('provider') === 'local'
      ? "A repository on the API's computer"
      : f.text('provider') && `From ${provider(f)}`,
  ],
  'repository.updated': (f) => {
    const [name, branch] = [f.text('previousName'), f.text('defaultBranch')];
    const moved = branch
      ? `the default branch is now ${branch}${f.text('previousBranch') && `, before it was ${f.text('previousBranch')}`}`
      : '';
    return name
      ? [`${name} is now called ${repository(f)}`, sentenceCase(moved)]
      : [`${repository(f)} changed`, sentenceCase(moved) || changedFields(f)];
  },
  'repository.disconnected': (f) => [
    `Disconnected ${repository(f)}`,
    leftOnGitHub(f) || 'Its reports and releases stay',
  ],
  'graph.sync_requested': (f) => [
    f.text('repository')
      ? `Asked to read ${repository(f)} again`
      : `Asked to read every repository of ${f.text('name')} again`,
  ],
  'component.created': (f) => [
    `Added the component ${f.text('component')}`,
    `In ${repository(f)}, ${f.text('criticality') || 'no'} criticality`,
  ],
  'component.updated': (f) => [
    `Edited the component ${f.text('component')}`,
    `In ${repository(f)}: ${and(
      f
        .list('changed')
        .map((field) =>
          field === 'criticality' && f.text('criticality')
            ? `criticality is now ${f.text('criticality')}`
            : fieldWords(field),
        ),
    )}`,
  ],
  'component.deleted': (f) => [
    `Removed the component ${f.text('component')}`,
    `From ${repository(f)}`,
  ],
};

const ABOUT_TOOLS: Record<string, Sentence> = {
  'integration.connected': (f) => [
    `Connected ${provider(f)}`,
    f.text('account') && `As ${f.text('account')}`,
  ],
  'integration.updated': (f) => [`Edited the ${provider(f)} connection`, changedFields(f)],
  'integration.disconnected': (f) => [
    `Disconnected ${provider(f)}`,
    f.text('account') && `It was connected as ${f.text('account')}`,
  ],
  'webhook.created': (f) => [
    `Added the webhook ${f.text('name')}`,
    pluralize(f.list('events').length, 'event'),
  ],
  'webhook.updated': (f) =>
    f.text('reason')
      ? [`Switched off the webhook ${f.text('name')}`, f.text('reason')]
      : [`Edited the webhook ${f.text('name')}`, changedFields(f)],
  'webhook.deleted': (f) => [`Deleted the webhook ${f.text('name')}`],
  'webhook.tested': (f) =>
    f.isLive
      ? [`Sent a test request to ${f.text('name')}`, `With an example of ${f.text('event')}`]
      : [`Built a test request for ${f.text('name')}`, `${f.text('event')}, not sent`],
  'api_key.created': (f) => [`Created the API key ${f.text('name')}`, f.list('scopes').join(', ')],
  'api_key.revoked': (f) => [`Revoked the API key ${f.text('name')}`, f.text('prefix')],
};

export const SENTENCES: Record<string, Sentence> = {
  ...ABOUT_PULL_REQUESTS,
  ...ABOUT_PEOPLE,
  ...ABOUT_PROJECTS,
  ...ABOUT_TOOLS,
};
