import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

// Load .env from the working directory and from the monorepo root (npm workspace scripts run
// with cwd = apps/api). Real environment variables always win; files are never committed.
if (process.env.NODE_ENV !== 'test') {
  const candidates = [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')].filter(
    (f) => existsSync(f),
  );
  if (candidates.length) dotenv.config({ path: candidates, quiet: true });
}

/** The folder that .env is in. npm starts the API inside apps/api. */
const PROJECT_ROOT = process.cwd().endsWith(join('apps', 'api'))
  ? resolve(process.cwd(), '../..')
  : process.cwd();

/**
 * Typed, validated configuration. In production every secret is mandatory and the process
 * refuses to start if one is missing. In development and test, safe throw-away defaults are
 * used so `npm run dev` works out of the box (a warning is logged once).
 */

const bool = z
  .union([z.boolean(), z.string()])
  .transform((v) =>
    typeof v === 'boolean' ? v : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase()),
  );

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  /** Public URL of the web app (links in PR comments, CORS). */
  APP_URL: z.string().url().default('http://localhost:5173'),
  /** Public URL where GitHub can reach this API (webhook registration). */
  PUBLIC_API_URL: z.string().url().default('http://localhost:4000'),
  CORS_ORIGINS: z.string().default(''),
  /** Folder with the built web app. Without it the bundle looks for apps/web/dist by itself. */
  WEB_DIST: z.string().optional(),

  /** MongoDB connection string. The value "memory" starts an in-process MongoDB (development only). */
  MONGODB_URI: z.string().min(1).default('memory'),
  MONGODB_DB_NAME: z.string().default('bifrost'),

  JWT_ACCESS_SECRET: z.string().min(32).optional(),
  /** 32-byte key as 64 hex chars or base64 — encrypts integration tokens and webhook secrets at rest. */
  ENCRYPTION_KEY: z.string().min(32).optional(),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(7),
  COOKIE_SECURE: z.enum(['auto', 'true', 'false']).default('auto'),

  /** Optional server-wide GitHub token used when an organisation has not connected its own. */
  GITHUB_TOKEN: z.string().optional(),
  /** Optional global webhook secret, used for webhooks not created by Bifröst. */
  GITHUB_WEBHOOK_SECRET: z.string().optional(),

  XAI_API_KEY: z.string().optional(),
  XAI_BASE_URL: z.string().url().default('https://api.x.ai/v1'),
  XAI_MODEL: z.string().default('grok-4.3'),
  XAI_FALLBACK_MODEL: z.string().default('grok-4.20-0309-non-reasoning'),
  XAI_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
  XAI_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(6).default(3),

  /** Explanations per organisation and day; afterwards the built-in text is used. 0 switches the model off. */
  AI_DAILY_LIMIT_PER_ORG: z.coerce.number().int().nonnegative().default(50),

  VERCEL_TOKEN: z.string().optional(),
  VERCEL_TEAM_ID: z.string().optional(),

  /**
   * Organisations (slugs, comma separated, or `*`) that may use GITHUB_TOKEN and VERCEL_TOKEN of
   * the server. Anyone can register an organisation, so in production nobody may by default;
   * otherwise every visitor could read the operator's private repositories.
   */
  SERVER_TOKEN_ORGS: z.string().default(''),

  RUNNER_WORKFLOW_FILE: z.string().default('bifrost-validate.yml'),
  RUNNER_TIMEOUT_MINUTES: z.coerce.number().int().positive().default(30),
  /** Development only: allow analysing local git repositories by path. */
  ALLOW_LOCAL_REPOS: bool.default(false),
  /** Folder whose repositories (stored as owner/name) are offered for connecting. */
  LOCAL_REPOS_ROOT: z.string().optional(),
  /** Development only: allow the sandboxed local runner to execute repository checks. Never enable in production. */
  ALLOW_LOCAL_RUNNER: bool.default(false),

  /** inline = process jobs in the API process; external = a separate worker; off = enqueue only. */
  WORKER_MODE: z.enum(['inline', 'external', 'off']).default('inline'),
  WORKER_POLL_MS: z.coerce.number().int().positive().default(1500),
  /** Jobs one process runs side by side, so a slow explanation does not hold up the next analysis. */
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(3),

  RATE_LIMIT_ENABLED: bool.default(true),
});

