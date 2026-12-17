import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiKey } from './actions/automations';
import { createProject } from './actions/projects';
import { setEvidenceOutcome } from './actions/reviews';
import { applyFix, stepRun } from './actions/runs';
import { restoreAudit, tamperAudit } from './actions/tamper';
import { SAMPLE_ACTOR } from './actor';
import { GENESIS_HASH, verifyChain } from './audit';
import { CANONICAL_PULL_REQUEST_ID as RENAME } from './ids';
import { parsePersisted } from './persisted';
import { STORAGE_KEY, createWorkspaceStore, type WorkspaceStore } from './store';

const NOW = Date.UTC(2026, 11, 15, 12);
const ctx = { actor: SAMPLE_ACTOR, now: NOW };

let store: WorkspaceStore;
beforeEach(() => {
  store = createWorkspaceStore({ now: () => NOW });
});

const addProject = (name: string, target = store) =>
  target.transact((s) => createProject(s, { name }, ctx));

describe('persistence', () => {
  it('stores nothing until something changes, then only what changed', async () => {
    await store.getState();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    await store.transact((s) =>
      setEvidenceOutcome(s, RENAME, { evidenceId: 'E-001', status: 'passed' }, ctx),
    );
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
    expect(Object.keys(saved.pulls)).toEqual([RENAME]);
    expect(Object.keys(saved.collections)).toEqual(['audit']);
  });

  it('survives a reload, with the same dates and an intact chain', async () => {
    await addProject('Search');
    const before = await store.getState();
    const after = await createWorkspaceStore({ now: () => NOW + 3_600_000 }).getState();
    expect(after).toEqual(before);
    expect((await verifyChain(after.organization.id, after.audit)).valid).toBe(true);
  });

  const anchor = new Date(NOW).toISOString();
  it.each([
    ['not JSON', '{oops'],
    ['null', 'null'],
    ['another version', JSON.stringify({ version: 99, anchor, collections: {}, pulls: {} })],
    [
      'the wrong shape',
      JSON.stringify({ version: 1, anchor, collections: { projects: [{}] }, pulls: { x: {} } }),
    ],
  ])('falls back to the samples when storage holds %s', async (_name, raw) => {
    localStorage.setItem(STORAGE_KEY, raw);
    expect((await store.getState()).projects).toHaveLength(3);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  // Each of these used to load, and then crashed the page that reads the collection.
  it.each([
    ['audit', 'x'],
    ['audit', []],
    ['audit', [{ seq: 1 }]],
    ['webhooks', {}],
    ['webhooks', [null]],
    ['webhooks', [{ id: 'a', name: 'Half a webhook' }]],
    ['apiKeys', [{ id: 'a' }]],
    ['members', null],
    ['organization', { id: 'a' }],
    ['repositories', [1]],
    ['graphs', { a: 1 }],
    ['tampered', 'x'],
    ['releases', [{ id: 'r', pullRequestId: 'missing' }]],
    ['invented', 1],
  ])('falls back to the samples when stored %s is %j', async (collection, value) => {
    const original = await createWorkspaceStore({ now: () => NOW, storage: null }).getState();
    const raw = { version: 1, anchor, collections: { [collection]: value }, pulls: {} };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(raw));
    expect(await store.getState()).toEqual(original);
  });

  it('reads back everything the store can write', async () => {
    await addProject('Search');
    const day = { ...ctx, now: NOW + 86_400_000 };
    await store.transact((s) =>
      createApiKey(s, { name: 'Never used', scopes: ['analytics:read'] }, day),
    );
    await store.transact((s) => tamperAudit(s));
    await store.transact((s) => applyFix(s, RENAME, day));
    const written = localStorage.getItem(STORAGE_KEY)!;
    expect(parsePersisted(written)).toEqual(JSON.parse(written));
  });

  it('keeps the log when a reload is followed by a change that records nothing', async () => {
    const run = await store.transact((s) => applyFix(s, RENAME, ctx));
    const before = (await store.getState()).audit;
    const reloaded = createWorkspaceStore({ now: () => NOW });
    await reloaded.transact((s) => stepRun(s, RENAME, run.id, { type: 'start' }, NOW));
    const again = await createWorkspaceStore({ now: () => NOW }).getState();
    expect(again.audit).toEqual(before);
  });

  it('starts over after a load that failed, so that trying again can work', async () => {
    let calls = 0;
    const flaky = createWorkspaceStore({
      storage: null,
      now: () => {
        if (calls++ === 0) throw new Error('offline');
        return NOW;
      },
    });
    await expect(flaky.getState()).rejects.toThrow('offline');
    expect((await flaky.getState()).projects).toHaveLength(3);
  });

  it('keeps working in memory when storage throws', async () => {
    const fail = () => {
      throw new Error('blocked');
    };
    const storage = { getItem: fail, setItem: fail, removeItem: fail } as unknown as Storage;
    const broken = createWorkspaceStore({ now: () => NOW, storage });
    await addProject('Search', broken);
    expect((await broken.getState()).projects).toHaveLength(4);
  });

  it('reset brings the samples back', async () => {
    const original = await store.getState();
    await addProject('Search');
    await store.reset();
    expect(await store.getState()).toEqual(original);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });
});

describe('changes', () => {
  it('run one after another and leave no gap in the chain', async () => {
    await Promise.all(['One', 'Two', 'Three'].map((name) => addProject(`Project ${name}`)));
    const { projects, organization, audit } = await store.getState();
    expect(projects).toHaveLength(6);
    expect(await verifyChain(organization.id, audit)).toEqual({
      valid: true,
      checked: audit.length,
      firstBrokenSeq: null,
    });
  });

  it('leave the state untouched when they are rejected, and do not stop later ones', async () => {
    const before = await store.getState();
    const listener = vi.fn();
    store.subscribe(listener);
    await expect(addProject(' ')).rejects.toThrow('at least 2 characters');
    expect(await store.getState()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
    await addProject('Search');
    expect(listener).toHaveBeenCalledOnce();
  });
});

describe('audit chain', () => {
  it('starts at the genesis hash and links every entry', async () => {
    const { audit, organization } = await store.getState();
    expect(audit[0]!.prevHash).toBe(GENESIS_HASH);
    audit.slice(1).forEach((e, i) => expect(e.prevHash).toBe(audit[i]!.hash));
    expect((await verifyChain(organization.id, audit)).valid).toBe(true);
  });

  it('breaks at the altered entry and heals when it is restored', async () => {
    const altered = await store.transact((s) => tamperAudit(s));
    expect(altered.metadata.decision).toBe('READY');
    const broken = await store.getState();
    expect(await verifyChain(broken.organization.id, broken.audit)).toEqual({
      valid: false,
      checked: altered.seq - 1,
      firstBrokenSeq: altered.seq,
    });
    await expect(store.transact((s) => tamperAudit(s, 1))).rejects.toThrow('Restore it first');
    await store.transact(restoreAudit);
    const healed = await store.getState();
    expect((await verifyChain(healed.organization.id, healed.audit)).valid).toBe(true);
  });

  it('stays broken when later entries are added on top', async () => {
    const altered = await store.transact((s) => tamperAudit(s, 10));
    await addProject('Search');
    const { audit, organization } = await store.getState();
    expect((await verifyChain(organization.id, audit)).firstBrokenSeq).toBe(altered.seq);
  });

  it('notices a changed hash, a removed entry and a swapped order', async () => {
    const { audit, organization } = await store.getState();
    const firstBroken = async (entries: typeof audit) =>
      (await verifyChain(organization.id, entries)).firstBrokenSeq;
    const edited = audit.map((e) => (e.seq === 5 ? { ...e, hash: 'f'.repeat(64) } : e));
    expect(await firstBroken(edited)).toBe(5);
    expect(await firstBroken(audit.filter((e) => e.seq !== 5))).toBe(6);
    expect(await firstBroken([audit[1]!, audit[0]!, ...audit.slice(2)])).toBe(2);
  });
});
