import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { findSecrets, hideSecrets } from '../../src/checks/secretScan';
import { TOKEN_RULES } from '../../src/checks/secretTokens';
import {
  address,
  awsKeyId,
  BASE64,
  githubToken,
  HEX,
  ISSUED,
  jwt,
  keyLines,
  pem,
  random,
  ruleOf,
  stripeKey,
  URL_SAFE,
} from './credentials';

const CODE = 'src/config.ts';
const TEST = 'test/client.test.ts';

/** What the scan says about a text: the worst verdict, or none. */
function verdictOn(text: string, path = CODE): string {
  const verdicts = findSecrets(text, path).map((hit) => hit.verdict);
  return (
    (['credential', 'excused', 'placeholder'] as const).find((v) => verdicts.includes(v)) ?? 'none'
  );
}

const rulesIn = (text: string, path = CODE) => findSecrets(text, path).map((hit) => hit.rule);

describe('credentials of a known format', () => {
  it.each(Object.entries(ISSUED))('finds %s', (name, make) => {
    for (let i = 0; i < 25; i += 1) {
      const value = make();
      const text = `const first = 1;\nexport const value = '${value}';\n`;
      const hits = findSecrets(text, CODE);
      expect(hits.map((h) => [h.rule, h.verdict])).toEqual([[ruleOf(name), 'credential']]);
      expect(value).toContain(text.slice(hits[0]!.start, hits[0]!.end));
    }
  });

  it('is shown to work for every rule', () => {
    const examples = Object.entries(ISSUED).map(([name, make]) => ({
      id: ruleOf(name),
      text: make(),
    }));
    const untested = TOKEN_RULES.filter(
      ({ id, starts, rest }) =>
        !examples.some(
          (example) =>
            example.id === id &&
            starts.some((start) => {
              const at = example.text.indexOf(start);
              return at !== -1 && rest.test(example.text.slice(at + start.length));
            }),
        ),
    );
    expect(untested.map((rule) => rule.label)).toEqual([]);
  });

  it('finds the token of a Telegram bot', () => {
    expect(rulesIn(`bot: '${random(10, '123456789')}:AA${random(33, URL_SAFE)}'`)).toEqual([
      'telegram-token',
    ]);
    expect(rulesIn("at: '1700000000:ABC'")).toEqual([]);
  });

  it.each([
    ['an environment file', '.env', () => `GITHUB_TOKEN=${githubToken()}\nPORT=3000`],
    ['a template of one', '.env.example', () => `GITHUB_TOKEN=${githubToken()}`],
    ['documentation', 'README.md', () => `export GITHUB_TOKEN=${githubToken()}`],
    ['a header', CODE, () => `{ Authorization: "Bearer ${githubToken()}" }`],
    ['a compose file', 'docker-compose.yml', () => `  - STRIPE_KEY=${stripeKey()}`],
    ['a test', TEST, () => `const client = new Stripe('${stripeKey()}');`],
    ['a fixture', 'test/fixtures/hook.json', () => `{"token": "${githubToken()}"}`],
    ['text with escaped line breaks', CODE, () => `{"log":"line\\n${githubToken()}\\n"}`],
    ['an encoded address', CODE, () => `https://x.acme.io/?t=abc%3D${githubToken()}%26b=1`],
    [
      'the address of a clone',
      'setup.sh',
      () => `git clone https://${githubToken()}@github.com/a/b`,
    ],
  ])('finds a token in %s', (_, path, make) => {
    expect(verdictOn(make(), path)).toBe('credential');
  });

  it.each([
    ['in Terraform', () => `secret_key = "${random(40, BASE64)}"`, false],
    ['in Python', () => `aws_secret_access_key='${random(40, BASE64)}'`, true],
    ['in JSON', () => `{"SecretAccessKey": "${random(40, BASE64)}"}`, true],
    [
      'on a command line',
      () => `aws configure set aws_secret_access_key ${random(40, BASE64)}`,
      true,
    ],
  ])('finds an AWS secret key by the name it is assigned to, %s', (_, make, isNamed) => {
    // A name that could belong to anything is not enough on its own.
    expect(rulesIn(make())).toEqual(isNamed ? ['aws-secret-key'] : []);
  });

  it('finds keys of Azure accounts and applications', () => {
    const account = `AccountName=acme;AccountKey=${random(86, BASE64)}==;EndpointSuffix=core`;
    expect(rulesIn(account)).toEqual(['azure-account-key']);
    const client = `${random(3)}8Q${'~'}${random(34, URL_SAFE)}`;
    expect(rulesIn(`clientSecret: '${client}'`)).toEqual(['azure-client-secret']);
  });

  it('finds the login of a package registry', () => {
    const uuid = [8, 4, 4, 4, 12].map((n) => random(n, HEX)).join('-');
    expect(verdictOn(`//npm.acme.io/:_authToken=${uuid}`, '.npmrc')).toBe('credential');
    expect(verdictOn('//npm.acme.io/:_authToken=${NPM_TOKEN}', '.npmrc')).toBe('none');
    expect(verdictOn(`//localhost:4873/:_authToken=${uuid}`, '.npmrc')).toBe('placeholder');
  });
});

