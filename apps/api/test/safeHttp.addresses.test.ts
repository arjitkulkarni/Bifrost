import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setConfigForTests } from '../src/config/env';
import { setProviders } from '../src/context';
import { isPublicAddress } from '../src/lib/publicAddress';
import { SafeRequestError, UnsafeUrlError, assertSafeUrl, safeRequest } from '../src/lib/safeHttp';
import { fakes, resetFakes } from './setup';

const dns = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('node:dns/promises', () => ({ ...dns, default: dns }));

/** What the name server answers from now on. Like the real one, it has to be asked for all of it. */
const resolvesTo = (...addresses: string[]) =>
  dns.lookup.mockImplementation(async (_host: string, options?: { all?: boolean }) => {
    const answers = addresses.map((address) => ({
      address,
      family: address.includes(':') ? 6 : 4,
    }));
    return options?.all ? answers : answers[0];
  });

const PRODUCTION = {
  NODE_ENV: 'production',
  MONGODB_URI: 'mongodb://unused.invalid',
  ALLOW_LOCAL_REPOS: 'false',
  ALLOW_LOCAL_RUNNER: 'false',
};
const TEST = {
  NODE_ENV: 'test',
  MONGODB_URI: 'memory',
  ALLOW_LOCAL_REPOS: 'true',
  ALLOW_LOCAL_RUNNER: 'true',
};

beforeEach(() => {
  resetFakes();
  dns.lookup.mockReset();
  resolvesTo('93.184.216.34');
});
afterEach(() => {
  setConfigForTests(TEST);
  vi.restoreAllMocks();
});

