import { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import { encryptSecret, hashPassword, randomToken, sha256Hex } from '../src/lib/crypto';
import { verifyAuditChain } from '../src/modules/audit/service';
import { removeCredentials } from '../src/modules/audit/storedForm';
import { signAccessToken } from '../src/modules/auth/tokens';
import { auditOf, record } from './admin.support';
import { loginAs, resetDatabase } from './helpers';

beforeEach(resetDatabase);

describe('what an entry may contain', () => {
  it('keeps a chain valid whatever kind of value a module passes', async () => {
    const admin = await loginAs('admin');
    await record(admin, {
      metadata: {
        cut: 'release 🚀'.slice(0, 9),
        ['key 🚀'.slice(0, 5)]: 1,
        missing: undefined,
        at: new Date('2026-01-02T03:04:05.678Z'),
        id: new Types.ObjectId(),
        list: [1, undefined, 'x'],
        notANumber: Number.NaN,
        big: 2 ** 53,
        'dotted.key': true,
      },
    });
    expect(await verifyAuditChain(admin.organizationId)).toMatchObject({ valid: true, checked: 1 });
    const [entry] = await auditOf(admin.organizationId);
    expect(entry!.metadata).toMatchObject({ at: '2026-01-02T03:04:05.678Z', list: [1, null, 'x'] });
  });

  it('keeps one unbroken chain when many requests write at once', async () => {
    const admin = await loginAs('admin');
    await Promise.all(Array.from({ length: 25 }, (_, i) => record(admin, { metadata: { i } })));
    expect(await verifyAuditChain(admin.organizationId)).toEqual({
      valid: true,
      checked: 25,
      firstBrokenSeq: null,
    });
  });

  it('keeps one entry for a key that many requests write at once', async () => {
    const admin = await loginAs('admin');
    const key = 'decision.recorded:1';
    await record(admin, { metadata: { before: true } });
    const returned = await Promise.all(
      Array.from({ length: 10 }, (_, i) => record(admin, { metadata: { i }, dedupeKey: key })),
    );
    // Entries without a key are all kept, as before.
    await record(admin, { metadata: { after: true } });
    await record(admin, { metadata: { after: true } });

    const stored = await auditOf(admin.organizationId);
    expect(stored).toHaveLength(4);
    const kept = stored.filter((entry) => entry.dedupeKey === key);
    expect(kept).toHaveLength(1);
    expect(new Set(returned.map((entry) => String(entry._id)))).toEqual(
      new Set([String(kept[0]!._id)]),
    );
    expect(await verifyAuditChain(admin.organizationId)).toEqual({
      valid: true,
      checked: 4,
      firstBrokenSeq: null,
    });

    // The same key in another organisation is something else.
    const other = await loginAs('admin');
    await record(other, { dedupeKey: key });
    expect(await auditOf(other.organizationId)).toHaveLength(1);
  });

  it('never stores a credential, not even by mistake', async () => {
    const admin = await loginAs('admin');
    const key = `bfk_${randomToken(32)}`;
    const credentials: Record<string, string> = {
      githubClassic: `ghp_${'A1b2'.repeat(9)}`,
      githubFineGrained: `github_pat_${'A1b2_'.repeat(16)}`,
      xai: `xai-${'a1B2'.repeat(20)}`,
      apiKey_: key,
      webhook: `whsec_${randomToken(32)}`,
      envelope: encryptSecret('something secret'),
      passwordKept: await hashPassword('correct-horse-9'),
      session: signAccessToken({ sub: 'a', org: 'b', sid: 'c' }),
      pem: '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
    };
    await record(admin, {
      actor: { type: 'user', id: 'u', name: `Ada ${credentials.githubClassic}` },
      metadata: {
        ...credentials,
        comment: `See ${credentials.xai} and mongodb://root:hunter22@db.test/x`,
        header: 'Authorization: Bearer abcdefgh12345678',
        token: 'any text at all',
        keyHash: sha256Hex(key),
        nested: [{ tokenEnc: 'x', secret: 'y' }],
      },
    });
    const [entry] = await auditOf(admin.organizationId);
    const stored = JSON.stringify(entry);
    for (const value of [
      ...Object.values(credentials),
      sha256Hex(key),
      'hunter22',
      'any text',
      '12345678',
    ]) {
      expect(stored).not.toContain(value);
    }
    expect(entry!.metadata).toMatchObject({
      comment: 'See [removed] and mongodb://[removed]@db.test/x',
      nested: [{ tokenEnc: '[removed]', secret: '[removed]' }],
    });
    expect(await verifyAuditChain(admin.organizationId)).toMatchObject({ valid: true, checked: 1 });
  });

  it('keeps what an auditor needs to read', () => {
    for (const text of [
      'ada.lovelace+test@example.com',
      'bfk_Ab12_-9z',
      'acme/customer-api#214 at 4f2c9d1e0b7a6c5d4e3f2a1b0c9d8e7f6a5b4c3d',
      sha256Hex('a commit or an artifact'),
      'https://github.com/acme/customer-api/pull/214',
      'risk-assessment-for-billing task_ghost v1:2:3',
    ]) {
      expect(removeCredentials(text)).toBe(text);
    }
  });
});
