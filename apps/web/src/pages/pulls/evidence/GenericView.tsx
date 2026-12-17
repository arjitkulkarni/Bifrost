import type { ReactNode } from 'react';
import { formatDuration, formatNumber, humanize } from '@/lib/format';
import { CodePlace } from './CodePlace';
import { Path } from './CodePlace';

/**
 * Details of a check this version has no view for: every value with its name, two levels deep.
 * Whatever does not fit in here is in the raw data below it.
 */
export function GenericView({ details }: { details: unknown }) {
  const entries = entriesOf(details);
  if (entries.length === 0) return null;
  return (
    <dl className="divide-y divide-line rounded-md border border-line text-[0.8125rem] leading-5">
      {entries.map(([key, value]) => (
        <div
          key={key}
          className="grid gap-x-6 gap-y-1 px-3 py-2.5 sm:grid-cols-[10rem_minmax(0,1fr)]"
        >
          <dt className="text-ink-muted">{words(key)}</dt>
          <dd className="min-w-0 text-ink-2">
            <Value name={key} value={value} level={0} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

const MAX_ITEMS = 8;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isEmpty = (value: unknown) =>
  value === null ||
  value === undefined ||
  value === '' ||
  (Array.isArray(value) && value.length === 0) ||
  (isRecord(value) && Object.keys(value).length === 0);

const entriesOf = (value: unknown) =>
  isRecord(value) ? Object.entries(value).filter(([, inner]) => !isEmpty(inner)) : [];

/** "exitCode" becomes "Exit code". Names that are written in capitals stay as they are. */
const words = (key: string) =>
  /^[A-Z0-9_]+$/.test(key)
    ? key
    : humanize(
        key.replace(/([a-z0-9])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`),
      );

function Value({ name, value, level }: { name: string; value: unknown; level: number }): ReactNode {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number')
    return /Ms$/.test(name) ? formatDuration(value) : formatNumber(value);
  if (typeof value === 'string')
    return (
      <span className="whitespace-pre-wrap">
        <Path>{value}</Path>
      </span>
    );
  if (Array.isArray(value)) {
    if (level > 1) return `${formatNumber(value.length)} entries`;
    return (
      <ul className="space-y-1">
        {value.slice(0, MAX_ITEMS).map((item: unknown, i) => (
          <li key={i}>
            <Value name={name} value={item} level={level + 1} />
          </li>
        ))}
        {value.length > MAX_ITEMS && (
          <li className="text-ink-muted">and {formatNumber(value.length - MAX_ITEMS)} more</li>
        )}
      </ul>
    );
  }
  if (!isRecord(value)) return null;
  const { file, line, repoKey, column: _column, ...rest } = value;
  const others = entriesOf(typeof file === 'string' ? rest : value);
  return (
    <>
      {typeof file === 'string' && (
        <CodePlace
          className="mr-3"
          place={{
            file,
            line: typeof line === 'number' ? line : null,
            repoKey: typeof repoKey === 'string' ? repoKey : null,
          }}
        />
      )}
      {others.map(([key, inner], i) => (
        <span key={key}>
          {i > 0 && ', '}
          <span className="text-ink-muted">{words(key).toLowerCase()}</span>{' '}
          {typeof inner === 'object' ? (
            'see the raw data'
          ) : (
            <Value name={key} value={inner} level={2} />
          )}
        </span>
      ))}
    </>
  );
}
