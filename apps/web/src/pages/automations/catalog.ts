import type { ApiKeyScope, OutboundEventType } from '@bifrost/shared';

/** What each event and scope means, in words. `satisfies` keeps the lists complete. */

export interface EventInfo {
  label: string;
  when: string;
}

export const EVENTS = {
  'readiness.decided': { label: 'Decision made', when: 'A pull request gets a decision.' },
  'pull_request.blocked': { label: 'Change blocked', when: 'The decision is Blocked.' },
  'approval.recorded': {
    label: 'Review recorded',
    when: 'Someone approves, blocks or overrides.',
  },
  'release.created': { label: 'Release created', when: 'An assessed pull request is merged.' },
  'release.outcome_recorded': {
    label: 'Outcome recorded',
    when: 'Someone records how a release went.',
  },
  'validation.failed': { label: 'Validation failed', when: 'A validation run cannot finish.' },
} satisfies Record<OutboundEventType, EventInfo>;

export const EVENT_TYPES = Object.keys(EVENTS) as OutboundEventType[];

export const SCOPES = {
  'pull_requests:read': 'Read pull requests, evidence and decisions',
  'analytics:read': 'Read the analytics overview',
  'outcomes:write': 'Record how a release went',
  'jobs:sweep': 'Ask the job queue to pick up stalled work',
} satisfies Record<ApiKeyScope, string>;

export const SCOPE_NAMES = Object.keys(SCOPES) as ApiKeyScope[];
