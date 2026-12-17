import { useId, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useFieldControl } from './Field';

/** Checkbox, Switch and Slider: native inputs underneath, so forms and keyboards just work. */

export interface CheckboxProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  /** Keep the label for screen readers only (for example inside a table row). */
  hideLabel?: boolean;
  name?: string;
  className?: string;
}

type TextProps = { id: string } & Pick<CheckboxProps, 'label' | 'description' | 'hideLabel'>;

function ToggleText({ id, label, description, hideLabel }: TextProps) {
  return (
    <span className={cn('min-w-0 text-sm leading-5', hideLabel && 'sr-only')}>
      <span className="font-medium text-ink-2">{label}</span>
      {description && (
        <span id={`${id}-description`} className="mt-0.5 block text-[0.8125rem] text-ink-muted">
          {description}
        </span>
      )}
    </span>
  );
}

const ROW_CLASS =
  'flex cursor-pointer items-start gap-3 has-disabled:cursor-not-allowed has-disabled:opacity-55';

export function Checkbox({
  checked,
  onCheckedChange,
  label,
  description,
  disabled,
  hideLabel,
  name,
  className,
}: CheckboxProps) {
  const id = useId();
  return (
    <label className={cn(ROW_CLASS, className)}>
      <span className="relative mt-px grid size-[1.125rem] shrink-0 place-items-center">
        <input
          type="checkbox"
          name={name}
          checked={checked}
          disabled={disabled}
          onChange={(e) => onCheckedChange(e.target.checked)}
          aria-describedby={description ? `${id}-description` : undefined}
          className="peer absolute inset-0 cursor-[inherit] appearance-none rounded border border-(--ui-control-line-hover) bg-surface transition-colors duration-150 checked:border-accent checked:bg-accent"
        />
        <Check
          aria-hidden
          strokeWidth={3}
          className="pointer-events-none relative size-3 text-on-accent opacity-0 peer-checked:opacity-100"
        />
      </span>
      <ToggleText id={id} label={label} description={description} hideLabel={hideLabel} />
    </label>
  );
}

export interface SwitchProps extends CheckboxProps {
  /** Put the switch after its text, as settings rows do. */
  trailing?: boolean;
}

export function Switch({
  checked,
  onCheckedChange,
  label,
  description,
  disabled,
  hideLabel,
  name,
  className,
  trailing,
}: SwitchProps) {
  const id = useId();
  return (
    <label className={cn(ROW_CLASS, trailing && 'flex-row-reverse justify-between', className)}>
      <span className="relative mt-px inline-flex h-5 w-9 shrink-0">
        <input
          type="checkbox"
          role="switch"
          name={name}
          checked={checked}
          disabled={disabled}
          onChange={(e) => onCheckedChange(e.target.checked)}
          aria-describedby={description ? `${id}-description` : undefined}
          className="peer absolute inset-0 cursor-[inherit] appearance-none rounded-full bg-(--ui-control-line-hover) transition-colors duration-150 checked:bg-accent"
        />
        <span
          aria-hidden
          className="pointer-events-none absolute top-0.5 left-0.5 size-4 rounded-full bg-white shadow-[0_1px_2px_#0000004d] transition-transform duration-150 ease-out-soft peer-checked:translate-x-4"
        />
      </span>
      <ToggleText id={id} label={label} description={description} hideLabel={hideLabel} />
    </label>
  );
}

export interface SliderProps {
  value: number;
  onValueChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  /** What screen readers announce instead of the bare number. */
  formatValue?: (value: number) => string;
  /** Required when the slider is not inside a Field. */
  'aria-label'?: string;
  className?: string;
}

export function Slider({
  value,
  onValueChange,
  min = 0,
  max = 100,
  step = 1,
  disabled,
  formatValue,
  className,
  'aria-label': ariaLabel,
}: SliderProps) {
  const { id, 'aria-describedby': describedBy } = useFieldControl({});
  const fill = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <input
      type="range"
      id={id}
      aria-label={ariaLabel}
      aria-describedby={describedBy}
      min={min}
      max={max}
      step={step}
      value={value}
      disabled={disabled}
      aria-valuetext={formatValue?.(value)}
      onChange={(e) => onValueChange(Number(e.target.value))}
      className={cn('ui-range', className)}
      style={{ '--fill': `${fill}%` } as React.CSSProperties}
    />
  );
}
