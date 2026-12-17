import { useEffect, useRef, useState, type FormEvent } from 'react';
import { readServerErrors, type ServerErrors } from './serverErrors';
import type { Errors } from './validate';

const NO_ERRORS: ServerErrors = { fields: {}, form: null };

/**
 * State shared by the sign-in and registration forms. Nothing is marked wrong until the first
 * submit; after that each field re-checks as it is edited. A failed submit moves focus to the
 * first field that needs attention.
 */
export function useAuthForm<V extends { [K in keyof V]: string }>(options: {
  initial: V;
  validate: (values: V) => Errors<V>;
  submit: (values: V) => Promise<unknown>;
}) {
  const { initial, validate, submit } = options;
  const [values, setValues] = useState(initial);
  const [attempts, setAttempts] = useState(0);
  const [server, setServer] = useState(NO_ERRORS);
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  const local = attempts > 0 ? validate(values) : {};
  const errors = { ...server.fields, ...local } as Errors<V>;

  useEffect(() => {
    if (attempts > 0) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [attempts]);

  const field = (name: keyof V & string) => ({
    name,
    value: values[name],
    onChange: (e: { target: { value: string } }) => {
      const { value } = e.target;
      setValues((current) => ({ ...current, [name]: value }));
      // The server judged the old value, so its message no longer applies.
      setServer((current) => {
        const { [name]: _stale, ...fields } = current.fields;
        return { ...current, fields };
      });
    },
  });

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setServer(NO_ERRORS);
    if (Object.keys(validate(values)).length > 0) {
      setAttempts((n) => n + 1);
      return;
    }
    setBusy(true);
    try {
      await submit(values);
    } catch (error) {
      setServer(readServerErrors(error));
      setAttempts((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };

  return {
    values,
    errors,
    formError: server.form,
    busy,
    field,
    formProps: { ref: formRef, onSubmit, noValidate: true },
  };
}
