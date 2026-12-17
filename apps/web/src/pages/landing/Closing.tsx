import { Link } from 'react-router';
import { preloadPage } from '@/app/pages';
import { sampleHref } from '@/app/workspaceChoice';
import { Glyph } from '@/components/ui/Glyph';
import { buttonClass } from '@/components/ui/buttonClass';
import './closing.css';

/** The logo's bridge at full width, drawn by scrolling towards it, with the way in under it. */
export default function Closing() {
  return (
    <section aria-labelledby="closing-title" className="cl-section overflow-x-clip">
      <div className="relative mx-auto max-w-[78rem] px-4 sm:px-6 lg:px-8">
        <svg aria-hidden viewBox="0 0 1200 300" fill="none" className="cl-arch">
          <path
            pathLength={1}
            d="M36 262C190 96 380 28 600 28s410 68 566 236"
            className="cl-span"
            vectorEffect="non-scaling-stroke"
          />
          <circle cx="26" cy="272" r="13" className="cl-near" vectorEffect="non-scaling-stroke" />
          <circle cx="1174" cy="272" r="17" className="cl-far" />
        </svg>
        <div className="cl-text mx-auto max-w-[40rem] text-center">
          <h2
            id="closing-title"
            className="display-title text-[2.125rem] sm:text-[2.75rem] lg:text-[3.25rem]"
          >
            See it for yourself
          </h2>
          <p className="mx-auto mt-4 max-w-[31rem] text-base leading-relaxed text-ink-3">
            Open the change that was stopped, apply the fix, watch the checks run again and approve
            it. It all happens in your browser, and you can start over at any time.
          </p>
          <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
            <Link
              to={sampleHref()}
              onPointerEnter={() => preloadPage('overview')}
              onFocus={() => preloadPage('overview')}
              className={buttonClass('primary')}
            >
              Open the sample workspace
              <Glyph name="arrow" />
            </Link>
            <Link to="/register" className={buttonClass('secondary')}>
              Create an account
            </Link>
          </div>
          <p className="mt-4 text-[0.8125rem] leading-5 text-ink-muted">
            New here?{' '}
            <Link
              to="/tryme"
              className="font-medium text-accent-fg underline-offset-4 hover:underline"
            >
              The guided tour
            </Link>{' '}
            shows you the way through the sample. With an account, you can connect your own
            programs.
          </p>
        </div>
      </div>
    </section>
  );
}
