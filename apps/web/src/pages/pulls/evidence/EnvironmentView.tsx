import { Check, X } from 'lucide-react';
import { Code, Table, TBody, TD, TH, THead, TR } from '@/components/ui';
import type { EnvironmentReading } from '@/components/domain/evidence/readings';
import { humanize, pluralize } from '@/lib/format';
import { Note, Places, Section } from './parts';

/** In which environments a variable has a value. Only names are ever compared. */
export function EnvironmentView({ reading }: { reading: EnvironmentReading }) {
  const { variables, environments, compared, declaration, references, referencesTotal } = reading;
  const [only] = variables;
  return (
    <>
      {!compared ? (
        <Section title={variables.length === 1 ? 'The variable' : 'The variables'}>
          <p className="flex flex-wrap gap-1.5">
            {variables.map(({ name }) => (
              <Code key={name} wrap>
                {name}
              </Code>
            ))}
          </p>
        </Section>
      ) : variables.length === 1 && only ? (
        <Section
          title={
            <>
              Where <code className="font-mono text-[0.95em] font-medium">{only.name}</code> is set
            </>
          }
          aside={declaration && DECLARATION[declaration]}
        >
          <ul className="divide-y divide-line rounded-md border border-line text-[0.8125rem]">
            {environments.map((name) => (
              <li key={name} className="flex items-center justify-between gap-4 px-3 py-2">
                <span className="min-w-0 text-ink [overflow-wrap:anywhere]">{humanize(name)}</span>
                <IsSet
                  isSet={only.definedIn.includes(name)}
                  isOptional={declaration === 'optional'}
                />
              </li>
            ))}
          </ul>
        </Section>
      ) : (
        <Matrix reading={reading} />
      )}
      {references.length > 0 && (
        <Section
          title="Where the code uses it"
          aside={
            referencesTotal > references.length &&
            `${references.length} of ${pluralize(referencesTotal, 'place')}`
          }
        >
          <Places places={references} />
        </Section>
      )}
      {reading.fromManifest.length > 0 && (
        <Note>
          What is set was taken from the lists in bifrost.config.json, so it is only as good as they
          are up to date.
        </Note>
      )}
    </>
  );
}

const DECLARATION = {
  required: 'declared as required',
  optional: 'declared as optional',
  none: 'not declared in bifrost.config.json',
} as const;

function IsSet({ isSet, isOptional = false }: { isSet: boolean; isOptional?: boolean }) {
  if (isSet)
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 text-ink-4">
        <Check aria-hidden className="size-4 text-success-fg" />
        Set
      </span>
    );
  // An optional variable may be absent, so that is a fact and not a problem.
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 ${isOptional ? 'text-ink-muted' : 'font-medium text-warning-fg'}`}
    >
      <X aria-hidden className="size-4" />
      Not set
    </span>
  );
}

function Matrix({ reading: { variables, environments } }: { reading: EnvironmentReading }) {
  return (
    <Section title="Variables by environment">
      <div className="overflow-hidden rounded-md border border-line">
        <Table label="Variables by environment">
          <THead>
            <tr>
              <TH>Variable</TH>
              {environments.map((name) => (
                <TH key={name}>{humanize(name)}</TH>
              ))}
            </tr>
          </THead>
          <TBody>
            {variables.map(({ name, definedIn }) => (
              <TR key={name}>
                <TD className="font-mono text-[0.8125rem]">{name}</TD>
                {environments.map((environment) => (
                  <TD key={environment}>
                    <IsSet isSet={definedIn.includes(environment)} />
                  </TD>
                ))}
              </TR>
            ))}
          </TBody>
        </Table>
      </div>
    </Section>
  );
}