const PRIVATE = [
  // IPv4: this network, private, carrier-grade NAT, loopback, link-local
  ...['0.0.0.0', '0.1.2.3', '10.0.0.1', '10.255.255.255', '100.64.0.1', '100.127.255.255'],
  // the platform services of Azure
  '168.63.129.16',
  ...['127.0.0.1', '127.255.255.254', '169.254.169.254', '172.16.0.1', '172.31.255.255'],
  // protocol assignments, documentation, 6to4 relays, private, benchmarks
  ...['192.0.0.192', '192.0.2.1', '192.88.99.1', '192.168.0.1', '192.168.255.255'],
  ...['198.18.0.1', '198.19.255.255', '198.51.100.7', '203.0.113.7'],
  // multicast, reserved, broadcast
  ...['224.0.0.1', '239.255.255.255', '240.0.0.1', '255.255.255.255'],
  // IPv6: unspecified, loopback, unique local, link-local, site-local, multicast, discard
  ...['::', '::1', 'fc00::1', 'fd00:ec2::254', 'fe80::1', 'fe80::1%eth0', 'fec0::1', 'ff02::1'],
  ...['100::1', '2001::1', '2001:2::1', '2001:db8::1', '3fff::1', '5f00::1', '4000::1'],
  // IPv4 inside IPv6: mapped, NAT64, local NAT64, compatible, translated, 6to4, Teredo
  ...['::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '::FFFF:10.0.0.1', '::ffff:0:0'],
  ...['64:ff9b::127.0.0.1', '64:ff9b::a9fe:a9fe', '64:ff9b::', '64:ff9b::1%eth0'],
  ...['64:ff9b:1::8.8.8.8', '::127.0.0.1', '::ffff:0:127.0.0.1', '2002:7f00:1::', '2002:808:808::'],
  // not an address at all
  ...['', 'localhost', '127.1', '1.2.3', 'example.com', '::ffff:999.1.1.1'],
];
const PUBLIC = [
  ...['1.1.1.1', '8.8.8.8', '9.255.255.255', '11.0.0.1', '93.184.216.34', '100.63.255.255'],
  ...['100.128.0.1', '126.255.255.255', '128.0.0.1', '169.253.255.255', '169.255.0.1'],
  ...['172.15.255.255', '172.32.0.1', '192.0.1.1', '192.167.255.255', '192.169.0.1'],
  ...['198.17.255.255', '198.20.0.1', '223.255.255.255'],
  ...['168.63.129.15', '168.63.129.17'],
  ...['2001:4860:4860::8888', '2606:4700:4700::1111', '2a00:1450:4001:81b::200e', '2001:200::1'],
  ...['::ffff:8.8.8.8', '64:ff9b::8.8.8.8'],
];

describe('isPublicAddress', () => {
  it.each(PRIVATE)('refuses %j', (address) => expect(isPublicAddress(address)).toBe(false));
  it.each(PUBLIC)('accepts %j', (address) => expect(isPublicAddress(address)).toBe(true));
});

describe('addresses that are refused without asking DNS', () => {
  it.each([
    // 127.0.0.1 as one number, in hex, in octal, shortened, mixed
    ...[
      'https://2130706433/',
      'https://0x7f000001/',
      'https://0x7F.0.0.1/',
      'https://017700000001/',
    ],
    ...['https://0177.0.0.1/', 'https://0x7f.1/', 'https://127.1/', 'https://127.0.1/'],
    ...['https://0/', 'https://0x0/', 'https://0xffffffff/'],
    // the metadata service in other clothes
    ...['https://169.254.169.254/latest/meta-data/', 'https://2852039166/', 'https://0xa9fea9fe/'],
    ...['https://0251.0376.0251.0376/', 'https://[::ffff:a9fe:a9fe]/', 'https://100.100.100.200/'],
    // digits that are not ASCII, percent encoding, other dots
    ...[
      'https://１２７.０.０.１/',
      'https://①②⑦.⓪.⓪.①/',
      'https://127。0。0。1/',
      'https://%31%32%37.0.0.1/',
    ],
    // trailing dot, other port, backslashes
    ...['https://127.0.0.1./', 'https://127.0.0.1:8443/', 'https:\\\\127.0.0.1\\admin'],
    ...['https://169.254.169.254\\@example.com/', 'https://10.0.0.1:443/', 'https://192.168.1.1'],
    // IPv6: loopback, unique local, link-local, mapped, NAT64, compatible
    ...['https://[::1]/', 'https://[0:0:0:0:0:0:0:1]/', 'https://[::]/', 'https://[::1]:8443/'],
    ...['https://[fd00:ec2::254]/latest/', 'https://[fe80::1]/', 'https://[fc00::1]/'],
    ...[
      'https://[::ffff:127.0.0.1]/',
      'https://[0:0:0:0:0:ffff:7f00:1]/',
      'https://[::127.0.0.1]/',
    ],
    ...['https://[64:ff9b::7f00:1]/', 'https://[64:ff9b::10.0.0.1]/', 'https://[ff02::1]/'],
  ])('%s', async (url) => {
    const refused = await assertSafeUrl(url).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(UnsafeUrlError);
    expect((refused as Error).message).toMatch(/private or reserved network/);
    expect(dns.lookup).not.toHaveBeenCalled();
  });

  it.each([
    ['', /not a complete web address/],
    ['example.com/hook', /not a complete web address/],
    ['//example.com/hook', /not a complete web address/],
    ['https://', /not a complete web address/],
    ['https://256.256.256.256/', /not a complete web address/],
    ['https://[fe80::1%25eth0]/', /not a complete web address/],
    ['https://127.0.0.1%00.example.com/', /not a complete web address/],
    ['https://example.com:65536/', /not a complete web address/],
    ['http://example.com/', /start with https/],
    ['ftp://example.com/', /start with https/],
    ['file:///etc/passwd', /start with https/],
    ['gopher://127.0.0.1:6379/_FLUSHALL', /start with https/],
    ['data:text/plain,hello', /start with https/],
    ['javascript:alert(1)', /start with https/],
    ['ws://localhost/', /start with https/],
    ['https://user:password@example.com/', /user name or a password/],
    ['https://token@example.com/', /user name or a password/],
    ['https://:password@example.com/', /user name or a password/],
    ['https://example.com@127.0.0.1/', /user name or a password/],
    ['https://example.com:22/', /Port 22 belongs to another protocol/],
    ['https://example.com:25/', /Port 25/],
    ['https://example.com:0/', /Port 0/],
    ['https://example.com:6667/', /Port 6667/],
  ])('%s', async (url, message) => {
    const refused = await assertSafeUrl(url).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(UnsafeUrlError);
    expect((refused as Error).message).toMatch(message);
    expect(dns.lookup).not.toHaveBeenCalled();
  });

  it('never repeats the password of an address', async () => {
    const refused = await assertSafeUrl('https://bot:hunter2@example.com/').catch((e: Error) => e);
    expect(String((refused as Error).message)).not.toContain('hunter2');
  });

  it('refuses them in safeRequest too, before the transport is used', async () => {
    for (const url of ['https://127.1/', 'http://example.com/', 'https://a:b@example.com/']) {
      await expect(safeRequest({ url })).rejects.toBeInstanceOf(UnsafeUrlError);
    }
    expect(fakes.fetchCalls).toHaveLength(0);
  });
});

describe('what the transport is told and what it reports', () => {
  const url = 'https://hooks.example.com/';

  it('must not follow redirects', async () => {
    fakes.fetchRoutes.push({ prefix: url, status: 200, body: '' });
    await safeRequest({ url });
    expect(fakes.fetchCalls[0]!.init).toMatchObject({ redirect: 'manual' });
  });

  const withCode = (code: unknown) => Object.assign(new Error('connect 10.0.0.5:443'), { code });
  it.each([
    ['The host refused the connection', withCode('ECONNREFUSED')],
    // The built-in fetch wraps what really happened.
    [
      'The host refused the connection',
      new TypeError('fetch failed', { cause: withCode('ECONNREFUSED') }),
    ],
    ['The request failed (EADDRNOTAVAIL)', withCode('EADDRNOTAVAIL')],
    ['The request failed', withCode('connect 10.0.0.5:443')],
    ['The request failed', withCode(42)],
    ['The request failed', new Error('connect 10.0.0.5:443')],
    ['The request failed', 'connect 10.0.0.5:443'],
    ['The request failed', null],
  ])('says "%s" without details of the network', async (message, thrown) => {
    setProviders({ fetch: () => Promise.reject(thrown) });
    await expect(safeRequest({ url })).rejects.toMatchObject({
      name: 'SafeRequestError',
      reason: 'network',
      message,
    });
  });
});

describe('names', () => {
  it('accepts a name that leads to public addresses, on any web port', async () => {
    resolvesTo('93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946');
    expect((await assertSafeUrl('https://hooks.example.com/a?b=c')).href).toBe(
      'https://hooks.example.com/a?b=c',
    );
    await assertSafeUrl('https://n8n.example.com:5678/webhook/x');
    await assertSafeUrl('https://hooks.example.com.:8443/');
    await assertSafeUrl('https://1.1.1.1/');
    expect(dns.lookup.mock.calls.map(([host]) => host)).toEqual([
      'hooks.example.com',
      'n8n.example.com',
      'hooks.example.com.',
    ]);
  });

  it.each([
    ['loopback', ['127.0.0.1']],
    ['loopback over IPv6', ['::1']],
    ['a private network', ['10.1.2.3']],
    ['the metadata service', ['169.254.169.254']],
    ['a mapped loopback address', ['::ffff:127.0.0.1']],
    ['a NAT64 address of a private host', ['64:ff9b::a00:1']],
    ['a unique local address', ['fd12:3456::1']],
    ['a link-local address with a zone', ['fe80::1%3']],
    ['one private address among public ones', ['93.184.216.34', '10.0.0.5']],
    ['one private IPv6 address among public ones', ['93.184.216.34', '::1']],
    ['nothing', []],
  ])('refuses a name that leads to %s', async (_label, addresses) => {
    resolvesTo(...addresses);
    const refused = await assertSafeUrl('https://hooks.example.com/').catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(UnsafeUrlError);
    // The name is the caller's own input. Where it leads inside our network is not theirs to know.
    for (const address of addresses) expect((refused as Error).message).not.toContain(address);
  });

  it('refuses localhost behind https, with a trailing dot and as a subdomain', async () => {
    resolvesTo('127.0.0.1', '::1');
    for (const url of ['https://localhost/', 'https://localhost./', 'https://api.localhost/']) {
      await expect(assertSafeUrl(url)).rejects.toBeInstanceOf(UnsafeUrlError);
    }
    for (const url of [
      'http://localhost./',
      'http://api.localhost/',
      'http://localhost.example.com/',
    ]) {
      await expect(assertSafeUrl(url)).rejects.toThrow(/start with https/);
    }
  });

  it('says when a name does not exist, or cannot be looked up', async () => {
    const dnsError = (code: string) =>
      Object.assign(new Error(`getaddrinfo ${code} internal-dns.corp`), { code });
    dns.lookup.mockRejectedValueOnce(dnsError('ENOTFOUND'));
    await expect(assertSafeUrl('https://typo.example.com/')).rejects.toMatchObject({
      name: 'SafeRequestError',
      reason: 'network',
      message: 'The host name could not be found',
    });
    dns.lookup.mockRejectedValueOnce(dnsError('EAI_AGAIN'));
    await expect(assertSafeUrl('https://hooks.example.com/')).rejects.toThrow(/at the moment/);
  });

  it('does not wait forever for a slow name server', async () => {
    dns.lookup.mockReturnValue(new Promise(() => undefined));
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('too slow', 'TimeoutError')), 20);
      return controller.signal;
    });
    const err = await assertSafeUrl('https://hooks.example.com/').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SafeRequestError);
    expect(err).toMatchObject({ reason: 'timeout' });
  });
});

