import { createPrivateKey } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net, { type AddressInfo, type Socket } from 'node:net';

/** Real servers on this machine, for tests of the outbound transport. Nothing leaves the computer. */

export interface LocalServer {
  port: number;
  url: string;
  /** Connections the server has accepted so far, and those that are still open. */
  accepted: number;
  open: Set<Socket>;
  close(): Promise<void>;
}

const running = new Set<LocalServer>();

async function start(server: net.Server, host: string, scheme: string, port = 0) {
  const local: LocalServer = {
    port: 0,
    url: '',
    accepted: 0,
    open: new Set(),
    close: () =>
      new Promise((resolve) => {
        running.delete(local);
        server.close(() => resolve());
        for (const socket of local.open) socket.destroy();
      }),
  };
  server.on('connection', (socket: Socket) => {
    local.accepted++;
    local.open.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => local.open.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  local.port = (server.address() as AddressInfo).port;
  local.url = `${scheme}://${host.includes(':') ? `[${host}]` : host}:${local.port}`;
  running.add(local);
  return local;
}

export const httpServer = (handler: http.RequestListener, host = '127.0.0.1', port = 0) =>
  start(http.createServer(handler), host, 'http', port);

/** Talks in raw bytes, to play a server that does not keep to the protocol. */
export const rawServer = (onRequest: (socket: Socket, request: string) => void) =>
  start(
    net.createServer((socket) => {
      let received = '';
      let answered = false;
      socket.on('data', (chunk) => {
        received += chunk.toString('latin1');
        if (answered || !received.includes('\r\n\r\n')) return;
        answered = true;
        onRequest(socket, received);
      });
    }),
    '127.0.0.1',
    'http',
  );

/**
 * A throwaway certificate for hooks.example.com, valid until 2126. The key protects nothing: it
 * exists so that the tests have a TLS server that no authority vouches for.
 */
export const TEST_CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBrDCCAVOgAwIBAgIUdpyas2qYGdx46nNoqmkEnfbhjswwCgYIKoZIzj0EAwIw
HDEaMBgGA1UEAwwRaG9va3MuZXhhbXBsZS5jb20wIBcNMjYxMjE1MTczNDU1WhgP
MjEyNjExMjExNzM0NTVaMBwxGjAYBgNVBAMMEWhvb2tzLmV4YW1wbGUuY29tMFkw
EwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE98AY6/hITMvAgLC0DZT3sag49Y+oB2/o
yUDTnV9bBlQ++YLtq2A2qn+rkjG6mPyHEVGX0vz/gfQtX2yBiwvxMqNxMG8wHQYD
VR0OBBYEFMXci/OVwqqK0ixmwhIBoYbi/eH6MB8GA1UdIwQYMBaAFMXci/OVwqqK
0ixmwhIBoYbi/eH6MA8GA1UdEwEB/wQFMAMBAf8wHAYDVR0RBBUwE4IRaG9va3Mu
ZXhhbXBsZS5jb20wCgYIKoZIzj0EAwIDRwAwRAIgZETEksH3YRcLg3mqMYN4xAiR
YBRREc4o3TsWlp9kX/cCIG351hcJpz2Wr8ePcDo3yZYvh8lgRlhQrvP+7n1oHqWB
-----END CERTIFICATE-----`;
const TEST_KEY = {
  kty: 'EC',
  crv: 'P-256',
  x: '98AY6_hITMvAgLC0DZT3sag49Y-oB2_oyUDTnV9bBlQ',
  y: 'PvmC7atgNqp_q5Ixupj8hxFRl9L8_4H0LV9sgYsL8TI',
  d: 'J9Dvbe0D94l4Tt9qMNolyEh836hL8AEnqtAX9u_fs08',
};

export const httpsServer = (handler: http.RequestListener) => {
  const key = createPrivateKey({ key: TEST_KEY, format: 'jwk' });
  return start(
    https.createServer(
      { cert: TEST_CERTIFICATE, key: key.export({ type: 'pkcs8', format: 'pem' }) },
      handler,
    ),
    '127.0.0.1',
    'https',
  );
};

export const closeServers = () => Promise.all([...running].map((server) => server.close()));

/** Waits until something is true, because the other end of a connection notices with a delay. */
export async function eventually(check: () => boolean, what: string, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
