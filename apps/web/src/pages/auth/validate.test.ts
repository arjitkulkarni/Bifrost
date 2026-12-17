import { describe, expect, it } from 'vitest';
import { loginSchema, registerSchema } from '@bifrost/shared';
import { ApiError } from '@/lib/api';
import { readServerErrors } from './serverErrors';
import { validateLogin, validateRegister, type RegisterValues } from './validate';

const valid: RegisterValues = {
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  password: 'correct-horse-42',
  organizationName: 'Acme',
};

/** Field names the API's own schema would reject. */
const rejectedBySchema = (values: RegisterValues) => {
  const result = registerSchema.safeParse(values);
  return result.success
    ? []
    : [...new Set(result.error.issues.map((i) => String(i.path[0])))].sort();
};

describe('validateRegister agrees with registerSchema', () => {
  it.each<[string, Partial<RegisterValues>]>([
    ['valid input', {}],
    [
      'surrounding spaces',
      { name: '  Ada  ', email: ' ada@example.com ', organizationName: ' Acme ' },
    ],
    ['a blank name', { name: '   ' }],
    ['a name over 100 characters', { name: 'a'.repeat(101) }],
    ['an email without a domain', { email: 'ada@' }],
    ['an email without a top-level domain', { email: 'ada@example' }],
    ['a short password', { password: 'abc123' }],
    ['a password without a digit', { password: 'correct-horse' }],
    ['a password without a letter', { password: '1234567890' }],
    ['a password over 128 characters', { password: `a1${'x'.repeat(127)}` }],
    ['a one-letter organisation', { organizationName: 'A' }],
    ['everything empty', { name: '', email: '', password: '', organizationName: '' }],
  ])('%s', (_case, change) => {
    const values = { ...valid, ...change };
    expect(Object.keys(validateRegister(values)).sort()).toEqual(rejectedBySchema(values));
  });
});

it('validateLogin accepts what loginSchema accepts', () => {
  const login = { email: 'ada@example.com', password: 'x' };
  expect(validateLogin(login)).toEqual({});
  expect(loginSchema.safeParse(login).success).toBe(true);
  expect(Object.keys(validateLogin({ email: '', password: '' }))).toEqual(['email', 'password']);
});

describe('readServerErrors', () => {
  const apiError = (status: number, code: string, message: string, details?: unknown) =>
    new ApiError({ status, code, message, details });

  it('puts field messages next to their fields, in the shape the API really sends', () => {
    const error = apiError(400, 'validation_error', 'The request is invalid', [
      { path: 'password', message: 'must contain a digit' },
    ]);
    expect(readServerErrors(error)).toEqual({
      fields: { password: 'Must contain a digit.' },
      form: null,
    });
  });

  it('attaches a taken address to the email field', () => {
    const error = apiError(409, 'conflict', 'An account with this email already exists.');
    expect(readServerErrors(error).fields.email).toMatch(/already exists/);
  });

  it('never blames the password when the API is down', () => {
    expect(readServerErrors(apiError(0, 'network_error', 'x')).form).toMatch(/did not answer/);
    expect(readServerErrors(apiError(502, 'upstream_error', 'x')).form).toMatch(/did not answer/);
  });
});