describe('private keys', () => {
  const whole = keyLines();
  const indented = whole.map((l) => `    ${l}`);

  it.each([
    ['in a file', pem(whole)],
    ['with Windows line ends', pem(whole).replaceAll('\n', '\r\n')],
    ['in one string', `const key = ${JSON.stringify(pem(whole))};`],
    ['in a string inside a string', JSON.stringify(JSON.stringify({ key: pem(whole) }))],
    ['in one line of an environment file', `KEY="${pem(whole).trim().replaceAll('\n', '\\n')}"`],
    [
      'in joined strings',
      pem(whole)
        .trim()
        .split('\n')
        .map((l) => `  '${l}\\n'`)
        .join(' +\n'),
    ],
    [
      'in a list of strings',
      pem(whole)
        .trim()
        .split('\n')
        .map((l) => `  "${l}",`)
        .join('\n'),
    ],
    ['in YAML', `key: |\n${pem(indented)}`],
    ['encoded once more', `tls.key: ${Buffer.from(pem(whole)).toString('base64')}`],
  ])('are found %s', (_, text) => {
    const [hit, ...others] = findSecrets(text, CODE);
    expect(others).toEqual([]);
    expect(hit).toMatchObject({ rule: 'private-key', verdict: 'credential' });
    // Everything from the first to the last line has to be hidden.
    expect(hideSecrets(text)).not.toContain(whole[5]);
    expect(hideSecrets(text)).not.toContain(whole.at(-1)!.slice(0, 10));
  });

  it('are found in every form that Node.js writes', () => {
    const { privateKey: ec } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const { privateKey: edwards } = generateKeyPairSync('ed25519');
    const { privateKey: rsa } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const texts = [
      ec.export({ type: 'sec1', format: 'pem' }),
      ec.export({ type: 'pkcs8', format: 'pem' }),
      edwards.export({ type: 'pkcs8', format: 'pem' }),
      rsa.export({ type: 'pkcs1', format: 'pem' }),
      rsa.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'x' }),
      rsa.export({ type: 'pkcs1', format: 'pem', cipher: 'aes-128-cbc', passphrase: 'x' }),
    ];
    expect(texts.map((text) => verdictOn(String(text), 'deploy/key.pem'))).toEqual(
      texts.map(() => 'credential'),
    );
  });

  it('can end a line with a plus sign', () => {
    const { privateKey } = generateKeyPairSync('ed25519');
    const data = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
    expect(verdictOn(pem([`${data.slice(0, 63)}+`]))).toBe('credential');
  });

  it.each([
    ['the words around it', 'key.replace("-----BEGIN PRIVATE KEY-----", "")'],
    ['a pattern for it', '/-----BEGIN (?:RSA )?PRIVATE KEY-----[\\s\\S]+?-----END/'],
    ['a key from the environment', pem(['${process.env.KEY}'])],
    ['a shortened key', pem([`${whole[0]}...`])],
    ['a text in its place', pem(['YOUR KEY HERE'])],
    ['only its first lines', pem(whole.slice(0, 8))],
    ['a public key', pem(whole, 'PUBLIC KEY')],
    ['filler of the right length', pem([whole[0]!.slice(0, 40) + 'A'.repeat(1560)])],
  ])('are not seen in %s', (_, text) => {
    expect(verdictOn(text)).toBe('none');
  });

  it('in a test were made for it, unless their name says something else', () => {
    expect(verdictOn(`const key = \`${pem()}\`;`, TEST)).toBe('excused');
    expect(verdictOn(pem(), 'test/fixtures/rsa.pem')).toBe('excused');
    expect(verdictOn(`const productionKey = \`${pem()}\`;`, TEST)).toBe('credential');
    expect(verdictOn(pem(), 'test/keys/prod.pem')).toBe('credential');
  });

  it('in other places are only excused when they are called test keys', () => {
    expect(verdictOn(pem(), 'deploy/test-key.pem')).toBe('excused');
    expect(verdictOn(pem(), 'deploy/server-key.pem')).toBe('credential');
    expect(verdictOn(`const testKey = \`${pem()}\`;`, CODE)).toBe('credential');
    expect(verdictOn(`A sample key:\n${pem()}`, 'docs/keys.md')).toBe('excused');
    expect(verdictOn(`Our key:\n${pem()}`, 'docs/keys.md')).toBe('credential');
  });

  it('of a development server are excused wherever they are', () => {
    expect(verdictOn(pem(), 'certs/localhost+2-key.pem')).toBe('excused');
    expect(verdictOn(pem(), 'docker/nginx/selfsigned.key')).toBe('excused');
    // Only the name of a key file says what its key is for.
    expect(verdictOn(`const key = \`${pem()}\`;`, 'src/localhost.ts')).toBe('credential');
  });

  it('of a Google service account are judged by the name of the account', () => {
    const account = (email: string) =>
      JSON.stringify({ type: 'service_account', private_key: pem(), client_email: email });
    const real = account('ci@acme-prod.iam.gserviceaccount.com');
    expect(rulesIn(real, 'sa.json')).toEqual(['google-service-account']);
    expect(verdictOn(real, 'test/fixtures/sa.json')).toBe('credential');
    const fake = account('ci@test-project.iam.gserviceaccount.com');
    expect(verdictOn(fake, 'test/fixtures/sa.json')).toBe('excused');
  });
});

