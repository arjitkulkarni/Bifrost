import { useEffect, useState } from 'react';
import { CircleAlert, CircleCheck, CircleDashed } from 'lucide-react';
import type { OutboundWebhookDTO, WebhookTestDTO } from '@bifrost/shared';
import {
  Badge,
  Button,
  Code,
  Dialog,
  ErrorState,
  SegmentedControl,
  Skeleton,
} from '@/components/ui';
import { useIsLive, useTestWebhook } from '@/data/hooks';
import { EVENTS } from './catalog';

export interface TestRequestDialogProps {
  webhook: OutboundWebhookDTO | null;
  onClose: () => void;
}

type View = 'request' | 'body' | 'check';
const VIEWS = [
  { value: 'request', label: 'Request' },
  { value: 'body', label: 'Body, indented' },
  { value: 'check', label: 'Check it yourself' },
] as const;

/** Shows the exact request a receiver gets. A live workspace sends it, the sample only builds it. */
export function TestRequestDialog({ webhook, onClose }: TestRequestDialogProps) {
  const test = useTestWebhook();
  const isLive = useIsLive();
  const { mutate, reset } = test;
  const id = webhook?.id ?? null;

  useEffect(() => {
    if (id) mutate(id);
    else reset();
  }, [id, mutate, reset]);

  return (
    <Dialog
      open={webhook !== null}
      onOpenChange={(open) => !open && onClose()}
      size="lg"
      title={`Test request for ${webhook?.name ?? 'webhook'}`}
      description={
        isLive
          ? 'One real request, signed with the secret of this webhook and marked as a test.'
          : 'Built and signed in this browser, then stopped. In the sample nothing is sent.'
      }
      footer={<Button onClick={onClose}>Close</Button>}
    >
      {test.isError ? (
        <ErrorState
          title={isLive ? 'Could not send the request' : 'Could not build the request'}
          error={test.error}
          onRetry={() => id && mutate(id)}
        />
      ) : test.data ? (
        <Result result={test.data} />
      ) : (
        <div aria-busy className="space-y-4">
          <Skeleton className="h-6 w-64" />
          <Skeleton className="h-56" />
        </div>
      )}
    </Dialog>
  );
}

/** The sample has no stored secrets, so the store signs with this fixed one. */
const SAMPLE_SECRET = 'whsec_sample';

function Result({ result }: { result: WebhookTestDTO }) {
  const [view, setView] = useState<View>('request');
  const { envelope, headers, url } = result;
  // The signature covers these exact characters. Re-indented JSON would not match it.
  const body = JSON.stringify(envelope);

  return (
    <div>
      <div role="status" className="flex flex-wrap items-center gap-2">
        <Badge tone="success" icon={<CircleCheck aria-hidden />}>
          Signed
        </Badge>
        <Answer result={result} />
        <span className="text-sm text-ink-muted">
          Event: {EVENTS[envelope.type].label.toLowerCase()}, the first one this webhook listens to
        </span>
      </div>

      {result.error && <p className="mt-3 text-sm text-danger-fg">{result.error}</p>}

      <SegmentedControl
        label="What to show"
        className="mt-5"
        options={VIEWS}
        value={view}
        onValueChange={setView}
      />

      <div className="mt-3 min-h-64 text-sm text-ink-4">
        {view === 'request' && (
          <>
            <Code block wrap copy="request">
              {asHttp(url, headers, body)}
            </Code>
            <p className="mt-2">
              The signature is an HMAC-SHA256 over the timestamp, a dot and the exact body, so a
              receiver can tell that the request is genuine, unchanged and recent.
            </p>
          </>
        )}
        {view === 'body' && (
          <>
            <Code block copy="body">
              {JSON.stringify(envelope, null, 2)}
            </Code>
            <p className="mt-2">
              Indented for reading. The body that was signed has no spaces or line breaks.
            </p>
          </>
        )}
        {view === 'check' && (
          <>
            <p>
              Paste this into a terminal that has openssl. The result is the value after{' '}
              <code className="text-ink-2">sha256=</code> in the signature header.
            </p>
            <Code block wrap copy="command" className="mt-3">
              {`printf '%s' '${`${headers['X-Bifrost-Timestamp']}.${body}`.replace(/'/g, `'\\''`)}' | openssl dgst -sha256 -hmac '${result.simulated ? SAMPLE_SECRET : 'YOUR_SIGNING_SECRET'}'`}
            </Code>
            <p className="mt-2 text-ink-muted">
              Expected:{' '}
              <code className="break-all">
                {headers['X-Bifrost-Signature']?.replace('sha256=', '')}
              </code>
            </p>
            <p className="mt-3">
              {result.simulated ? (
                <>
                  Secrets are shown once and not kept, so every test here is signed with{' '}
                  <code className="text-ink-2">{SAMPLE_SECRET}</code>.
                </>
              ) : (
                'Put in the signing secret that was shown when the webhook was added.'
              )}
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function Answer({ result }: { result: WebhookTestDTO }) {
  const { simulated, responseStatus: status, durationMs } = result;
  if (simulated)
    return (
      <Badge dashed icon={<CircleDashed aria-hidden />}>
        Not sent
      </Badge>
    );
  const took = durationMs === null ? '' : ` after ${durationMs} ms`;
  if (status === null)
    return (
      <Badge tone="danger" icon={<CircleAlert aria-hidden />}>
        No answer{took}
      </Badge>
    );
  const good = status < 300;
  return (
    <Badge
      tone={good ? 'success' : 'danger'}
      icon={good ? <CircleCheck aria-hidden /> : <CircleAlert aria-hidden />}
    >
      Answered {status}
      {took}
    </Badge>
  );
}

function asHttp(url: string, headers: Record<string, string>, body: string): string {
  const { pathname, search, host } = new URL(url);
  const lines = [
    `POST ${pathname}${search} HTTP/1.1`,
    `Host: ${host}`,
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
  ];
  return `${lines.join('\n')}\n\n${body}`;
}
