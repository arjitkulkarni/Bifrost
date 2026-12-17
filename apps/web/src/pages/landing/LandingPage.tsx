import { useEffect, useRef } from 'react';
import { useNavigationType } from 'react-router';
import { Header } from './Header';
import { Halfway } from './Halfway';
import { Hero } from './hero/Hero';
import { Late, Section } from './Section';
import { SECTION_IDS, goToSection, loadWhenIdle, type SectionId } from './sections';

/** Whether the page was already shown since the document loaded. */
let shownBefore = false;

/**
 * The landing page. The first half tells the story without technical words: the problem, how an
 * answer comes about, and a model to play with. The second half is for technical readers. Only the first screen is in the initial download (see sections.ts).
 */
export default function LandingPage() {
  // Coming back with the browser's button, the router restores the old position. The hash in the
  // URL is older than that position, so it must not win.
  const returning = useRef(useNavigationType() === 'POP' && shownBefore);
  useEffect(() => {
    shownBefore = true;
    const hash = window.location.hash.slice(1);
    if (!returning.current && (SECTION_IDS as string[]).includes(hash))
      void goToSection(hash as SectionId);
    return loadWhenIdle();
  }, []);

  return (
    <>
      <a
        href="#main"
        className="fixed top-2 left-2 z-50 -translate-y-16 rounded-md bg-ink px-3 py-2 text-sm font-medium text-surface focus-visible:translate-y-0"
      >
        Skip to content
      </a>
      <Header />
      <main id="main" tabIndex={-1} className="scroll-mt-14 outline-none">
        <Hero />
        <Section
          id="reason"
          title="Every test passed. The page still broke"
          intro={
            <p>
              Think of a paper form. One office renames the box “Name” to “Full name”. The office
              that reads the forms keeps looking for “Name” and finds nothing. Software breaks in
              the same way, and nobody gets a warning.
            </p>
          }
          reserve="min-h-[70rem] lg:min-h-[44rem]"
          className="bg-surface"
        />
        <Section
          id="decides"
          title="How it gets to an answer, in eight steps"
          intro={
            <p>
              Follow that one change from the moment somebody proposes it until it is released.
              Every step leaves a note behind, so you can always see why the answer is what it is.
            </p>
          }
          reserve="min-h-[52rem] lg:min-h-[46rem]"
        />
        <Section
          id="playground"
          title="Your turn: what would you let through?"
          intro={
            <p>
              Change the result of any check and watch the gate open or close. The rules behind it
              are the real ones, and you cannot break anything.
            </p>
          }
          reserve="min-h-[80rem] lg:min-h-[52rem]"
          className="bg-surface"
        />
        <Halfway />
        <Section
          id="built"
          title="What is built, and what is not yet"
          intro={
            <p>
              Three states, no rounding up. What was only tried against a stand-in says so, and what
              does not exist is listed too.
            </p>
          }
          reserve="min-h-[120rem] lg:min-h-[80rem]"
        />
        <Section
          id="run"
          title="Run it on your own computer"
          intro={
            <p>
              Three commands. The examples are real git repositories, and their type checks, tests
              and migrations really run.
            </p>
          }
          reserve="min-h-[70rem] lg:min-h-[40rem]"
          className="bg-surface"
        />
        <Section
          id="why"
          title="The decisions behind it, and what each one costs"
          intro={
            <p>
              Each of these was a choice between two workable options. Open one to read the reason
              and the price.
            </p>
          }
          reserve="min-h-[90rem] lg:min-h-[70rem]"
        />
        <Late id="closing" reserve="min-h-[34rem] lg:min-h-[38rem]" />
      </main>
      <Late id="footer" reserve="min-h-[16rem]" />
    </>
  );
}
