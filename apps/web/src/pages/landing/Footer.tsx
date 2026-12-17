import { Link } from 'react-router';
import { Logo } from '@/app/Logo';
import { sampleHref } from '@/app/workspaceChoice';
import { SectionLink } from './SectionLink';

export default function Footer() {
  return (
    <footer className="border-t border-line bg-surface">
      <div className="mx-auto grid max-w-[78rem] gap-x-12 gap-y-6 px-4 py-10 text-sm sm:px-6 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:px-8">
        <div className="max-w-[36rem]">
          <Logo />
          <p className="mt-3 leading-6 text-ink-3">
            An independent project built for a Frigga Cloud Labs assessment and styled with Frigga's
            palette. It is not an official Frigga product.
          </p>
          <p className="mt-1 leading-6 text-ink-muted">
            Bifröst is the bridge in Norse myth. Here it is the crossing between a change and the
            people who will use it.
          </p>
        </div>
        <nav
          aria-label="Footer"
          className="grid grid-cols-2 content-start gap-x-6 gap-y-1 sm:grid-cols-3 lg:pt-1"
        >
          <SectionLink to="reason" className={FOOTER_LINK}>
            The problem
          </SectionLink>
          <SectionLink to="built" className={FOOTER_LINK}>
            What is built
          </SectionLink>
          <SectionLink to="why" className={FOOTER_LINK}>
            Design decisions
          </SectionLink>
          <Link to="/tryme" className={FOOTER_LINK}>
            Guided tour
          </Link>
          <Link to={sampleHref()} className={FOOTER_LINK}>
            Sample workspace
          </Link>
          <Link to="/login" className={FOOTER_LINK}>
            Sign in
          </Link>
        </nav>
      </div>
    </footer>
  );
}

const FOOTER_LINK = 'py-1 text-ink-3 underline-offset-4 hover:text-ink hover:underline';