describe('signed web tokens', () => {
  const real = { sub: 'u_8812', role: 'admin', iss: 'https://login.acme.io/' };

  it('are found when somebody could use them', () => {
    expect(verdictOn(`const t = '${jwt(real)}';`)).toBe('credential');
    expect(verdictOn(`const t = '${jwt(real)}';`, TEST)).toBe('credential');
    const service = jwt({ iss: 'supabase', ref: 'abcd', role: 'service_role' });
    expect(verdictOn(service)).toBe('credential');
  });

  it.each([
    ['signed by the test itself', jwt({ userId: 42 }), TEST, 'excused'],
    ['made for every browser', jwt({ iss: 'supabase', role: 'anon' }), CODE, 'excused'],
    [
      'from a local login server',
      jwt({ iss: 'http://localhost:8080/realms/a' }),
      CODE,
      'placeholder',
    ],
    ['from a tutorial', jwt({ sub: '1234567890', name: 'John Doe' }), CODE, 'none'],
    ['without a signature', jwt(real, { alg: 'none' }), CODE, 'none'],
    ['of another kind', `pk.${jwt(real).split('.')[1]}.${random(22)}`, CODE, 'none'],
  ])('are no leak when they are %s', (_, token, path, verdict) => {
    expect(verdictOn(`const t = '${token}';`, path)).toBe(verdict);
  });

  it('are excused as the example in a description of an interface', () => {
    const own = jwt({ userId: 42 });
    expect(verdictOn(`@ApiProperty({ example: '${own}' })`)).toBe('excused');
    expect(verdictOn(`{ "type": "string", "example": "${own}" }`, 'src/openapi.json')).toBe(
      'excused',
    );
    expect(verdictOn(` * @example ${own}`)).toBe('excused');
    expect(verdictOn(`// e.g. Authorization: Bearer ${own}`)).toBe('excused');
    expect(verdictOn(`const exampleClient = new Client('${own}');`)).toBe('credential');
    // The issuer says that a login service has made this one.
    expect(verdictOn(`@ApiProperty({ example: '${jwt(real)}' })`)).toBe('credential');
  });
});

