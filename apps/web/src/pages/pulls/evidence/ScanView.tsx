import type { ScanReading } from '@/components/domain/evidence/readings';
import { pluralize } from '@/lib/format';
import { CodePlace } from './CodePlace';
import { Note, Rows, Section } from './parts';

/** Credentials in changed files, or changes to bifrost.config.json that let more through. */
export function ScanView({ reading }: { reading: ScanReading }) {
  const { about, scannedFiles, findings } = reading;
  const searched =
    about === 'files' && scannedFiles !== null
      ? `${pluralize(scannedFiles, 'changed file')} searched`
      : null;
  if (findings.length === 0) return searched && <Note>{searched}, nothing found.</Note>;
  return (
    <Section title={about === 'rules' ? 'What became weaker' : 'What was found'} aside={searched}>
      <Rows items={findings} noun="findings" keyOf={(f, i) => `${f.place?.file}${f.rule}${i}`}>
        {({ place, rule, message }) => (
          <>
            <p className="text-ink [overflow-wrap:anywhere]">{message}</p>
            {place && (
              <p className="mt-0.5 flex flex-wrap items-baseline gap-x-3">
                <CodePlace place={place} />
                {rule && <span className="text-xs text-ink-muted">rule {rule}</span>}
              </p>
            )}
          </>
        )}
      </Rows>
    </Section>
  );
}
