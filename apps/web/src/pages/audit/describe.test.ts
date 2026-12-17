import { describe, expect, it } from 'vitest';
import type { AuditLogDTO } from '@bifrost/shared';
import { AUDIT_ACTIONS, AUDIT_TARGET_TYPES } from '@/data/audit';
import { workspace } from '@/data/workspace';
import { audit as recorded } from '@/testing/fixtures';
import { describeEntry, showValue } from './describe';
import {
  ACTION_LABEL,
  actorName,
  fieldLabel,
  LIVE_ACTIONS,
  LIVE_TARGET_TYPES,
  TARGET_LABEL,
} from './labels';
import { SENTENCES } from './sentences';

const entryOf = (patch: Partial<AuditLogDTO>): AuditLogDTO => ({
  ...recorded.items[0]!,
  target: { type: 'organization', id: null },
  metadata: {},
  ...patch,
});
const sentence = (action: string, metadata: Record<string, unknown> = {}, isLive = true) => {
  const { title, detail } = describeEntry(entryOf({ action, metadata }), isLive);
  return [title, detail];
};

describe('the actions', () => {
  it('are the ones that the API writes, each with a label and a sentence', () => {
    const files = import.meta.glob<string>('../../../../api/src/**/*.ts', {
      query: '?raw',
      import: 'default',
      eager: true,
    });
    const written = new Set<string>();
    const targets = new Set<string>();
    for (const [path, source] of Object.entries(files)) {
      if (path.includes('.test.')) continue;
      for (const [, action] of source.matchAll(/\baction: '([a-z_]+\.[a-z_]+)'/g))
        written.add(action!);
      for (const [, action] of source.matchAll(/\baudit\(\s*(?:req,\s*)?'([a-z_]+\.[a-z_]+)'/g))
        written.add(action!);
      for (const [, type] of source.matchAll(/\btarget: \{ type: '([a-z_]+)'/g)) targets.add(type!);
    }
    // Fewer would mean that the API writes them in another way now, not that it writes less.
    expect(written.size).toBeGreaterThan(30);
    expect([...written].sort()).toEqual([...LIVE_ACTIONS].sort());
    for (const action of written) expect(SENTENCES[action], action).toBeTypeOf('function');
    expect(targets.size).toBeGreaterThan(3);
    for (const type of targets) expect(LIVE_TARGET_TYPES, type).toContain(type);
  });

  it('of the sample have a label and a sentence as well', () => {
    for (const action of AUDIT_ACTIONS) {
      expect(ACTION_LABEL[action], action).toBeTruthy();
      expect(SENTENCES[action], action).toBeTypeOf('function');
    }
    for (const type of AUDIT_TARGET_TYPES) expect(TARGET_LABEL[type], type).toBeTruthy();
  });
});

describe('describeEntry', () => {
  it('turns every sample entry and every recorded one into complete sentences', async () => {
    const { audit } = await workspace.getState();
    for (const entry of [...audit, ...recorded.items]) {
      const { title, detail } = describeEntry(entry, entry.ip === '::1');
      expect(`${title} ${detail ?? ''}`, entry.action).not.toMatch(
        /undefined|null|NaN|\[object|—|#\?|a repository/,
      );
      expect(title.length).toBeGreaterThan(8);
    }
    const first = audit.find((e) => e.metadata.number === 184 && e.action === 'decision.recorded')!;
    expect(describeEntry(first)).toMatchObject({ title: 'Blocked: customer-api #184' });
  });

  it('stays readable when an entry lacks the facts a sentence is made of', () => {
    for (const action of Object.keys(SENTENCES)) {
      const { title, detail } = describeEntry(entryOf({ action }), true);
      expect(`${title} ${detail ?? ''}`, action).not.toMatch(/undefined|null|NaN|\[object/);
      expect(title.trim(), action).toBe(title);
    }
  });

  it('says what became of a release', () => {
    const about = { repository: 'acme/customer-api', number: 7 };
    expect(sentence('release.outcome_recorded', { ...about, outcome: 'rolled_back' })).toEqual([
      'Recorded rolled back for the release of customer-api #7',
      'The first outcome of this release',
    ]);
    expect(
      sentence('release.outcome_recorded', { ...about, outcome: 'healthy', previous: 'incident' }),
    ).toEqual(['Corrected the outcome of customer-api #7 to healthy', 'It was incident before']);
    expect(
      sentence('release.outcome_recorded', { ...about, outcome: 'healthy', previous: 'healthy' }),
    ).toEqual([
      'Edited the outcome of customer-api #7',
      'Still healthy, with another note or link',
    ]);
  });

  it('names what could not be cleaned up on GitHub', () => {
    expect(
      sentence('repository.disconnected', {
        repository: 'acme/customer-api',
        webhooksLeftOnGitHub: ['acme/customer-api'],
        pendingOnGitHub: ['acme/customer-api#4'],
      }),
    ).toEqual([
      'Disconnected acme/customer-api',
      'The webhook of acme/customer-api is still on GitHub. acme/customer-api#4 may still show a check on GitHub that never ends',
    ]);
    expect(sentence('repository.disconnected', { repository: 'acme/customer-api' })[1]).toBe(
      'Its reports and releases stay',
    );
  });

  it('does not claim that the sample sent a request', () => {
    const facts = { name: 'Release channel', event: 'release.created' };
    expect(sentence('webhook.tested', facts)[0]).toBe('Sent a test request to Release channel');
    expect(sentence('webhook.tested', facts, false)).toEqual([
      'Built a test request for Release channel',
      'release.created, not sent',
    ]);
  });

  it('names settings with their new values', () => {
    const changed = { aiEnabled: true, dataRetentionDays: 90 };
    expect(sentence('organization.updated', changed)[1]).toBe(
      'AI explanations switched on and details kept for 90 days',
    );
  });

  it('still reads for an action it does not know', () => {
    const facts = { headSha: 'abc', region: 'eu-west-1' };
    expect(sentence('deployment.rolled_back', facts)).toEqual([
      'Deployment rolled back',
      'Head SHA abc, Region eu-west-1',
    ]);
    expect(sentence('deployment.rolled_back')).toEqual(['Deployment rolled back', null]);
  });

  it('links to the thing, but not to one that was just deleted', () => {
    const project = { type: 'project', id: 'p1' };
    const linkOf = (patch: Partial<AuditLogDTO>) => describeEntry(entryOf(patch), true);
    expect(linkOf({ action: 'project.created', target: project }).link?.to).toBe(
      '/app/projects/p1',
    );
    expect(linkOf({ action: 'project.deleted', target: project }).link).toBeNull();
    expect(
      linkOf({
        action: 'release.created',
        target: { type: 'release', id: 'r1' },
        metadata: { repository: 'acme/customer-api', number: 7 },
      }).link?.to,
    ).toBe('/app/releases?q=acme%2Fcustomer-api%20%237');
    expect(
      linkOf({ action: 'repository.connected', target: { type: 'repository', id: 'x' } }).place,
    ).toMatchObject({ repository: { id: 'x' }, tab: 'repositories' });
  });
});

describe('names', () => {
  it('are written the way a person writes them', () => {
    expect(fieldLabel('headSha')).toBe('Head SHA');
    expect(fieldLabel('warnAtScore')).toBe('Warn at score');
    expect(fieldLabel('webhooksLeftOnGitHub')).toBe('Webhooks left on GitHub');
  });

  it('show lists and objects of the metadata on one line', () => {
    expect(showValue(['a', 'b'])).toBe('a, b');
    expect(showValue([])).toBe('none');
    expect(showValue({ from: 1, to: 2 })).toBe('from 1, to 2');
  });

  it('say who acted when the API recorded no name', () => {
    expect(actorName({ type: 'system', id: null, name: null })).toBe('Bifröst');
    expect(actorName({ type: 'webhook', id: null, name: 'github' })).toBe('GitHub');
    expect(actorName({ type: 'user', id: 'u1', name: null })).toBe('Name not recorded');
  });
});
