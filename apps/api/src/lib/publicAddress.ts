import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { getConfig } from '../config/env';

/**
 * Which addresses the server may contact on behalf of other people.
 *
 * Webhook receivers are typed in by users, preview deployments are reported by repositories. The
 * server stands inside a network that those people cannot reach, so without this check they could
 * point it at the database next door or at the metadata service of the cloud provider, which hands
 * out credentials. What counts is the address a name leads to, never the name itself.
 */

/** The address must not be requested at all: wrong scheme, credentials in it, or a private target. */
export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

function subnets(family: 'ipv4' | 'ipv6', list: string[]): BlockList {
  const result = new BlockList();
  for (const subnet of list) {
    const [network = '', prefix] = subnet.split('/');
    result.addSubnet(network, Number(prefix), family);
  }
  return result;
}

const LOOPBACK = subnets('ipv4', ['127.0.0.0/8']);
LOOPBACK.addAddress('::1', 'ipv6');

/**
 * From the IANA registry of special-purpose addresses, and one that only a cloud provider knows.
 * None of them is a host on the internet.
 */
const SPECIAL_IPV4 = subnets('ipv4', [
  '0.0.0.0/8', // this host, this network
  '10.0.0.0/8', // private
  '100.64.0.0/10', // carrier-grade NAT
  '127.0.0.0/8', // loopback
  '168.63.129.16/32', // looks public, but within Azure it is the platform itself
  '169.254.0.0/16', // link-local, among them the metadata services
  '172.16.0.0/12', // private
  '192.0.0.0/24', // protocol assignments
  '192.0.2.0/24', // documentation
  '192.88.99.0/24', // former 6to4 relays
  '192.168.0.0/16', // private
  '198.18.0.0/15', // benchmarks
  '198.51.100.0/24', // documentation
  '203.0.113.0/24', // documentation
  '224.0.0.0/4', // multicast
  '240.0.0.0/4', // reserved and broadcast
]);

/**
 * All public IPv6 hosts live in here. Loopback, unique local, link-local and multicast addresses do
 * not, so a range that nobody thought of is refused instead of let through.
 */
const GLOBAL_IPV6 = subnets('ipv6', ['2000::/3']);
const SPECIAL_IPV6 = subnets('ipv6', [
  '2001::/23', // protocol assignments, among them Teredo tunnels
  '2001:db8::/32', // documentation
  '2002::/16', // 6to4 tunnels, which carry any IPv4 address
  '3fff::/20', // documentation
]);
/** IPv4 in IPv6 clothes: mapped (::ffff:a.b.c.d) and NAT64 (64:ff9b::a.b.c.d). */
const CARRIES_IPV4 = subnets('ipv6', ['::ffff:0:0/96', '64:ff9b::/96']);

function carriedIpv4(address: string): string {
  // The URL parser turns every notation into lower-case hex groups; an omitted group is zero.
  const groups = new URL(`https://[${address}]/`).hostname.slice(1, -1).split(':');
  const [high = 0, low = 0] = groups.slice(-2).map((group) => parseInt(group || '0', 16));
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) return !SPECIAL_IPV4.check(address);
  // "%eth0" names a network card, which only makes sense for addresses inside the local network.
  if (isIP(address) !== 6 || address.includes('%')) return false;
  if (CARRIES_IPV4.check(address, 'ipv6')) return isPublicAddress(carriedIpv4(address));
  return GLOBAL_IPV6.check(address, 'ipv6') && !SPECIAL_IPV6.check(address, 'ipv6');
}

const isLoopback = (address: string) =>
  LOOPBACK.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');

/** On a developer's machine the receiver may run next to the API: an n8n instance, a preview. */
const isLocalDevelopment = (url: URL) =>
  !getConfig().isProduction &&
  url.protocol === 'http:' &&
  (url.hostname === 'localhost' || url.hostname === '127.0.0.1');

function assertAllowed(url: URL, addresses: LookupAddress[]): void {
  const allowed = isLocalDevelopment(url) ? isLoopback : isPublicAddress;
  // One private address among public ones is enough: which of them is used is not up to us.
  if (addresses.length > 0 && addresses.every(({ address }) => allowed(address))) return;
  throw new UnsafeUrlError(
    `${url.hostname} leads to a private or reserved network. Bifröst only contacts public addresses.`,
  );
}

const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, '');

function literalAddress(url: URL): LookupAddress[] | null {
  const family = isIP(hostOf(url));
  return family ? [{ address: hostOf(url), family }] : null;
}

/** Ports the fetch standard refuses, because other protocols live there (mail, SSH, IRC, ...). */
const OTHER_PROTOCOLS = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102,
  103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465,
  512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993,
  995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668,
  6669, 6679, 6697, 10080,
]);

/**
 * Everything that can be judged without asking DNS. The URL parser already understands the tricks
 * with numbers (2130706433, 0x7f.1 and 0177.0.0.1 all come out as 127.0.0.1).
 */
export function parseWebUrl(raw: string | URL): URL {
  if (!URL.canParse(String(raw))) {
    throw new UnsafeUrlError('This is not a complete web address. It has to start with https://');
  }
  const url = new URL(raw);
  if (url.protocol !== 'https:' && !isLocalDevelopment(url)) {
    throw new UnsafeUrlError(
      getConfig().isProduction
        ? 'Only addresses that start with https:// are allowed.'
        : 'Only addresses that start with https:// are allowed. http:// works for localhost and 127.0.0.1 during development.',
    );
  }
  if (url.username || url.password) {
    throw new UnsafeUrlError('The address must not contain a user name or a password.');
  }
  if (url.port && OTHER_PROTOCOLS.has(Number(url.port))) {
    throw new UnsafeUrlError(`Port ${url.port} belongs to another protocol, not to a web server.`);
  }
  const literal = literalAddress(url);
  if (literal) assertAllowed(url, literal);
  return url;
}

/**
 * The addresses of the host, all of them checked. The caller has to connect to one of these and
 * must not ask DNS again, because the next answer may be a different one.
 */
export async function resolveWebUrl(
  url: URL,
  signal?: AbortSignal | null,
): Promise<LookupAddress[]> {
  const addresses =
    literalAddress(url) ?? (await untilAborted(lookup(hostOf(url), { all: true }), signal));
  assertAllowed(url, addresses);
  return addresses;
}

/** A DNS lookup cannot be cancelled, and a slow name server can take its time. Stop waiting. */
function untilAborted<T>(work: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}