describe('localhost during development', () => {
  it('allows http://localhost and http://127.0.0.1 with any port', async () => {
    resolvesTo('::1', '127.0.0.1');
    await assertSafeUrl('http://localhost:5678/webhook');
    await assertSafeUrl('http://127.0.0.1:3000/');
    await assertSafeUrl('http://2130706433:3000/'); // The same address in another notation.
  });

  it('allows nothing else over http, not even other loopback addresses', async () => {
    for (const url of [
      'http://127.0.0.2/',
      'http://[::1]/',
      'http://0.0.0.0/',
      'http://10.0.0.1/',
    ]) {
      await expect(assertSafeUrl(url)).rejects.toThrow(/start with https/);
    }
  });

  it('refuses localhost when the hosts file sends it somewhere else', async () => {
    resolvesTo('10.0.0.5');
    await expect(assertSafeUrl('http://localhost:3000/')).rejects.toBeInstanceOf(UnsafeUrlError);
    resolvesTo('93.184.216.34');
    await expect(assertSafeUrl('http://localhost:3000/')).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it('is over in production', async () => {
    setConfigForTests(PRODUCTION);
    resolvesTo('127.0.0.1');
    for (const url of ['http://localhost:3000/', 'http://127.0.0.1/', 'http://2130706433/']) {
      const refused = await assertSafeUrl(url).catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(UnsafeUrlError);
      expect((refused as Error).message).toBe(
        'Only addresses that start with https:// are allowed.',
      );
    }
    resolvesTo('93.184.216.34');
    await assertSafeUrl('https://hooks.example.com/');
  });
});
