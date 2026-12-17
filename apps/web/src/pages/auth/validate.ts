/**
 * Client-side checks for the two auth forms.
 *
 * They repeat the rules of registerSchema and loginSchema in @bifrost/shared instead of importing
 * them, because that import brings all of zod along. validate.test.ts runs both side by side so
 * they cannot drift apart. The API remains the authority.
 */

export type Errors<V> = Partial<Record<keyof V, string>>;

export interface LoginValues {
  email: string;
  password: string;
}

export interface RegisterValues extends LoginValues {
  name: string;
  organizationName: string;
}

// Catches typing mistakes only. Whether an address exists is not knowable here.
const EMAIL = /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/;

const emailError = (email: string) => {
  if (!email.trim()) return 'Enter your email address.';
  if (!EMAIL.test(email.trim())) return 'Enter a full email address, like name@example.com.';
  return undefined;
};

export const PASSWORD_RULES = [
  { id: 'length', label: 'At least 10 characters', test: (p: string) => p.length >= 10 },
  { id: 'letter', label: 'A letter', test: (p: string) => /[a-z]/i.test(p) },
  { id: 'digit', label: 'A number', test: (p: string) => /\d/.test(p) },
] as const;

const compact = <V>(errors: Errors<V>): Errors<V> =>
  Object.fromEntries(Object.entries(errors).filter(([, message]) => message)) as Errors<V>;

export const validateLogin = (values: LoginValues): Errors<LoginValues> =>
  compact<LoginValues>({
    email: emailError(values.email),
    password: values.password ? undefined : 'Enter your password.',
  });

export function validateRegister(values: RegisterValues): Errors<RegisterValues> {
  const name = values.name.trim();
  const organization = values.organizationName.trim();
  return compact<RegisterValues>({
    name: !name
      ? 'Enter your name.'
      : name.length > 100
        ? 'Use 100 characters or fewer.'
        : undefined,
    email: emailError(values.email),
    password: !values.password
      ? 'Choose a password.'
      : values.password.length > 128
        ? 'Use 128 characters or fewer.'
        : PASSWORD_RULES.every((rule) => rule.test(values.password))
          ? undefined
          : 'This password does not meet every requirement yet.',
    organizationName:
      organization.length < 2
        ? 'Enter a name with at least 2 characters.'
        : organization.length > 100
          ? 'Use 100 characters or fewer.'
          : undefined,
  });
}
