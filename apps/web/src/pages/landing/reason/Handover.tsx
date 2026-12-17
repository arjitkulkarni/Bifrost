import type { ReactNode } from 'react';
import { Glyph } from '@/components/ui/Glyph';
import { MarkIcon } from '../icons';
import type { Commit } from './code';
import { respond } from './people';

type Detail = [label: string, value: string];

/** The details of the first customer, under the labels that the records system uses. */
function details(commit: Commit): Detail[] {
  const { fullName, name, email, plan } = respond(commit)[0]!;
  const found: Array<[label: string, value: string | undefined]> = [
    ['Full name', fullName],
    ['Name', name],
    ['Email', email],
    ['Plan', plan === 'pro' ? 'Pro' : 'Free'],
  ];
  return found.filter((d): d is Detail => d[1] !== undefined);
}

/** What the website asks for. Nobody changed it, so this list is always the same. */
const WANTED = ['Name', 'Email', 'Plan'];

function remark(commit: Commit, label: string) {
  if (commit === 'renamed' && label === 'Full name') return 'was “Name” before';
  if (commit === 'both' && label === 'Full name') return 'new label';
  if (commit === 'both' && label === 'Name') return 'old label, kept';
  return null;
}

/** The whole bug without code: one side sends labels, and the other side looks for labels. */
export function Handover({ commit }: { commit: Commit }) {
  const sent = details(commit);
  const broken = commit === 'renamed';

  return (
    <div className="rs-banks">
      <div className="rs-bank rs-bank-left">
        <Side name="Records system" role="Keeps the customer details">
          {sent.map(([label]) => {
            const note = remark(commit, label);
            return (
              <Field key={label} tone={note ? 'changed' : undefined}>
                <span className={note ? 'font-medium text-ink' : undefined}>{label}</span>
                {note && <span className="text-[0.8125rem] text-accent-fg">{note}</span>}
              </Field>
            );
          })}
        </Side>
      </div>

      <div className="rs-gap" data-state={commit}>
        <span aria-hidden className="rs-line" />
        {/* The key restarts the crossing each time something different is sent. */}
        <div key={commit} className="rs-response">
          <p className="mb-1.5 text-xs text-ink-muted">What the website is sent</p>
          <dl className="text-[0.8125rem] leading-6">
            {sent.map(([label, value]) => (
              <div key={label} className="flex gap-2">
                <dt className="w-16 shrink-0 text-ink-muted">{label}</dt>
                <dd className="font-medium text-ink">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
        <span aria-hidden className="rs-line rs-line-out">
          <span className="rs-joint">
            <Glyph name={broken ? 'close' : 'check'} className="size-3.5" weight={2.5} />
          </span>
        </span>
      </div>

      <div className="rs-bank rs-bank-right">
        <Side name="Website" role="Looks for these labels">
          {WANTED.map((label) => {
            const found = sent.some(([l]) => l === label);
            return (
              <Field key={label} tone={found ? undefined : 'lost'}>
                <span className="flex items-center gap-2">
                  <MarkIcon
                    mark={found ? 'passed' : 'failed'}
                    word={found ? 'Found' : 'Not found'}
                  />
                  {label}
                </span>
                {!found && <span className="rs-flag text-[0.8125rem]">nothing there</span>}
              </Field>
            );
          })}
        </Side>
      </div>
    </div>
  );
}

function Side({ name, role, children }: { name: string; role: string; children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-canvas shadow-card">
      <div className="border-b border-line bg-surface px-5 py-3">
        <p className="text-base font-semibold text-ink">{name}</p>
        <p className="text-[0.8125rem] text-ink-muted">{role}</p>
      </div>
      <ul className="py-1.5">{children}</ul>
    </div>
  );
}

const TONE = { changed: 'rs-added', lost: 'bg-danger-tint' };

function Field({ tone, children }: { tone?: keyof typeof TONE; children: ReactNode }) {
  return (
    <li
      className={`flex min-h-10 items-center justify-between gap-4 px-5 text-[0.9375rem] text-ink-2 ${tone ? TONE[tone] : ''}`}
    >
      {children}
    </li>
  );
}
