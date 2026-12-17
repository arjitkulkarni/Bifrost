import { describe, expect, it } from 'vitest';
import { containsSensitive, redact, redactDeep } from '../src/modules/ai/redact';
import { FAKE_TOKEN } from './ai.fixtures';

/** Made-up credentials, put together here so that no scanner takes this file for a leak. */
const LONG = 'Zm9vYmFyMTIz'.repeat(4);
const pem = (end: string) => ['-----BEGIN', 'RSA PRIVATE', `KEY-----\n${LONG}\n${end}`].join(' ');
const jwt = `eyJ${'hbGciOiJI'.repeat(2)}.eyJ${'zdWIiOiIx'.repeat(2)}.${'s1Gn'.repeat(8)}`;

const SECRETS: Record<string, [text: string, secret: string]> = {
  'a GitHub token': [`remote: ${FAKE_TOKEN} denied`, FAKE_TOKEN],
  'a fine-grained GitHub token': [`github_pat_${'a1B2'.repeat(8)}`, 'a1B2a1B2'],
  'an xAI key': [`using xai-${'k3Y'.repeat(10)}.`, 'k3Yk3Y'],
  'a key that starts with sk': [`sk-${'live0'.repeat(5)}`, 'live0live0'],
  'a Slack token': [`xoxb-${'123456'.repeat(3)}`, '123456123456'],
  'an AWS access key': [`AKIA${'ABCD'.repeat(4)}`, 'ABCDABCD'],
  'a JWT': [`cookie ${jwt}; path=/`, jwt],
  'a private key': [pem('-----END RSA PRIVATE KEY----- done'), LONG],
  'a private key that was cut off': [pem(''), LONG],
  'a password in an address': ['mongodb+srv://app:hunter2@db.example.test/x', 'hunter2'],
  'a password after a sign': ['-https://app:hunter2@example.test', 'hunter2'],
  'a bearer token': ['authorization: Bearer abc.def-123', 'abc.def-123'],
  'an environment variable': ['STRIPE_SECRET=hunter2 npm test', 'hunter2'],
  'a nested assignment': ['?next=token=hunter2&x=1', 'hunter2'],
  'a JSON property': ['{"client_secret": "hunter2", "a": 1}', 'hunter2'],
  'a property in single quotes': ["{ 'db.password' : 'hunter2' }", 'hunter2'],
  'a dotted key': ['config.auth.apiKey.value=hunter2', 'hunter2'],
  'an api key with a space': ['Your API key: hunter2', 'hunter2'],
  'an api key with a word in front': ['the x-api key = hunter2', 'hunter2'],
  'a client secret with a space': ['client secret:hunter2', 'hunter2'],
  'a long value near the word': [`the secret -> ${LONG}`, LONG],
  'a long value before the word': [`${LONG} is the api key`, LONG],
};

describe('redact', () => {
  it.each(Object.entries(SECRETS))('removes %s', (_name, [text, secret]) => {
    expect(text).toContain(secret);
    const clean = redact(text);
    expect(clean).not.toContain(secret);
    expect(clean).toContain('[REDACTED]');
    expect(containsSensitive(text)).toBe(true);
    expect(redact(clean)).toBe(clean);
  });

  it('keeps what stands around a secret', () => {
    expect(redact('STRIPE_SECRET=hunter2 npm test')).toBe('STRIPE_SECRET=[REDACTED] npm test');
    expect(redact('{"client_secret": "hunter2", "a": 1}')).toBe(
      '{"client_secret": "[REDACTED]", "a": 1}',
    );
    expect(redact('mongodb://app:hunter2@db.example.test/x')).toBe(
      'mongodb://[REDACTED]@db.example.test/x',
    );
  });

  it.each([
    ['ada@example.test', '[email]'],
    ['Ada <ada.l+x@mail.example.co.uk>, hello', 'Ada <[email]>, hello'],
    ['ada@example.test-bob@example.test', '[email]'],
    ['ada@example.test,bob@example.test', '[email],[email]'],
  ])('replaces the address in %s', (text, clean) => {
    expect(redact(text)).toBe(clean);
  });

  it.each([
    'src/auth/token.ts:12 checks the header',
    'src/auth/token.ts:12:5',
    'See PasswordForm.tsx:42.',
    'The token is read in src/private/dashboard/components/forms/UserCard',
    'GET /api/users/:id returns fullName (E-001, E-002)',
    'acme/customer-web reads name at src/components/UserCard.tsx:6',
    'Type User is not assignable to type Promise<User>',
    '@acme/ui and user@host',
    'The password has to be entered twice',
    'secret',
    '',
  ])('leaves this as it is: %s', (text) => {
    expect(redact(text)).toBe(text);
    expect(containsSensitive(text)).toBe(false);
  });

  it('does not mistake the number of a line for a value in other files', () => {
    expect(redact('token.env:12')).toBe('token.env:[REDACTED]');
    expect(redact('token.ts:hunter2')).toBe('token.ts:[REDACTED]');
  });

  it('cannot be kept busy by the output of a test', () => {
    const shapes = [
      'a',
      'a.',
      'a-',
      '-',
      '_',
      'secret',
      'token-',
      'secret ',
      'api key ',
      'a@',
      'a@a.',
    ];
    const start = performance.now();
    for (const shape of [...shapes, 'eyJaaaaa-', 'eyJaaaaa.', 'Bearer ', 'a://', 'Ab1+/']) {
      redact(shape.repeat(100_000 / shape.length));
      redact(`${shape.repeat(50_000 / shape.length)} = x`);
    }
    // It takes a few hundredths of a second. With one slow pattern it would be many minutes.
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});

describe('redactDeep', () => {
  it('cleans every text in a structure and keeps the rest', () => {
    const at = new Date(0);
    expect(
      redactDeep({
        token: 'a word',
        list: [`key ${FAKE_TOKEN}`, 7, null, { from: 'ada@example.test' }],
        at,
        isOpen: true,
      }),
    ).toEqual({
      token: 'a word',
      list: ['key [REDACTED]', 7, null, { from: '[email]' }],
      at,
      isOpen: true,
    });
  });
});
