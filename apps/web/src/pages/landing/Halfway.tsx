import { WorkspaceLink } from './WorkspaceLink';
import { useHasSession } from './session';

const WORDS: Array<[word: string, meaning: string]> = [
  ['Repository', 'The folder that holds all the files of one program.'],
  ['Pull request', 'A proposed change. It waits until somebody agrees to it.'],
  ['API', 'The way one program asks another one for information.'],
  ['Merge', 'To add a proposed change to the real program.'],
  ['Evidence', 'The result of a check. Every answer points to the results behind it.'],
];

/** Where the story ends and the technical half begins. Says so, and offers the way in. */
export function Halfway() {
  const signedIn = useHasSession();
  return (
    <section aria-labelledby="halfway-title" className="border-b border-line bg-accent-tint">
      <div className="mx-auto grid max-w-[78rem] gap-x-12 gap-y-10 px-4 py-16 sm:px-6 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:px-8 lg:py-20">
        <div>
          <h2
            id="halfway-title"
            className="display-title max-w-[32rem] text-[1.75rem] sm:text-[2.125rem]"
          >
            That is the whole idea. Now click through it yourself
          </h2>
          <p className="mt-4 max-w-[34rem] text-base leading-relaxed text-ink-3">
            The sample is a complete example company in your browser. You need no account, and you
            cannot break anything.
          </p>
          <div className="mt-6">
            <WorkspaceLink own={signedIn} />
          </div>
          <p className="mt-8 max-w-[34rem] text-sm leading-6 text-ink-3">
            The rest of this page is for technical readers: what is finished, how to run it, and why
            it was built this way.
          </p>
        </div>
        <div>
          <h3 className="text-base font-semibold text-ink">Five words you will meet there</h3>
          <dl className="mt-3 border-t border-line-strong">
            {WORDS.map(([word, meaning]) => (
              <div
                key={word}
                className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-4 border-b border-line py-2.5 text-sm leading-5"
              >
                <dt className="font-medium text-ink">{word}</dt>
                <dd className="text-ink-3">{meaning}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </section>
  );
}
