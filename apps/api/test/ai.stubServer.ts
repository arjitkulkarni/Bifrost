import {
  createServer,
  type IncomingHttpHeaders,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

/** A local server in the place of api.x.ai. Each request gets the next prepared reply. */

export interface StubRequest {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
}
export type Reply = (response: ServerResponse) => void;

export class StubServer {
  readonly requests: StubRequest[] = [];
  private replies: Reply[] = [];
  private constructor(
    private readonly server: Server,
    readonly url: string,
  ) {}

  static async start(): Promise<StubServer> {
    let stub: StubServer | null = null;
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        stub!.requests.push({
          method: request.method ?? '',
          path: request.url ?? '',
          headers: request.headers,
          body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
        });
        const reply = stub!.replies.shift();
        if (reply) reply(response);
        else response.writeHead(599).end('No reply was prepared.');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    stub = new StubServer(server, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    return stub;
  }

  /** Forgets earlier requests and prepares the next replies. */
  expect(...replies: Reply[]): this {
    this.requests.length = 0;
    this.replies = replies;
    return this;
  }

  get models(): unknown[] {
    return this.requests.map(({ body }) => body.model);
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
}

export const json =
  (status: number, body: unknown, headers: Record<string, string> = {}): Reply =>
  (response) =>
    response
      .writeHead(status, { 'content-type': 'application/json', ...headers })
      .end(typeof body === 'string' ? body : JSON.stringify(body));

/** An answer in the form that docs.x.ai shows for the Responses API. */
export const answered = (
  text: string,
  overrides: Record<string, unknown> = {},
  usage: Record<string, unknown> = {},
): Reply =>
  json(200, {
    id: 'resp_1',
    object: 'response',
    status: 'completed',
    model: 'grok-4.3',
    output: [
      { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'b3BhcXVl' },
      {
        type: 'message',
        id: 'msg_1',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text, annotations: [] }],
      },
    ],
    usage: {
      input_tokens: 1_200,
      input_tokens_details: { cached_tokens: 200 },
      output_tokens: 300,
      output_tokens_details: { reasoning_tokens: 500 },
      total_tokens: 2_000,
      ...usage,
    },
    ...overrides,
  });

/** Takes the request and never says anything. */
export const silent: Reply = () => undefined;
/** Begins to answer and stops in the middle. */
export const stalled: Reply = (response) => {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.write('{"status": "completed", ');
};
export const hungUp: Reply = (response) => {
  response.destroy();
};
