import { z } from 'zod';
import { COMPONENT_KINDS, CRITICALITIES } from './enums';

/**
 * Schema for `bifrost.config.json`, committed at the root of every connected repository.
 * It declares the components a repository contains, how to run its checks, and the
 * environment-variable manifest. Everything is optional except `components`, so a
 * repository can start with a minimal file and grow it over time.
 */

export const componentConfigSchema = z.object({
  /** Stable identifier unique within the repository, e.g. "web" or "api". */
  id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9-_]*$/, 'lowercase letters, digits, - and _ only'),
  name: z.string().min(1).max(120),
  kind: z.enum(COMPONENT_KINDS),
  /** Glob patterns (picomatch syntax, repository-relative) of files belonging to the component. */
  paths: z.array(z.string().min(1)).min(1),
  criticality: z.enum(CRITICALITIES).default('medium'),
  /** Prefix under which a backend mounts its routes when it cannot be inferred, e.g. "/api". */
  apiBasePath: z.string().optional(),
});
export type ComponentConfig = z.infer<typeof componentConfigSchema>;

export const commandSchema = z.object({
  /** Shell-free argv form is preferred by the runner; a string is split on whitespace. */
  command: z.string().min(1),
  required: z.boolean().default(true),
  timeoutSeconds: z.number().int().positive().max(3600).default(600),
});

export const previewRouteSchema = z.object({
  path: z.string().startsWith('/'),
  method: z.enum(['GET', 'HEAD']).default('GET'),
  expectStatus: z.number().int().min(100).max(599).default(200),
  /** Dot paths that must exist in a JSON response body, e.g. ["user.email"]. */
  expectJsonKeys: z.array(z.string()).default([]),
  required: z.boolean().default(true),
});
export type PreviewRoute = z.infer<typeof previewRouteSchema>;

export const repoConfigSchema = z.object({
  version: z.literal(1).default(1),
  components: z.array(componentConfigSchema).min(1),
  api: z
    .object({
      /** Identifiers treated as HTTP clients when finding API consumers. */
      clients: z.array(z.string()).default(['fetch', 'axios', 'api', 'http', 'client']),
      /** Identifiers/expressions that hold the API base URL and should be stripped from URLs. */
      baseUrlIdentifiers: z
        .array(z.string())
        .default(['API_URL', 'API_BASE', 'BASE_URL', 'apiUrl', 'baseUrl']),
      /** Optional OpenAPI document (json or yaml) that declares the contract authoritatively. */
      openapi: z.string().optional(),
    })
    .prefault({}),
  database: z
    .object({
      kind: z.enum(['mongodb', 'sql']).default('mongodb'),
      migrationsDir: z.string().default('migrations'),
    })
    .prefault({}),
  env: z
    .object({
      /** Keys every environment must define. Values are never read by Bifröst. */
      required: z.array(z.string()).default([]),
      optional: z.array(z.string()).default([]),
      /** Per-environment key lists when not sourced from a provider such as Vercel. */
      environments: z.record(z.string(), z.array(z.string())).prefault({}),
    })
    .prefault({}),
  tests: z
    .object({
      patterns: z
        .array(z.string())
        .default([
          '**/*.test.ts',
          '**/*.test.tsx',
          '**/*.spec.ts',
          '**/*.spec.tsx',
          '**/__tests__/**/*.ts',
        ]),
    })
    .prefault({}),
  checks: z
    .object({
      typecheck: commandSchema.optional(),
      test: commandSchema.optional(),
      build: commandSchema.optional(),
      integration: commandSchema.optional(),
      migrateUp: commandSchema.optional(),
      migrateDown: commandSchema.optional(),
    })
    .prefault({}),
  preview: z
    .object({
      provider: z.enum(['vercel', 'none']).default('none'),
      routes: z.array(previewRouteSchema).default([]),
    })
    .prefault({}),
});
export type BifrostRepoConfig = z.infer<typeof repoConfigSchema>;
export type BifrostRepoConfigInput = z.input<typeof repoConfigSchema>;

/** Parse an untrusted config file. Returns a typed config or a list of human-readable issues. */
export function parseRepoConfig(
  raw: unknown,
): { ok: true; config: BifrostRepoConfig } | { ok: false; issues: string[] } {
  const result = repoConfigSchema.safeParse(raw);
  if (result.success) return { ok: true, config: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`),
  };
}