describe('connection strings', () => {
  const password = random(12);

  it.each([
    [
      'a hosted database',
      'src/db.ts',
      address('cluster0.k3x9q.mongodb.net', { scheme: 'mongodb+srv' }),
    ],
    ['an encoded password', '.env', address('db.acme.io:5432', { password: `p%40${password}` })],
    ['an unescaped slash', '.env', address('db.acme.io:5432', { password: `pa/${password}` })],
    ['a password without a user', '.env', address('eu1.upstash.io', { scheme: 'redis', user: '' })],
    ['a private address', '.env', address('10.0.12.7:5432', { password: 'carrot77' })],
    ['a random password inside a network', 'docker-compose.yml', address('db:5432')],
    [
      'a default password on a public host',
      '.env',
      address('db.acme.io', { password: 'admin123' }),
    ],
    ['a test that uses a real host', TEST, address('cluster0.k3x9q.mongodb.net')],
    [
      'ADO.NET',
      'appsettings.json',
      `Server=tcp:acme.database.windows.net;User ID=app;Password=${password};`,
    ],
    ['JDBC', 'app.properties', `jdbc:postgresql://db.acme.io/app?user=app&password=${password}`],
    ['libpq', 'app.py', `connect("host=db.acme.io user=app password=${password}")`],
  ])('with a password are found: %s', (_, path, text) => {
    expect(rulesIn(text, path)).toEqual(['connection-string']);
    expect(verdictOn(text, path)).toBe('credential');
  });

  it.each([
    ['this machine', address('localhost:5432')],
    ['a host for documentation', address('db.example.com')],
    [
      'the password of the image',
      address('postgres:5432', { user: 'postgres', password: 'postgres' }),
    ],
    ['the name of the user', address('db:5432', { user: 'bifrost', password: 'bifrost' })],
    ['a word for a password', address('db.acme.io', { password: 'password' })],
    ['a word with look-alikes', address('db.acme.io', { password: 'P%40ssw0rd123!' })],
    ['words for a password', address('db.acme.io', { password: 'production_db_password' })],
    ['words for a token', address('db.acme.io', { password: 'personal_access_token' })],
    ['words for a proxy', address('proxy.acme.io:8080', { scheme: 'http', password: 'proxypass' })],
    ['a regular expression', address('(.+)', { user: '([^:]+)', password: '([^@]+)' })],
    ['a hint in brackets', address('db.acme.io', { password: '[YOUR-PASSWORD]' })],
    ['a mask', address('db.acme.io', { password: '********' })],
    ['a template string', address('db.acme.io', { password: '${process.env.DB_PASSWORD}' })],
    ['a shell variable', address('db.acme.io', { password: '$DB_PASSWORD' })],
    ['a format string', address('%s', { user: '%s', password: '%s' })],
  ])('are no leak with %s', (_, text) => {
    expect(verdictOn(text, 'docker-compose.yml')).toMatch(/^(?:none|placeholder)$/);
  });

  it('with a simple password are excused where only a container can be reached', () => {
    expect(verdictOn(address('db:5432', { password: 'carrot' }), 'docker-compose.yml')).toBe(
      'excused',
    );
    expect(verdictOn(address('db.acme.io', { password: 's3cr3tX' }), TEST)).toBe('excused');
  });

  it.each([
    'http://localhost:3000/a?email=foo@bar.io http://acme.io:80/x@y',
    'const password = options.password, host = options.host, user = options.user;',
    'var host=a.host;user=a.user;password=a.password;x()',
    'const url = "postgres://" + user + ":" + password + "@" + host;',
    'https://9b3e1cf0aa5544b1a0f0f3c2b7d7e8f1@o42.ingest.sentry.io/42',
  ])('are not seen in ordinary code: %s', (text) => {
    expect(verdictOn(text)).toBe('none');
  });
});

