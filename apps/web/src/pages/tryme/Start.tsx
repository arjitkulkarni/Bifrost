import { Play } from 'lucide-react';
import { Link } from 'react-router';
import { preloadPage } from '@/app/pages';
import { Glyph } from '@/components/ui/Glyph';
import { buttonClass } from '@/components/ui/buttonClass';
import { chaptersOf, minutesOf, TOURS } from '@/tour/steps';
import { HOW, ROLES } from './content';

/** The first page of a tour should be there when the button is pressed. */
const preload = () => {
  preloadPage('overview');
  preloadPage('pullRequest');
};
const about = (minutes: number) => `about ${minutes} minutes`;

/** The three ways to see the app at work, and what to expect from them. */
export function Start() {
  const { autopilot } = TOURS;
  const minutes = minutesOf(autopilot);
  return (
    <>
      <section aria-labelledby="tryme-title" className="border-b border-line">
        <div className="mx-auto max-w-[78rem] px-4 pt-12 pb-14 sm:px-6 lg:px-8 lg:pt-16 lg:pb-20">
          <div className="grid gap-x-14 gap-y-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:items-center">
            <div>
              <h1
                id="tryme-title"
                className="display-title text-[2.375rem] sm:text-5xl lg:text-[3.25rem] lg:leading-[1.08]"
              >
                Press play and watch it stop a bad release
              </h1>
              <p className="mt-5 max-w-[32rem] text-base leading-relaxed text-ink-3 lg:text-[1.0625rem]">
                The autopilot opens the real app and finds a change that would break another
                team&rsquo;s page. It has the change repaired, approved and written into a log that
                cannot be forged unnoticed. You only have to watch.
              </p>
              <div className="mt-7 flex flex-wrap items-center gap-3">
                <Link
                  to="/tryme/autopilot"
                  onPointerEnter={preload}
                  onFocus={preload}
                  className={buttonClass('primary')}
                >
                  <Play aria-hidden />
                  Start the autopilot
                </Link>
                <Link to="#roles" className={buttonClass('secondary')}>
                  Try it yourself
                </Link>
              </div>
              <p className="mt-4 text-[0.8125rem] leading-5 text-ink-muted">
                It takes {about(minutes)}. No account, and nothing leaves your browser.
              </p>
            </div>
            <Plan />
          </div>
        </div>
      </section>

      <section
        id="roles"
        aria-labelledby="roles-title"
        className="scroll-mt-14 border-b border-line bg-surface"
      >
        <div className="mx-auto max-w-[78rem] px-4 py-16 sm:px-6 lg:px-8 lg:py-24">
          <h2 id="roles-title" className="display-title text-[2rem] sm:text-[2.5rem]">
            Or take a seat and do it yourself
          </h2>
          <p className="mt-4 max-w-[38rem] text-base leading-relaxed text-ink-3">
            Two people meet over every change. Pick one of them. The tour shows you the way, and you
            press the buttons.
          </p>
          <div className="mt-10 grid gap-5 md:grid-cols-2">
            {ROLES.map(({ tour, title, text, points, action }) => (
              <article
                key={tour}
                className="flex flex-col rounded-xl border border-line bg-canvas p-5 sm:p-7"
              >
                <h3 className="text-xl leading-7 font-semibold tracking-[-0.015em]">{title}</h3>
                <p className="mt-2 text-[0.9375rem] leading-relaxed text-ink-3">{text}</p>
                <ul className="mt-5 mb-7 space-y-2.5 text-[0.9375rem] leading-6 text-ink-2">
                  {points.map((point) => (
                    <li key={point} className="flex gap-2.5">
                      <Glyph name="check" className="mt-1 size-4 shrink-0 text-accent-fg" />
                      {point}
                    </li>
                  ))}
                </ul>
                <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-2">
                  <Link
                    to={`/tryme/${tour}`}
                    onPointerEnter={preload}
                    onFocus={preload}
                    className={buttonClass('primary')}
                  >
                    {action}
                    <Glyph name="arrow" />
                  </Link>
                  <span className="nums text-[0.8125rem] text-ink-muted">
                    {TOURS[tour].steps.length} steps, {about(minutesOf(TOURS[tour]))}
                  </span>
                </div>
              </article>
            ))}
          </div>

          <dl className="mt-14 grid gap-x-10 gap-y-8 md:grid-cols-3">
            {HOW.map(({ title, text }) => (
              <div key={title} className="border-t border-line-strong pt-4">
                <dt className="font-semibold text-ink">{title}</dt>
                <dd className="mt-1.5 text-[0.9375rem] leading-relaxed text-ink-3">{text}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>
    </>
  );
}

/** What the autopilot is going to do. It reads the same steps as the player, so it cannot differ. */
function Plan() {
  const { autopilot } = TOURS;
  return (
    <figure className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
      <figcaption className="flex items-baseline justify-between gap-4 border-b border-line px-5 py-3.5">
        <span className="font-semibold text-ink">What it will do</span>
        <span className="nums text-[0.8125rem] text-ink-muted">{autopilot.steps.length} steps</span>
      </figcaption>
      <ol className="divide-y divide-line">
        {chaptersOf(autopilot).map(({ name, steps }) => (
          <li key={name} className="grid gap-x-6 gap-y-1 px-5 py-3 sm:grid-cols-[6.5rem_1fr]">
            <h3 className="text-[0.9375rem] leading-6 font-semibold">{name}</h3>
            <ul className="text-[0.9375rem] leading-6 text-ink-3">
              {steps.map((step) => (
                <li key={step.id}>
                  {step.title}
                  {step.act && (
                    <span className="ml-2 text-[0.8125rem] whitespace-nowrap text-accent-fg">
                      presses “{step.act.label}”
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
    </figure>
  );
}
