import { DecisionMark, MarkIcon } from '../icons';
import { SectionLink } from '../SectionLink';
import { MEANING, PLAIN_CHECKS } from '../plain';
import { DECISIONS, RESULTS, type Version } from '../recorded';
import { BUILT, READS, spotId, type Commit, type Spot } from './code';

const short = ({ file, line }: Spot) => `${file.split('/').pop()}:${line}`;

/** What Bifröst found for the chosen commit. Every place it names can be looked up in the code. */
export function Findings({ commit, onShow }: { commit: Commit; onShow: (spot: Spot) => void }) {
  if (commit === 'main') {
    return (
      <p className="border-t border-line pt-3 text-sm leading-6 text-ink-3">
        Nobody has proposed a change yet, so there is nothing to decide.
      </p>
    );
  }
  const version: Version = commit;
  const { decision, score } = DECISIONS[version];
  const shown = RESULTS.filter(
    ({ id }) => id === 'E-001' || id === 'E-002' || (version === 'both' && id === 'E-004'),
  );

  return (
    <div className="border-t border-line text-sm">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line py-3">
        <DecisionMark decision={decision} />
        <span className="nums text-ink-3">Risk {score} of 100</span>
        <span className="w-full text-ink-3">{MEANING[decision]}</span>
      </p>
      <ul>
        {shown.map((r) => {
          const [status] = r[version];
          return (
            <li key={r.id} className="flex gap-2 border-b border-line py-2.5 leading-5">
              <MarkIcon mark={status} className="mt-[3px]" />
              <span className="min-w-0 [overflow-wrap:anywhere] text-ink-2">
                {PLAIN_CHECKS[r.id]!.says[status]}
              </span>
            </li>
          );
        })}
      </ul>
      {version === 'renamed' ? (
        <>
          <p className="mt-3 leading-6 text-ink-3">
            It also noticed that “Name” was probably renamed to “Full name”, and it shows the team
            the exact lines of code:
          </p>
          <dl className="mt-2 space-y-1.5">
            <Places term="Website" spots={READS} onShow={onShow} />
            <Places term="Records" spots={[BUILT]} onShow={onShow} />
          </dl>
        </>
      ) : (
        <p className="mt-3 leading-6 text-ink-3">
          The warning asks a person to take a look: while the stored data is being rewritten, an old
          copy of the program would still look for the old label.
        </p>
      )}
      <SectionLink
        to="decides"
        className="mt-3 inline-block font-medium text-accent-fg underline-offset-4 hover:underline"
      >
        See how it got there
      </SectionLink>
    </div>
  );
}

function Places({
  term,
  spots,
  onShow,
}: {
  term: string;
  spots: Spot[];
  onShow: (spot: Spot) => void;
}) {
  return (
    <div className="flex gap-3">
      <dt className="w-16 shrink-0 text-ink-muted">{term}</dt>
      <dd className="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
        {spots.map((spot) => (
          <button
            key={spotId(spot)}
            type="button"
            aria-label={`Show ${short(spot)} in the code`}
            onClick={() => onShow(spot)}
            className="font-mono text-xs leading-5 text-accent-fg underline decoration-dotted underline-offset-4 hover:decoration-solid"
          >
            {short(spot)}
          </button>
        ))}
      </dd>
    </div>
  );
}
