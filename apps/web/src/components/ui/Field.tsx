import { createContext, useContext, useId, useMemo, type ReactNode } from 'react';
import { CircleAlert } from 'lucide-react';
import { cn } from '@/lib/cn';

/**
 * Field connects a label, hint and error to the control inside it through context, so pages write
 * `<Field label="Name" error={errors.name}><Input /></Field>` and the ids and aria attributes
 * follow. Input, Textarea, Select and Slider all read it.
 */

interface FieldContextValue {
  id: string;
  describedBy: string | undefined;
  invalid: boolean;
  required: boolean;
}

const FieldContext = createContext<FieldContextValue | null>(null);

export interface FieldProps {
  label: ReactNode;
  /** Permanent help text. Stays visible next to an error. */
  hint?: ReactNode;
  /** What is wrong and how to fix it. */
  error?: ReactNode;
  required?: boolean;
  /** Adds "(optional)" after the label. */
  optional?: boolean;
  /** Content on the right of the label, such as a value or a link. */
  aside?: ReactNode;
  /** Keep the label for screen readers only. */
  hideLabel?: boolean;
  className?: string;
  children: ReactNode;
}

export function Field({
  label,
  hint,
  error,
  required = false,
  optional,
  aside,
  hideLabel,
  className,
  children,
}: FieldProps) {
  const id = useId();
  const describedBy =
    [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined;
  const invalid = Boolean(error);
  const context = useMemo(
    () => ({ id, describedBy, invalid, required }),
    [id, describedBy, invalid, required],
  );
  return (
    <div className={cn('min-w-0', className)}>
      <div
        className={cn('mb-1.5 flex items-baseline justify-between gap-3', hideLabel && 'sr-only')}
      >
        <label htmlFor={id} className="text-sm font-medium text-ink-2">
          {label}
          {optional && <span className="font-normal text-ink-muted"> (optional)</span>}
        </label>
        {aside && <span className="text-sm">{aside}</span>}
      </div>
      <FieldContext value={context}>{children}</FieldContext>
      {hint && (
        <div id={`${id}-hint`} className="mt-1.5 text-[0.8125rem] leading-5 text-ink-muted">
          {hint}
        </div>
      )}
      {error && (
        <p
          id={`${id}-error`}
          className="mt-1.5 flex gap-1.5 text-[0.8125rem] leading-5 text-danger-fg"
        >
          <CircleAlert aria-hidden className="mt-[3px] size-3.5 shrink-0" />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
}

interface ControlProps {
  id?: string;
  required?: boolean;
  'aria-describedby'?: string;
  'aria-invalid'?: React.AriaAttributes['aria-invalid'];
}

/** Attributes for a control inside a Field. Explicit props on the control win. */
export function useFieldControl(props: ControlProps): ControlProps {
  const field = useContext(FieldContext);
  if (!field) return {};
  return {
    id: props.id ?? field.id,
    required: props.required ?? (field.required || undefined),
    'aria-describedby':
      [props['aria-describedby'], field.describedBy].filter(Boolean).join(' ') || undefined,
    'aria-invalid': props['aria-invalid'] ?? (field.invalid || undefined),
  };
}
