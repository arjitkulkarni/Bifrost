import type { ReactNode } from 'react';
import { ArrowRight } from 'lucide-react';
import { Code } from '@/components/ui';
import type { ImpactReading } from '@/components/domain/evidence/readings';
import { formatNumber } from '@/lib/format';
import { JumpLink, toTab } from '../report/links';
import { CodePlace, Path } from './CodePlace';
import { Rows, Section } from './parts';

/** How far the change reaches, and where the map has holes. */
export function ImpactView({ reading }: { reading: ImpactReading }) {
  const { changed, affected, repositories, crossedThrough, unreadRepository } = reading;
  // What could not be read at all has no numbers, and "0 changed parts" would be one.
  if (unreadRepository) return null;
  return (
    <>
      <dl className="flex flex-wrap gap-x-10 gap-y-4 text-[0.8125rem]">
        <Figure label="Changed parts">{formatNumber(changed)}</Figure>
        <Figure label="Depend on them">{formatNumber(affected)}</Figure>
        {repositories.length > 0 && (
          <div className="min-w-0">
            <dt className="text-ink-muted">Repositories</dt>
            <dd className="mt-1 text-ink-2 [overflow-wrap:anywhere]">{repositories.join(', ')}</dd>
          </div>
        )}
      </dl>
      {crossedThrough.length > 0 && (
        <Section title="Where it crosses into another repository">
          <p className="flex flex-wrap gap-1.5">
            {crossedThrough.map((endpoint) => (
              <Code key={endpoint} wrap>
                {endpoint}
              </Code>
            ))}
          </p>
        </Section>
      )}
      <Gaps reading={reading} />
      <JumpLink
        to={toTab('impact')}
        jump="impact"
        className="inline-flex items-center gap-1.5 text-sm"
      >
        Open the impact map
        <ArrowRight aria-hidden />
      </JumpLink>
    </>
  );
}

const Figure = ({ label, children }: { label: string; children: ReactNode }) => (
  <div>
    <dt className="text-ink-muted">{label}</dt>
    <dd className="nums mt-0.5 text-xl leading-7 font-semibold text-ink">{children}</dd>
  </div>
);

function Gaps({ reading }: { reading: ImpactReading }) {
  const { gaps, gapsTotal, untracedFiles, untracedTotal, untracedRoutes, partlyLoaded } = reading;
  return (
    <>
      {gaps.length > 0 && (
        <Section title="Places that could not be read">
          <Rows
            items={gaps}
            total={gapsTotal}
            noun="places"
            keyOf={(g, i) => `${g.place.file}${g.place.line}${i}`}
          >
            {({ place, message }) => (
              <>
                <p className="text-ink-2 [overflow-wrap:anywhere]">{message}</p>
                <p className="mt-0.5">
                  <CodePlace place={place} />
                </p>
              </>
            )}
          </Rows>
        </Section>
      )}
      {untracedFiles.length > 0 && (
        <Names
          title="Changed files that are not on the map"
          names={untracedFiles}
          total={untracedTotal}
          noun="files"
        />
      )}
      {untracedRoutes.length > 0 && (
        <Names title="Route files that were not followed" names={untracedRoutes} noun="files" />
      )}
      {partlyLoaded.length > 0 && (
        <Names title="Only partly read" names={partlyLoaded} noun="repositories" />
      )}
    </>
  );
}

const Names = ({
  title,
  names,
  noun,
  total,
}: {
  title: string;
  names: readonly string[];
  noun: string;
  total?: number;
}) => (
  <Section title={title}>
    <Rows items={names} total={total} noun={noun} keyOf={(name) => name}>
      {(name) => (
        <code className="font-mono text-xs text-ink-2">
          <Path>{name}</Path>
        </code>
      )}
    </Rows>
  </Section>
);
