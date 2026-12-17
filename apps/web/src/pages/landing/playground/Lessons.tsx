import { Glyph } from '@/components/ui/Glyph';
import { LESSONS, type Lesson } from './model';

/** Three things to find. They tick themselves off, however the visitor gets there. */
export function Lessons({
  found,
  onShow,
}: {
  found: ReadonlySet<string>;
  onShow: (lesson: Lesson) => void;
}) {
  return (
    <div>
      <p aria-live="polite" className="text-sm text-ink-3">
        Three things to find. <span className="nums">{found.size}</span> of {LESSONS.length} found.
      </p>
      <ul className="mt-3 grid gap-x-10 border-t border-line lg:grid-cols-3">
        {LESSONS.map((lesson) => {
          const done = found.has(lesson.id);
          return (
            <li key={lesson.id} className="border-b border-line py-4 text-sm lg:border-b-0">
              <h3 className="flex items-center gap-1.5 font-semibold text-ink">
                {lesson.find}
                {done && (
                  <span className="text-success-fg">
                    <Glyph name="check" className="size-4" weight={2.5} />
                    <span className="sr-only">found</span>
                  </span>
                )}
              </h3>
              <p className="mt-1 leading-5 text-ink-3 lg:min-h-[3.75rem]">
                {done ? lesson.learned : lesson.hint}
              </p>
              <button
                type="button"
                onClick={() => onShow(lesson)}
                aria-label={`${done ? 'Set this up again' : 'Set it up for me'}: ${lesson.find}`}
                className="mt-1 py-1 font-medium text-accent-fg underline-offset-4 hover:underline"
              >
                {done ? 'Set this up again' : 'Set it up for me'}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
