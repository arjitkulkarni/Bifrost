import type { DecisionInputDTO, GateRule, RiskPolicy } from '@bifrost/shared';
import { Switch } from '@/components/ui';
import { cn } from '@/lib/cn';

interface GatesEditorProps {
  gates: RiskPolicy['gates'];
  hits: ReadonlyMap<string, readonly DecisionInputDTO[]>;
  disabled: boolean;
  onChange: (gates: RiskPolicy['gates']) => void;
}

const NAME: Partial<Record<GateRule['category'], string>> = {
  api_contract: 'API contract',
  tests: 'Required tests',
  typecheck: 'Type check',
  build: 'Build',
  database_migration: 'Migration run',
  security: 'Security check',
  environment: 'Environment',
  preview: 'Preview',
  integration: 'Integration tests',
};

/** Each gate with what it stops today, so switching one off is an informed choice. */
export function GatesEditor({ gates, hits, disabled, onChange }: GatesEditorProps) {
  return (
    <ul className="divide-y divide-line border-y border-line">
      {gates.map((gate) => {
        const stopped = hits.get(gate.id) ?? [];
        const numbers = stopped.map((p) => `#${p.number}`).join(', ');
        return (
          <li key={gate.id} className="py-3">
            <Switch
              trailing
              checked={gate.enabled}
              disabled={disabled}
              onCheckedChange={(enabled) =>
                onChange(gates.map((g) => (g.id === gate.id ? { ...g, enabled } : g)))
              }
              label={NAME[gate.category] ?? gate.id}
              description={
                <>
                  {gate.description}
                  {stopped.length > 0 && (
                    <span
                      className={cn(
                        'mt-1 block font-medium',
                        gate.enabled ? 'text-danger-fg' : 'text-warning-fg',
                      )}
                    >
                      {gate.enabled ? `Stops ${numbers}` : `Off, so it lets ${numbers} through`}
                    </span>
                  )}
                </>
              }
            />
          </li>
        );
      })}
    </ul>
  );
}
