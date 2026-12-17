import { getEventListeners } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setProviders } from '../src/context';
import { UnsafeUrlError, guardedFetch, safeRequest } from '../src/lib/safeHttp';
import { resetFakes } from './setup';
import {
  TEST_CERTIFICATE,
  closeServers,
  eventually,
  httpServer,
  httpsServer,
  rawServer,
} from './safeHttp.helpers';

const dns = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('node:dns/promises', () => ({ ...dns, default: dns }));

const answer = (...addresses: string[]) =>
  addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));

beforeEach(() => {
  resetFakes();
  setProviders({ fetch: guardedFetch });
  dns.lookup.mockReset().mockResolvedValue(answer('127.0.0.1'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await closeServers();
});

const failureOf = (promise: Promise<unknown>) =>
  promise.then(
    () => Promise.reject(new Error('expected a failure')),
    (err: unknown) => err as Error & { reason?: string },
  );

describe('a normal exchange', () => {
  it('sends the request and returns status, headers and body', async () => {
    let seen: { method?: string; url?: string; headers?: http.IncomingHttpHeaders } = {};
    const server = await httpServer((req, res) => {
      seen = { method: req.method, url: req.url, headers: req.headers };
      res.writeHead(418, { 'Content-Type': 'application/json', 'X-Mixed-Case': 'Yes' });
      res.end('{"tea":"größer"}');
    });
    const result = await safeRequest({
      url: `${server.url}/pot?kind=a%20b#fragment`,
      headers: { 'X-Custom': 'value' },
    });
    expect(result).toMatchObject({ status: 418, body: '{"tea":"größer"}', truncated: false });
    expect(result.headers).toMatchObject({
      'content-type': 'application/json',
      'x-mixed-case': 'Yes',
    });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(seen).toMatchObject({ method: 'GET', url: '/pot?kind=a%20b' });
    expect(seen.headers).toMatchObject({
      host: `127.0.0.1:${server.port}`,
      'x-custom': 'value',
      'user-agent': 'Bifrost/1.0',
      'accept-encoding': 'identity',
      connection: 'close',
    });
  });

  it('posts the exact bytes with their length', async () => {
    const chunks: Buffer[] = [];
    let length: string | undefined;
    const server = await httpServer((req, res) => {
      length = req.headers['content-length'];
      req.on('data', (chunk: Buffer) => chunks.push(chunk)).on('end', () => res.end('ok'));
    });
    const body = JSON.stringify({ title: 'Grüße 🌉', big: 'x'.repeat(200_000) });
    const result = await safeRequest({
      url: server.url,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    expect(result).toMatchObject({ status: 200, body: 'ok' });
    expect(Buffer.concat(chunks).toString('utf8')).toBe(body);
    expect(length).toBe(String(Buffer.byteLength(body)));
  });

  it('opens a new connection for every request and closes it afterwards', async () => {
    const server = await httpServer((_req, res) => res.end('done'));
    for (let i = 0; i < 3; i++) await safeRequest({ url: server.url });
    expect(server.accepted).toBe(3);
    await eventually(() => server.open.size === 0, 'all connections are closed');
  });

  it('closes the connection even when the server wants to keep it', async () => {
    const server = await rawServer((socket) =>
      socket.write('HTTP/1.1 200 OK\r\nConnection: keep-alive\r\nContent-Length: 2\r\n\r\nok'),
    );
    expect((await safeRequest({ url: server.url })).body).toBe('ok');
    await eventually(() => server.open.size === 0, 'the connection is closed');
  });

  it('asks for the headers only with HEAD', async () => {
    let method: string | undefined;
    const server = await httpServer((req, res) => {
      method = req.method;
      res.writeHead(200, { 'Content-Length': '5000000', 'X-Page': 'home' });
      res.end();
    });
    const result = await safeRequest({ url: server.url, method: 'HEAD' });
    expect(method).toBe('HEAD');
    expect(result).toMatchObject({ status: 200, body: '', truncated: false });
    expect(result.headers['x-page']).toBe('home');
    await eventually(() => server.open.size === 0, 'the connection is closed');
  });

  it('ignores a body that a server sends after HEAD all the same', async () => {
    const server = await rawServer((socket) =>
      socket.write('HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello'),
    );
    const result = await safeRequest({ url: server.url, method: 'HEAD' });
    expect(result).toMatchObject({ status: 200, body: '' });
    await eventually(() => server.open.size === 0, 'the connection is closed');
  });

  it.each([204, 205, 304])('accepts an answer without a body (%d)', async (status) => {
    const server = await rawServer((socket) => socket.write(`HTTP/1.1 ${status} Fine\r\n\r\n`));
    expect(await safeRequest({ url: server.url })).toMatchObject({ status, body: '' });
    await eventually(() => server.open.size === 0, 'the connection is closed');
  });

  it('waits for the real answer after a provisional one', async () => {
    const server = await rawServer((socket) =>
      socket.write(
        'HTTP/1.1 103 Early Hints\r\nLink: </a>\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok',
      ),
    );
    expect(await safeRequest({ url: server.url })).toMatchObject({ status: 200, body: 'ok' });
  });

  it('works like fetch for other callers: URL objects, Request objects, JSON, statusText', async () => {
    const server = await httpServer((req, res) => {
      const chunks: Buffer[] = [];
      req
        .on('data', (c: Buffer) => chunks.push(c))
        .on('end', () => {
          res.writeHead(201, 'Made');
          res.end(JSON.stringify({ method: req.method, got: Buffer.concat(chunks).toString() }));
        });
    });
    const viaUrl = await guardedFetch(new URL(server.url));
    expect(viaUrl.ok).toBe(true);
    expect(viaUrl.statusText).toBe('Made');
    expect(await viaUrl.json()).toEqual({ method: 'GET', got: '' });
    const viaRequest = await guardedFetch(new Request(server.url, { method: 'PUT', body: 'abc' }));
    expect(await viaRequest.json()).toEqual({ method: 'PUT', got: 'abc' });
  });

  it('keeps headers that occur more than once', async () => {
    const server = await httpServer((_req, res) => {
      res.writeHead(200, { 'Set-Cookie': ['a=1', 'b=2'] }).end();
    });
    expect((await guardedFetch(server.url)).headers.getSetCookie()).toEqual(['a=1', 'b=2']);
  });
});

describe('size', () => {
  it('stops reading at the limit and hangs up', async () => {
    let sent = 0;
    const server = await httpServer((_req, res) => {
      const chunk = Buffer.alloc(64 * 1024, 'a');
      const more = () => {
        while (!res.destroyed) {
          sent += chunk.length;
          if (!res.write(chunk)) return void res.once('drain', more);
        }
      };
      more();
    });
    const result = await safeRequest({ url: server.url, maxBytes: 100_000 });
    expect(result).toMatchObject({ status: 200, truncated: true });
    expect(result.body).toBe('a'.repeat(100_000));
    await eventually(() => server.open.size === 0, 'the connection is closed');
    // Only what fits into the buffers on the way was sent, not an endless stream.
    expect(sent).toBeLessThan(50 * 1024 * 1024);
  });

  it('does not call an answer of exactly the limit truncated', async () => {
    const server = await httpServer((_req, res) => res.end('12345'));
    expect(await safeRequest({ url: server.url, maxBytes: 5 })).toMatchObject({
      body: '12345',
      truncated: false,
    });
    expect(await safeRequest({ url: server.url, maxBytes: 4 })).toMatchObject({
      body: '1234',
      truncated: true,
    });
    expect(await safeRequest({ url: server.url, maxBytes: 0 })).toMatchObject({
      body: '',
      truncated: true,
    });
  });

  it('puts characters together again that arrive in pieces, and drops one cut by the limit', async () => {
    const bytes = Buffer.from('a€b€', 'utf8');
    const server = await httpServer((_req, res) => {
      let i = 0;
      const next = () => {
        if (i === bytes.length) {
          res.end();
          return;
        }
        res.write(bytes.subarray(i, ++i));
        setTimeout(next, 2);
      };
      next();
    });
    expect((await safeRequest({ url: server.url })).body).toBe('a€b€');
    const cut = await safeRequest({ url: server.url, maxBytes: 6 });
    expect(cut).toMatchObject({ body: 'a€b', truncated: true });
  });

  it('marks a character that the server never finished', async () => {
    const server = await httpServer((_req, res) => res.end(Buffer.from([0x6f, 0x6b, 0xe2, 0x82])));
    const result = await safeRequest({ url: server.url });
    expect(result).toMatchObject({ body: 'ok\ufffd', truncated: false });
  });

  it('refuses headers without end', async () => {
    const server = await rawServer((socket) => {
      socket.write('HTTP/1.1 200 OK\r\n');
      const timer = setInterval(() => socket.write(`X-Filler: ${'a'.repeat(4096)}\r\n`), 1);
      socket.on('close', () => clearInterval(timer));
    });
    const err = await failureOf(safeRequest({ url: server.url }));
    expect(err).toMatchObject({
      reason: 'network',
      message: 'The headers of the answer are too large',
    });
    await eventually(() => server.open.size === 0, 'the connection is closed');
  });
});

describe('time', () => {
  const timed = async (url: string, timeoutMs = 250) => {
    const started = Date.now();
    const err = await failureOf(safeRequest({ url, timeoutMs }));
    return { err, took: Date.now() - started };
  };

  it('gives up on a server that never answers', async () => {
    const server = await httpServer(() => undefined);
    const { err, took } = await timed(server.url);
    expect(err).toMatchObject({
      name: 'SafeRequestError',
      reason: 'timeout',
      message: 'No complete answer within 0.25 seconds',
    });
    expect(took).toBeGreaterThanOrEqual(240);
    expect(took).toBeLessThan(2_000);
    await eventually(() => server.open.size === 0, 'the connection is closed');
  });

  it.each([
    ['headers', 'HTTP/1.1 200 OK\r\nX-Slow: '],
    ['a body', 'HTTP/1.1 200 OK\r\nContent-Length: 100000\r\n\r\n'],
  ])('gives up on a server that drips %s', async (_label, start) => {
    const server = await rawServer((socket) => {
      socket.write(start);
      const timer = setInterval(() => socket.write('a'), 20);
      socket.on('close', () => clearInterval(timer));
    });
    const { err, took } = await timed(server.url);
    expect(err).toMatchObject({ reason: 'timeout' });
    expect(took).toBeLessThan(2_000);
    await eventually(() => server.open.size === 0, 'the connection is closed');
  });

  it('counts a slow name server as well', async () => {
    dns.lookup.mockReturnValue(new Promise(() => undefined));
    const { err, took } = await timed('http://localhost:5999/', 100);
    expect(err).toMatchObject({ reason: 'timeout' });
    expect(took).toBeLessThan(2_000);
  });

  it('obeys the abort signal of other callers in every phase', async () => {
    const reason = new Error('changed my mind');
    const aborted = new AbortController();
    aborted.abort(reason);
    const never = await httpServer(() => undefined);
    await expect(guardedFetch(never.url, { signal: aborted.signal })).rejects.toBe(reason);
    await expect(
      guardedFetch(new Request(never.url, { signal: aborted.signal })),
    ).rejects.toMatchObject({ message: reason.message });
    expect(never.accepted).toBe(0);
    dns.lookup.mockReturnValueOnce(new Promise(() => undefined));
    await expect(guardedFetch('http://localhost:5999/', { signal: aborted.signal })).rejects.toBe(
      reason,
    );

    const waiting = new AbortController();
    const pending = guardedFetch(never.url, { signal: waiting.signal });
    await eventually(() => never.accepted === 1, 'the server was reached');
    waiting.abort(reason);
    await expect(pending).rejects.toBe(reason);

    const slow = await httpServer((_req, res) => void res.write('start'));
    const reading = new AbortController();
    const response = await guardedFetch(slow.url, { signal: reading.signal });
    const text = response.text();
    setTimeout(() => reading.abort(reason), 20);
    await expect(text).rejects.toBe(reason);
    await eventually(() => never.open.size + slow.open.size === 0, 'all connections are closed');
  });

  it('leaves nothing behind on a signal that lives longer than the request', async () => {
    const server = await httpServer((_req, res) => res.end('ok'));
    const { signal } = new AbortController();
    const url = server.url.replace('127.0.0.1', 'localhost');
    expect(await (await guardedFetch(url, { signal })).text()).toBe('ok');
    await eventually(() => getEventListeners(signal, 'abort').length === 0, 'no listener is left');
  });
});

describe('servers that misbehave', () => {
  it.each([
    [
      'hangs up without an answer',
      null,
      'The host closed the connection before the answer was complete',
    ],
    [
      'hangs up in the middle of the body',
      'HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nshort',
      'The host closed the connection before the answer was complete',
    ],
    ['does not speak HTTP', '220 mail.example.com ESMTP\r\n', 'The answer was not valid HTTP'],
    [
      'invents a status',
      'HTTP/1.1 999 Odd\r\nContent-Length: 0\r\n\r\n',
      'The answer was not valid HTTP',
    ],
    [
      'answers with status 0',
      'HTTP/1.1 000 Odd\r\nContent-Length: 0\r\n\r\n',
      'The answer was not valid HTTP',
    ],
    [
      'switches the protocol',
      'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n',
      'The answer was not valid HTTP',
    ],
  ])('%s', async (label, bytes, message) => {
    const server = await rawServer((socket) => {
      if (bytes) socket.write(bytes);
      if (label.startsWith('hangs up')) socket.destroySoon();
    });
    const err = await failureOf(safeRequest({ url: server.url, timeoutMs: 3_000 }));
    expect(err).toMatchObject({ name: 'SafeRequestError', reason: 'network', message });
    await eventually(() => server.open.size === 0, 'the connection is closed');
  });

  it('accepts a strange reason phrase and ignores bytes after the answer', async () => {
    const server = await rawServer((socket) =>
      socket.write(
        'HTTP/1.1 200 O\x01K\xff\r\nContent-Length: 2\r\n\r\nokHTTP/1.1 garbage',
        'latin1',
      ),
    );
    expect(await safeRequest({ url: server.url })).toMatchObject({ status: 200, body: 'ok' });
  });

  it('says that nobody listens, without naming the address', async () => {
    const server = await httpServer(() => undefined);
    await server.close();
    const err = await failureOf(safeRequest({ url: server.url }));
    expect(err).toMatchObject({ reason: 'network', message: 'The host refused the connection' });
  });
});

describe('callers that do not use safeRequest', () => {
  it.each([
    ['http://hooks.example.com/', /start with https/],
    ['https://user:secret@hooks.example.com/', /user name or a password/],
    ['https://hooks.example.com:22/', /another protocol/],
    ['https://127.1/', /private or reserved network/],
    ['https://hooks.example.com/', /private or reserved network/],
  ])('get the same refusal for %s', async (url, message) => {
    const connect = vi.spyOn(net.Socket.prototype, 'connect');
    const err = await failureOf(guardedFetch(url));
    expect(err).toBeInstanceOf(UnsafeUrlError);
    expect(err.message).toMatch(message);
    expect(connect).not.toHaveBeenCalled();
  });
});

describe('redirects', () => {
  it.each([301, 302, 303, 307, 308])('returns %d instead of following it', async (status) => {
    const internal = await httpServer((_req, res) => res.end('secret'));
    const server = await httpServer((_req, res) => {
      res.writeHead(status, { Location: `${internal.url}/latest/meta-data/` });
      res.end('moved');
    });
    const result = await safeRequest({ url: server.url, method: 'POST', body: 'x' });
    expect(result).toMatchObject({ status, body: 'moved' });
    expect(result.headers.location).toContain('/latest/meta-data/');
    expect(server.accepted).toBe(1);
    expect(internal.accepted).toBe(0);
  });
});

describe('the connection goes to the address that was checked', () => {
  it('asks DNS once, so a second and different answer has no effect', async () => {
    const first = await httpServer((_req, res) => res.end('the checked one'));
    // Same port on another loopback address: this is where the second answer would lead.
    const second = await httpServer(
      (_req, res) => res.end('the other one'),
      '127.0.0.2',
      first.port,
    );
    dns.lookup.mockResolvedValueOnce(answer('127.0.0.1')).mockResolvedValue(answer('127.0.0.2'));
    const result = await safeRequest({ url: `http://localhost:${first.port}/` });
    expect(result.body).toBe('the checked one');
    expect(dns.lookup).toHaveBeenCalledTimes(1);
    expect(second.accepted).toBe(0);
  });

  it('tries the next checked address when the first one does not answer', async () => {
    const server = await httpServer((_req, res) => res.end('reached'));
    dns.lookup.mockResolvedValue(answer('::1', '127.0.0.1'));
    expect((await safeRequest({ url: `http://localhost:${server.port}/` })).body).toBe('reached');
  });

  it('does not connect at all when the name leads to a private address', async () => {
    const connect = vi.spyOn(net.Socket.prototype, 'connect');
    dns.lookup.mockResolvedValue(answer('169.254.169.254'));
    const err = await failureOf(safeRequest({ url: 'https://metadata.example.com/latest' }));
    expect(err).toBeInstanceOf(UnsafeUrlError);
    dns.lookup.mockResolvedValue(answer('93.184.216.34', '10.0.0.5'));
    await expect(safeRequest({ url: 'https://mixed.example.com/' })).rejects.toThrow(/private/);
    await expect(guardedFetch('https://[::ffff:7f00:1]/')).rejects.toBeInstanceOf(UnsafeUrlError);
    await expect(guardedFetch('http://example.com/')).rejects.toBeInstanceOf(UnsafeUrlError);
    expect(connect).not.toHaveBeenCalled();
  });
});

describe('https', () => {
  /** Plays the internet: notes which address is dialled and leads the connection to a local server. */
  function internet(port: number): string[] {
    const dialled: string[] = [];
    const connect = net.Socket.prototype.connect as (
      this: net.Socket,
      ...args: unknown[]
    ) => net.Socket;
    vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (
      this: net.Socket,
      ...args: unknown[]
    ) {
      const options = args[0] as net.TcpSocketConnectOpts;
      const lookup = options.lookup!;
      const redirected: net.LookupFunction = (host, opts, done) =>
        lookup(host, { ...opts, all: true }, (err, found) => {
          for (const { address } of found as Array<{ address: string }>) {
            dialled.push(`${address}:${options.port}`);
          }
          done(err, [{ address: '127.0.0.1', family: 4 }]);
        });
      return connect.call(this, { ...options, port, lookup: redirected }, args[1]);
    } as typeof net.Socket.prototype.connect);
    return dialled;
  }
  const trustTestCertificate = () => {
    const request = https.request;
    vi.spyOn(https, 'request').mockImplementation(((url: URL, options: https.RequestOptions) =>
      request(url, { ...options, ca: TEST_CERTIFICATE })) as typeof https.request);
  };

  it('connects to the checked address and proves who it talks to by the name', async () => {
    let host: string | undefined;
    const server = await httpsServer((req, res) => {
      host = req.headers.host;
      res.end('over TLS');
    });
    dns.lookup.mockResolvedValue(answer('93.184.216.34'));
    const dialled = internet(server.port);
    trustTestCertificate();
    const result = await safeRequest({ url: 'https://hooks.example.com/hook' });
    expect(result.body).toBe('over TLS');
    expect(dialled).toEqual(['93.184.216.34:443']);
    expect(host).toBe('hooks.example.com');
    expect(dns.lookup).toHaveBeenCalledTimes(1);
  });

  it('refuses a certificate that nobody vouches for, whatever the environment says', async () => {
    const reached = vi.fn();
    const server = await httpsServer((_req, res) => {
      reached();
      res.end();
    });
    dns.lookup.mockResolvedValue(answer('93.184.216.34'));
    internet(server.port);
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
    const err = await failureOf(safeRequest({ url: 'https://hooks.example.com/' }));
    vi.unstubAllEnvs();
    expect(err).toMatchObject({
      reason: 'network',
      message: 'The TLS certificate of the host is not signed by a known authority',
    });
    expect(reached).not.toHaveBeenCalled();
  });

  it('refuses a certificate for another host', async () => {
    const server = await httpsServer((_req, res) => res.end());
    dns.lookup.mockResolvedValue(answer('93.184.216.34'));
    internet(server.port);
    trustTestCertificate();
    const err = await failureOf(safeRequest({ url: 'https://elsewhere.example.com/' }));
    expect(err.message).toBe('The TLS certificate belongs to another host name');
  });

  it('says so when the other side does not speak TLS', async () => {
    const server = await httpServer((_req, res) => res.end());
    dns.lookup.mockResolvedValue(answer('93.184.216.34'));
    internet(server.port);
    const err = await failureOf(safeRequest({ url: 'https://hooks.example.com/' }));
    expect(err).toMatchObject({
      reason: 'network',
      message: 'The TLS handshake with the host failed',
    });
  });
});
