import { errorMessage, fieldErrorsOf, isApiError } from '@/lib/api';

export interface ServerErrors {
  fields: Record<string, string>;
  form: string | null;
}

const sentence = (text: string) => {
  const capital = text.charAt(0).toUpperCase() + text.slice(1);
  return /[.!?]$/.test(capital) ? capital : `${capital}.`;
};

const fieldsOf = (error: unknown): Record<string, string> =>
  Object.fromEntries(
    Object.entries(fieldErrorsOf(error)).map(([key, text]) => [key, sentence(text)]),
  );

/** Turn a failed sign-in or registration into text next to a field, or above the form. */
export function readServerErrors(error: unknown): ServerErrors {
  if (isApiError(error)) {
    if (error.status === 0 || error.status >= 500) {
      return {
        fields: {},
        form: 'The API did not answer. Check that it is running, then try again.',
      };
    }
    if (error.status === 401) {
      return { fields: {}, form: 'No account matches that email and password.' };
    }
    // The only conflict either endpoint reports is an address that is already registered.
    if (error.status === 409) return { fields: { email: error.message }, form: null };
    const fields = fieldsOf(error);
    if (Object.keys(fields).length) return { fields, form: null };
  }
  return { fields: {}, form: sentence(errorMessage(error)) };
}
