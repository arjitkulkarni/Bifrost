import type { AuditLogDTO } from '@bifrost/shared';
import type { RepositoryRef } from '@/data/hooks';
import { fieldLabel, wordsOf } from './labels';
import { SENTENCES, type Facts } from './sentences';

/** Turns stored audit entries into sentences. Unknown actions still read as words. */

export interface Described {
  title: string;
  /** Second line: the facts that explain the title. */
  detail: string | null;
  /** Page about the thing the entry refers to, when there is one. */
  link: { to: string; label: string } | null;
  /** Set instead of `link` when the page is the one of the project that has this repository. */
  place: { repository: RepositoryRef; tab: string; label: string } | null;
}

/** A value of the metadata on one line. */
export const showValue = (value: unknown): string => {
  if (Array.isArray(value)) return value.length ? value.map(showValue).join(', ') : 'none';
  if (value && typeof value === 'object')
    return Object.entries(value)
      .map(([key, v]) => `${key} ${showValue(v)}`)
      .join(', ');
  return String(value);
};

export function describeEntry(entry: AuditLogDTO, isLive = false): Described {
  const { metadata } = entry;
  const facts: Facts = {
    isLive,
    value: (key) => metadata[key],
    text: (key) => (typeof metadata[key] === 'string' ? metadata[key] : ''),
    list: (key) => (Array.isArray(metadata[key]) ? metadata[key].map(String) : []),
  };
  const sentence = SENTENCES[entry.action];
  const [title, detail] = sentence ? sentence(facts) : unknownAction(entry);
  // A name that is missing leaves a space at the end of the title.
  return {
    title: title.trim(),
    detail: detail || null,
    link: linkTo(entry),
    place: placeOf(entry),
  };
}

/** Written by a newer API than this page knows. The first facts say more than an excuse would. */
const unknownAction = ({ action, metadata }: AuditLogDTO): [string, string] => [
  wordsOf(action),
  Object.entries(metadata)
    .slice(0, 3)
    .map(([key, value]) => `${fieldLabel(key)} ${showValue(value)}`)
    .join(', '),
];

/** The thing is gone, so a link would lead to "not found". */
const isRemoval = (action: string) =>
  ['project.deleted', 'webhook.deleted', 'component.deleted', 'repository.disconnected'].includes(
    action,
  );

function linkTo({ action, target, metadata }: AuditLogDTO): Described['link'] {
  if (isRemoval(action)) return null;
  switch (target.type) {
    case 'pull_request':
      return target.id
        ? { to: `/app/pull-requests/${target.id}`, label: 'Open pull request' }
        : null;
    case 'project':
      return target.id ? { to: `/app/projects/${target.id}`, label: 'Open project' } : null;
    case 'release': {
      // The list has no page for one release, but every word of a search has to fit.
      const search = `${String(metadata.repository ?? '')} #${String(metadata.number ?? '')}`;
      return { to: `/app/releases?q=${encodeURIComponent(search)}`, label: 'Open release' };
    }
    case 'webhook':
      return { to: '/app/automations', label: 'Open webhooks' };
    case 'api_key':
      return { to: '/app/automations?tab=keys', label: 'Open API keys' };
    case 'member':
      return { to: '/app/settings?tab=members', label: 'Open members' };
    case 'integration':
      return { to: '/app/settings?tab=integrations', label: 'Open integrations' };
    case 'organization':
      return action.startsWith('auth.')
        ? null
        : { to: '/app/settings?tab=organisation', label: 'Open organisation settings' };
    default:
      return null;
  }
}

function placeOf({ action, target, metadata }: AuditLogDTO): Described['place'] {
  if (isRemoval(action)) return null;
  if (target.type === 'repository' && target.id)
    return {
      repository: { id: target.id },
      tab: 'repositories',
      label: 'Open the project of this repository',
    };
  if (target.type === 'component' && typeof metadata.repository === 'string')
    return {
      repository: { name: metadata.repository },
      tab: 'components',
      label: 'Open the components of its project',
    };
  return null;
}
