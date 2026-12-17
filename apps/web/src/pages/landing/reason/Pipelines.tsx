import { MarkIcon } from '../icons';
import { PLAIN_CHECKS } from '../plain';
import { RESULTS } from '../recorded';
import type { Commit } from './code';

const NOTE: Record<Commit, string> = {
  main: 'Nothing has changed, so no test runs.',
  renamed: 'The tests were changed together with the program, so they see nothing wrong.',
  both: 'One more test makes sure that both labels hold the same name.',
};

/** What the automatic tests of each program get to see. The checks are the recorded ones. */
export function Pipelines({ commit }: { commit: Commit }) {
  return (
    <div className="space-y-5 text-sm">
      <div className="border-t border-line pt-3">
        <p className="font-medium text-ink">Records system</p>
        {commit !== 'main' && (
          <ul className="mt-2 space-y-1.5">
            {RESULTS.filter((r) => r.command).map((r) => (
              <li key={r.id} className="flex gap-2 leading-5 text-ink-2">
                <MarkIcon mark="passed" className="mt-[3px]" />
                {PLAIN_CHECKS[r.id]!.name}: passed
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-[0.8125rem] leading-5 text-ink-muted">{NOTE[commit]}</p>
      </div>
      <div className="border-t border-line pt-3">
        <p className="font-medium text-ink">Website</p>
        <p className="mt-2 text-[0.8125rem] leading-5 text-ink-muted">
          Nobody changed the website, so nobody tests it again. Its own tests would pass anyway,
          because they use made-up customers with the old label.
        </p>
      </div>
    </div>
  );
}