describe('values that are visibly made up', () => {
  const prefixes = {
    github: githubToken().slice(0, 4),
    stripe: stripeKey().slice(0, 8),
    model: ISSUED['sk-key']!().slice(0, 3),
    aws: awsKeyId().slice(0, 4),
    slack: ISSUED['slack-token']!().slice(0, 5),
  };

  it.each([
    ['x', `${prefixes.github}${'x'.repeat(36)}`],
    ['the alphabet', `${prefixes.github}abcdefghijklmnopqrstuvwxyz0123456789`],
    ['counting', `${prefixes.github}1234567890abcdefghijklmnopqrstuvwxyz`],
    ['two fingers', `${prefixes.github}a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8`],
    ['a repeated part', `${prefixes.stripe}${'k8Qz'.repeat(8)}`],
    ['keys hit at random', `${prefixes.github}askjdh12kjhaskd3hk12jhakjsdh3kj12hds`],
    ['numbers that count', `${prefixes.slack}1234567890-1234567890123-${random(24)}`],
    ['words', `${prefixes.github}thisIsMyFakeGithubTokenForTheTests000`],
    ['words with dashes', `${prefixes.model}not-a-real-key-0000000000000000`],
    ['the AWS documentation', `${prefixes.aws}IOSFODNN7EXAMPLE`],
    ['a hint', `${prefixes.github}your_token_here`],
    ['the name of a region', 'ASIAPACIFICNORTHEAST'],
    ['a name with numbers in it', 'sbp_v2_get_layer_configuration_sha256_index'],
    ['three dots', `${githubToken()}...`],
  ])('are no leak: %s', (_, value) => {
    for (const path of [CODE, TEST, '.env.example']) {
      expect(verdictOn(`TOKEN=${value}`, path)).toMatch(/^(?:none|placeholder)$/);
    }
  });

  it.each([
    ['class names', '.sk-loading-spinner-container-wrapper-outer{} .sk-circle-fade-dot-12{}'],
    ['lock file hashes', `"integrity": "sha512-${random(86, BASE64)}=="`],
    ['image digests', `FROM node:24@sha256:${random(64, HEX)}`],
    ['commit ids', `const commit = '${random(40, HEX)}';`],
    ['environment variables', 'const token = process.env.GITHUB_TOKEN ?? process.env["API_KEY"];'],
    ['names of settings', 'npm_config_registry_url_for_the_whole_company=1'],
  ])('leaves %s alone', (_, text) => {
    expect(verdictOn(text)).toBe('none');
  });

  it('believes a test that says so next to the value, and nobody else', () => {
    const token = githubToken();
    expect(verdictOn(`const expiredToken = '${token}';`, TEST)).toBe('excused');
    expect(verdictOn(`const fakeToken =\n  '${token}';`, TEST)).toBe('excused');
    expect(verdictOn(`'${token}', // not a real token`, TEST)).toBe('excused');
    expect(verdictOn(`const input = '${token}';`, 'test/redact.test.ts')).toBe('excused');
    expect(verdictOn(`const fakeToken = '${token}';`, CODE)).toBe('credential');
    expect(verdictOn(`const fakeToken = 1;\nconst a = 2;\nuse('${token}');`, TEST)).toBe(
      'credential',
    );
  });

  it('knows that keys of web maps and Firebase apps are public', () => {
    const key = ISSUED['google-api-key']!();
    const firebase = `{ apiKey: "${key}",\n authDomain: "acme.firebaseapp.com" }`;
    expect(verdictOn(firebase)).toBe('excused');
    expect(verdictOn(`VITE_FIREBASE_API_KEY=${key}`, '.env.production')).toBe('excused');
    const mobile = `"android": { "config": { "googleMaps": {\n  "apiKey": "${key}"\n} } }`;
    expect(verdictOn(mobile, 'app.json')).toBe('excused');
    const manifest = `android:name="com.google.android.geo.API_KEY"\nandroid:value="${key}"`;
    expect(verdictOn(manifest, 'android/app/src/main/AndroidManifest.xml')).toBe('excused');
    expect(verdictOn(`GENERATIVE_LANGUAGE_KEY=${key}`, '.env')).toBe('credential');
  });
});