export type AppConfig = z.infer<typeof schema> & {
  jwtAccessSecret: string;
  encryptionKey: Buffer;
  corsOrigins: string[];
  cookieSecure: boolean;
  isProduction: boolean;
  isTest: boolean;
  usingDevSecrets: boolean;
};

function decodeKey(raw: string): Buffer {
  const hex = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : null;
  const key = hex ?? Buffer.from(raw, 'base64');
  if (key.length !== 32)
    throw new Error('ENCRYPTION_KEY must decode to exactly 32 bytes (64 hex chars or base64)');
  return key;
}

const DEV_JWT_SECRET = 'dev-only-insecure-jwt-secret-change-me-0123456789';
const DEV_ENCRYPTION_KEY = '0'.repeat(63) + '1';

/** What Vercel says about a deployment. A value that somebody set always wins. */
function withHostDefaults(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (!source.VERCEL_ENV || source.VERCEL_ENV === 'development') return source;
  const domain = source.VERCEL_PROJECT_PRODUCTION_URL;
  return {
    ...source,
    NODE_ENV: 'production',
    APP_URL: source.APP_URL || (domain ? `https://${domain}` : undefined),
  };
}

/** An address that only opens on this machine. */
const isLocal = (url: string) =>
  /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/.test(new URL(url).hostname);

export function loadConfig(from: NodeJS.ProcessEnv = process.env): AppConfig {
  const source = withHostDefaults(from);
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  const env = parsed.data;
  const isProduction = env.NODE_ENV === 'production';

  if (isProduction) {
    const missing = ['JWT_ACCESS_SECRET', 'ENCRYPTION_KEY', 'APP_URL'].filter((k) => !source[k]);
    if (env.MONGODB_URI === 'memory') missing.push('MONGODB_URI');
    if (missing.length)
      throw new Error(`Missing required production configuration: ${missing.join(', ')}`);
    if (env.ALLOW_LOCAL_RUNNER)
      throw new Error('ALLOW_LOCAL_RUNNER must never be enabled in production');
    if (env.ALLOW_LOCAL_REPOS)
      throw new Error('ALLOW_LOCAL_REPOS must never be enabled in production');
  }

  // Not every host sets NODE_ENV. The development secrets are public, so anybody could sign a
  // session with them: they are only good for a web app that nobody else can open.
  const usingDevSecrets = !env.JWT_ACCESS_SECRET || !env.ENCRYPTION_KEY;
  if (usingDevSecrets && !isLocal(env.APP_URL)) {
    throw new Error(
      'Set JWT_ACCESS_SECRET and ENCRYPTION_KEY. The development secrets only work while APP_URL is an address on this machine',
    );
  }
  const corsOrigins = [env.APP_URL, ...env.CORS_ORIGINS.split(',')]
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    ...env,
    // A path in .env counts from the folder of .env, wherever the API was started.
    LOCAL_REPOS_ROOT: env.LOCAL_REPOS_ROOT && resolve(PROJECT_ROOT, env.LOCAL_REPOS_ROOT),
    // In production the web app and the API share one address unless somebody says otherwise.
    PUBLIC_API_URL: isProduction && !source.PUBLIC_API_URL ? env.APP_URL : env.PUBLIC_API_URL,
    jwtAccessSecret: env.JWT_ACCESS_SECRET ?? DEV_JWT_SECRET,
    encryptionKey: decodeKey(env.ENCRYPTION_KEY ?? DEV_ENCRYPTION_KEY),
    corsOrigins: [...new Set(corsOrigins)],
    cookieSecure: env.COOKIE_SECURE === 'auto' ? isProduction : env.COOKIE_SECURE === 'true',
    isProduction,
    isTest: env.NODE_ENV === 'test',
    usingDevSecrets,
  };
}

let cached: AppConfig | null = null;
let testOverrides: Partial<NodeJS.ProcessEnv> = {};

export function getConfig(): AppConfig {
  if (!cached) cached = loadConfig();
  return cached;
}

/** Tests only: change some values and keep those set earlier. `undefined` removes a value. */
export function setConfigForTests(overrides: Partial<NodeJS.ProcessEnv>): AppConfig {
  testOverrides = { ...testOverrides, ...overrides };
  cached = loadConfig({ ...process.env, NODE_ENV: 'test', ...testOverrides });
  return cached;
}
