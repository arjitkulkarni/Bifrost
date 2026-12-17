import { useState } from 'react';
import { Check } from 'lucide-react';
import type { Role } from '@bifrost/shared';
import { Panel, Select, Table, TBody, TD, TH, THead, TR } from '@/components/ui';
import { useIsLive } from '@/data/hooks';
import { cn } from '@/lib/cn';
import {
  LIVE_CAPABILITIES,
  ROLE_LABEL,
  ROLE_ORDER,
  ROLE_SUMMARY,
  roleAllows,
  SAMPLE_CAPABILITIES,
} from '../roles';

const ROLE_OPTIONS = ROLE_ORDER.map((role) => ({ value: role, label: ROLE_LABEL[role] }));

/**
 * What each role may do. Choosing a role spells it out in words. Five columns do not fit a phone,
 * so narrow screens show the chosen role alone and pick it from a list.
 */
export function RoleMatrix({ own }: { own: Role }) {
  const capabilities = useIsLive() ? LIVE_CAPABILITIES : SAMPLE_CAPABILITIES;
  const [chosen, setChosen] = useState<Role>(own);
  const column = (role: Role) =>
    cn('transition-colors duration-150', role === chosen ? 'md:bg-accent-dim' : 'max-md:hidden');

  return (
    <Panel
      id="role-matrix"
      title="What each role may do"
      description={
        <span aria-live="polite">
          <strong className="font-semibold text-ink-2">{ROLE_LABEL[chosen]}</strong>
          {chosen === own && ' (you)'}: {ROLE_SUMMARY[chosen]}
        </span>
      }
      actions={
        <Select
          aria-label="Role to show"
          size="sm"
          options={ROLE_OPTIONS}
          value={chosen}
          onValueChange={setChosen}
          className="w-40 md:hidden"
        />
      }
      padded={false}
    >
      <Table label="Permissions by role">
        <THead>
          <TR>
            <TH>
              <span className="sr-only">Permission</span>
            </TH>
            {ROLE_ORDER.map((role) => (
              <TH key={role} className={cn('w-24 px-1 text-center', column(role))}>
                <button
                  type="button"
                  aria-pressed={role === chosen}
                  onClick={() => setChosen(role)}
                  className={cn(
                    'rounded px-2 py-1 transition-colors duration-150 hover:text-ink',
                    role === chosen && 'text-accent-fg',
                  )}
                >
                  {ROLE_LABEL[role]}
                </button>
              </TH>
            ))}
          </TR>
        </THead>
        <TBody>
          {capabilities.map(({ label, from }) => (
            <TR key={label}>
              <th scope="row" className="min-w-52 px-4 py-2.5 text-left font-normal text-ink-2">
                {label}
              </th>
              {ROLE_ORDER.map((role) => (
                <TD key={role} align="center" className={cn('px-1 py-2.5', column(role))}>
                  {roleAllows(role, from) ? (
                    <>
                      <Check
                        aria-hidden
                        className={cn(
                          'mx-auto size-4',
                          role === chosen ? 'text-accent-fg' : 'text-ink-3',
                        )}
                      />
                      <span className="sr-only">Yes</span>
                    </>
                  ) : (
                    <span className="sr-only">No</span>
                  )}
                </TD>
              ))}
            </TR>
          ))}
        </TBody>
      </Table>
    </Panel>
  );
}
