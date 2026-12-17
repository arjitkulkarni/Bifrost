import type { ReactNode } from 'react';
import { CircleAlert, CircleCheck, CircleDashed, CircleX, type LucideIcon } from 'lucide-react';
import { Spinner } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDuration, formatNumber } from '@/lib/format';
import type { ChainCheck } from './chain';
import type { ApiCheck } from './useChainCheck';

interface Result {
  icon: LucideIcon | null;
  tone: string;
  text: string;
}

const NONE: Result = { icon: CircleDashed, tone: 'text-ink-muted', text: 'Not checked yet' };
const WORKING: Result = { icon: null, tone: 'text-ink-muted', text: 'Checking' };

const broken = (seq: number | null): Result => ({
  icon: CircleX,
  tone: 'text-danger-fg',
  text: `Entry ${formatNumber(seq)} does not match`,
});

function ofBrowser(check: ChainCheck | null, isWorking: boolean): Result {
  if (isWorking) return WORKING;
  if (!check) return NONE;
  if (check.brokenSeq !== null) return broken(check.brokenSeq);
  const range = `${formatNumber(check.first)} to ${formatNumber(check.last)}`;
  return {
    icon: CircleCheck,
    tone: 'text-success-fg',
    text: `Entries ${range} match, worked out in ${formatDuration(check.ms)}`,
  };
}

function ofApi(api: ApiCheck | null): Result {
  if (!api) return NONE;
  if (api.state === 'checking') return WORKING;
  if (api.state === 'failed') {
    return {
      icon: CircleAlert,
      tone: 'text-warning-fg',
      text: `No result. ${errorMessage(api.error)}`,
    };
  }
  const { valid, checked, firstBrokenSeq } = api.result;
  if (!valid) return broken(firstBrokenSeq);
  return {
    icon: CircleCheck,
    tone: 'text-success-fg',
    text: `All ${formatNumber(checked)} entries match`,
  };
}

export interface TwoChecksProps {
  /** Number of the first loaded entry. */
  first: number;
  check: ChainCheck | null;
  api: ApiCheck | null;
  isWorking: boolean;
}

/** Live only: the same calculation by two programs, and what each of them can and cannot show. */
export function TwoChecks({ first, check, api, isWorking }: TwoChecksProps) {
  return (
    <dl className="mt-6 grid gap-x-10 gap-y-5 border-t border-line pt-5 text-sm md:grid-cols-2">
      <Check name="Checked in this browser" result={ofBrowser(check, isWorking)}>
        Your browser hashes the entries that this page has received, from entry{' '}
        {formatNumber(first)} on. It proves that the text you read here is the text the hashes were
        made from.
      </Check>
      <Check name="Checked by the API" result={ofApi(api)}>
        The API hashes every entry in the database, including those that this page has not loaded.
        It checks its own records, so you have to trust the answer.
      </Check>
    </dl>
  );
}

function Check({ name, result, children }: { name: string; result: Result; children: ReactNode }) {
  const { icon: Icon, tone, text } = result;
  return (
    <div className="min-w-0">
      <dt className="font-semibold text-ink">{name}</dt>
      <dd className={cn('mt-1 flex gap-2 font-medium', tone)}>
        {Icon ? (
          <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
        ) : (
          <Spinner className="mt-0.5 size-4 shrink-0" />
        )}
        <span className="nums min-w-0 [overflow-wrap:anywhere]">{text}</span>
      </dd>
      <dd className="mt-1 max-w-[62ch] text-ink-muted">{children}</dd>
    </div>
  );
}
