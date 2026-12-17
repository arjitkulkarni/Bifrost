import type { AuditLogDTO } from '@bifrost/shared';
import { humanize } from '@/lib/format';

/** Names for the parts of an audit entry: actions, what they are about, actors and fields. */

/** The noun comes first, so that a menu sorted by name also groups the actions by subject. */
export const ACTION_LABEL: Record<string, string> = {
  'analysis.requested': 'Analysis asked for',
  'api_key.created': 'API key created',
  'api_key.revoked': 'API key revoked',
  'approval.recorded': 'Review recorded',
  'auth.login': 'Signed in',
  'auth.logout': 'Signed out',
  'auth.refresh_reuse_detected': 'Sign-in ended, old token used again',
  'auth.register': 'Organisation registered',
  'auth.switch_org': 'Switched to this organisation',
  'component.created': 'Component added',
  'component.deleted': 'Component removed',
  'component.updated': 'Component edited',
  'decision.recorded': 'Decision recorded',
  'evidence.expired': 'Details of old analyses deleted',
  'evidence.overridden': 'Check result set by hand',
  'explanation.requested': 'Explanation asked for',
  'graph.sync_requested': 'Repository reading asked for',
  'integration.connected': 'Integration connected',
  'integration.disconnected': 'Integration disconnected',
  'integration.updated': 'Integration edited',
  'member.added': 'Member added',
  'member.removed': 'Member removed',
  'member.role_changed': 'Member role changed',
  'organization.created': 'Organisation created',
  'organization.updated': 'Organisation edited',
  'pipeline.failed': 'Analysis failed',
  'policy.updated': 'Risk policy changed',
  'project.created': 'Project created',
  'project.deleted': 'Project deleted',
  'project.updated': 'Project edited',
  'pull_request.closed': 'Pull request merged or closed',
  'pull_request.synchronized': 'Commit pushed',
  'release.created': 'Release created',
  'release.outcome_recorded': 'Release outcome recorded',
  'repository.connected': 'Repository connected',
  'repository.disconnected': 'Repository disconnected',
  'repository.updated': 'Repository renamed or new branch',
  'validation.started': 'Validation started',
  'webhook.created': 'Webhook added',
  'webhook.deleted': 'Webhook deleted',
  'webhook.tested': 'Webhook tested',
  'webhook.updated': 'Webhook edited',
};

export const TARGET_LABEL: Record<string, string> = {
  api_key: 'API keys',
  component: 'Components',
  integration: 'Integrations',
  member: 'Members',
  organization: 'Organisation',
  project: 'Projects',
  pull_request: 'Pull requests',
  release: 'Releases',
  repository: 'Repositories',
  session_family: 'Sign-ins that ended',
  user: 'Accounts',
  webhook: 'Webhooks',
};

/** Actions that only the sample workspace records. The API writes all the others. */
const SAMPLE_ONLY: ReadonlySet<string> = new Set(['evidence.overridden', 'organization.created']);

/** What the API records, for the filter menus. A test compares the list with the API's code. */
export const LIVE_ACTIONS = Object.keys(ACTION_LABEL).filter((action) => !SAMPLE_ONLY.has(action));
export const LIVE_TARGET_TYPES = Object.keys(TARGET_LABEL);

/** "deployment.rolled_back" -> "Deployment rolled back", for anything this version does not know. */
export const wordsOf = (name: string) => humanize(name.replace(/[._]+/g, ' '));

const INITIALISMS: Record<string, string> = { ai: 'AI', api: 'API', sha: 'SHA', url: 'URL' };

/** Name of a metadata field in words: "headSha" -> "Head SHA", "aiEnabled" -> "AI enabled". */
export const fieldLabel = (key: string) =>
  humanize(key.replace(/([a-z])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`))
    .replace(/\bgit hub\b/gi, 'GitHub')
    .replace(/\b(ai|api|sha|url)\b/gi, (word) => INITIALISMS[word.toLowerCase()]!);

/** The same name in the middle of a sentence. */
export const fieldWords = (key: string) =>
  fieldLabel(key).replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase());

type Actor = AuditLogDTO['actor'];

/** The API leaves the name out when Bifröst itself did something, and for some ended sign-ins. */
const NAMELESS: Record<Actor['type'], string> = {
  system: 'Bifröst',
  user: 'Name not recorded',
  api_key: 'An API key',
  webhook: 'A webhook',
};

export const actorName = ({ type, name }: Actor): string =>
  type === 'webhook' && name === 'github' ? 'GitHub' : name || NAMELESS[type] || wordsOf(type);

/** What stands behind a name that is not a person. */
export const ACTOR_KIND: Record<Actor['type'], string | null> = {
  user: null,
  system: 'automatic',
  api_key: 'API key',
  webhook: 'webhook',
};