describe('hideSecrets', () => {
  it('replaces what looks like a credential and leaves the rest readable', () => {
    const token = githubToken();
    expect(hideSecrets(`npm test -- --auth ${token} --run`)).toBe(
      'npm test -- --auth [hidden] --run',
    );
    expect(hideSecrets('npm test')).toBe('npm test');
    expect(hideSecrets('src/tokens/key.ts')).toBe('src/tokens/key.ts');
  });

  it('hides values that only their name gives away', () => {
    expect(hideSecrets('deploy --password hunter --token "a b" x')).toBe(
      'deploy --password [hidden] --token [hidden] x',
    );
    expect(hideSecrets('API_TOKEN=abc npm test')).toBe('API_TOKEN=[hidden] npm test');
    expect(hideSecrets('curl -u admin:geheim https://acme.io')).toBe(
      'curl -u admin:[hidden] https://acme.io',
    );
    expect(hideSecrets('API_TOKEN=$TOKEN npm test')).toBe('API_TOKEN=$TOKEN npm test');
  });

  it('hides samples as well, and both parts where two rules overlap', () => {
    const token = githubToken();
    const shown = hideSecrets(address('db.acme.io', { password: `${token}Extra!` }));
    expect(shown).toBe('postgresql://app:[hidden]@db.acme.io/app');
    expect(hideSecrets(`x ${token.slice(0, 4)}${'x'.repeat(36)} y`)).toBe('x [hidden] y');
  });
});

describe('hostile text', () => {
  const size = 300_000;
  const fill = (unit: string) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
  const blob = random(2000, BASE64);

  it.each([
    ['one letter', fill('a')],
    ['base64 in one line', fill(blob)],
    ['a prefix', fill('sk-')],
    ['a prefix with almost a token', fill(`${githubToken().slice(0, 33)} `)],
    ['many tokens in one line', fill(`'${githubToken()}',`)],
    ['starts of web tokens', fill('eyJaaaaaaaa.')],
    ['web tokens that are too long', fill(`eyJ${'a'.repeat(3990)}.eyJ${'a'.repeat(15990)} `)],
    ['starts of addresses', fill('a://')],
    ['addresses with many colons', fill(`x://${'a:'.repeat(290)}@`)],
    ['passwords without a host', fill('password=abcdef ')],
    ['starts of keys', fill('-----BEGIN PRIVATE KEY-----')],
    ['starts of keys with spaces', fill(`-----BEGIN PRIVATE KEY-----${' '.repeat(19900)}x`)],
    ['starts of keys with backslashes', fill(`-----BEGIN PRIVATE KEY-----${'\\'.repeat(19900)}x`)],
    ['starts of encoded keys', fill(Buffer.from('-----BEGIN').toString('base64'))],
  ])('does not slow the scan down: %s', (_, text) => {
    const started = performance.now();
    findSecrets(text, CODE);
    findSecrets(text, TEST);
    hideSecrets(text);
    // Far above what is needed, and far below what a slow expression takes for this size.
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
