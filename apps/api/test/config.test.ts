import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env';

const secrets = { JWT_ACCESS_SECRET: 'j'.repeat(40), ENCRYPTION_KEY: 'e'.repeat(64) };
const production = {
  NODE_ENV: 'production',
  MONGODB_URI: 'mongodb://db.example/bifrost',
  APP_URL: 'https://bifrost.example',
  ...secrets,
};
const messageOf = (env: NodeJS.ProcessEnv): string => {
  try {
    loadConfig(env);
  } catch (err) {
    return (err as Error).message;
  }
  return 'accepted';
};

describe('configuration', () => {
  it('works without any setting on a developer machine', () => {
    const cfg = loadConfig({});
    expect(cfg).toMatchObject({
      NODE_ENV: 'development',
      MONGODB_URI: 'memory',
      usingDevSecrets: true,
      cookieSecure: false,
      ALLOW_LOCAL_REPOS: false,
      ALLOW_LOCAL_RUNNER: false,
    });
  });

  it('looks for the local repositories from the folder that .env is in', () => {
    const root = fileURLToPath(new URL('../../..', import.meta.url));
    expect(loadConfig({ LOCAL_REPOS_ROOT: '.demo' }).LOCAL_REPOS_ROOT).toBe(
      path.join(root, '.demo'),
    );
    expect(loadConfig({ LOCAL_REPOS_ROOT: root }).LOCAL_REPOS_ROOT).toBe(path.resolve(root));
    expect(loadConfig({ LOCAL_REPOS_ROOT: '' }).LOCAL_REPOS_ROOT).toBeFalsy();
  });

  it('names everything that is missing in production at once', () => {
    expect(messageOf({ NODE_ENV: 'production' })).toBe(
      'Missing required production configuration: JWT_ACCESS_SECRET, ENCRYPTION_KEY, APP_URL, MONGODB_URI',
    );
    expect(loadConfig(production)).toMatchObject({
      isProduction: true,
      cookieSecure: true,
      usingDevSecrets: false,
      // One address for both, so a webhook is registered where GitHub can reach it.
      PUBLIC_API_URL: 'https://bifrost.example',
      corsOrigins: ['https://bifrost.example'],
    });
    expect(
      loadConfig({ ...production, PUBLIC_API_URL: 'https://api.example' }).PUBLIC_API_URL,
    ).toBe('https://api.example');
  });

  it('never lets local repositories or the local runner into production', () => {
    expect(messageOf({ ...production, ALLOW_LOCAL_RUNNER: 'true' })).toContain(
      'ALLOW_LOCAL_RUNNER',
    );
    expect(messageOf({ ...production, ALLOW_LOCAL_REPOS: 'true' })).toContain('ALLOW_LOCAL_REPOS');
  });

  it('refuses the public development secrets for an address that others can open', () => {
    const refusal = /development secrets only work while APP_URL/;
    expect(messageOf({ APP_URL: 'https://bifrost.example' })).toMatch(refusal);
    expect(messageOf({ APP_URL: 'http://192.168.1.20:5173' })).toMatch(refusal);
    expect(messageOf({ APP_URL: 'https://localhost.example' })).toMatch(refusal);
    expect(messageOf({ APP_URL: 'https://bifrost.example', ...secrets })).toBe('accepted');
    for (const url of ['http://localhost:5180', 'http://127.0.0.1:5173', 'http://[::1]:5173']) {
      expect(messageOf({ APP_URL: url })).toBe('accepted');
    }
  });

  describe('on Vercel', () => {
    const host = {
      VERCEL: '1',
      VERCEL_ENV: 'production',
      VERCEL_PROJECT_PRODUCTION_URL: 'bifrost.vercel.app',
    };
    const { NODE_ENV: _env, APP_URL: _url, ...rest } = production;

    it('is always production, whatever NODE_ENV says', () => {
      expect(messageOf(host)).toBe(
        'Missing required production configuration: JWT_ACCESS_SECRET, ENCRYPTION_KEY, MONGODB_URI',
      );
      expect(messageOf({ ...host, VERCEL_ENV: 'preview', NODE_ENV: 'development' })).toContain(
        'JWT_ACCESS_SECRET',
      );
    });

    it('takes its address from the host unless one is set', () => {
      expect(loadConfig({ ...host, ...rest })).toMatchObject({
        APP_URL: 'https://bifrost.vercel.app',
        PUBLIC_API_URL: 'https://bifrost.vercel.app',
      });
      expect(loadConfig({ ...host, ...rest, APP_URL: 'https://bifrost.example' })).toMatchObject({
        APP_URL: 'https://bifrost.example',
        PUBLIC_API_URL: 'https://bifrost.example',
      });
    });
  });

  it('says what is wrong with a value without repeating the value', () => {
    const message = messageOf({ JWT_ACCESS_SECRET: 'hunter2', APP_URL: 'not a url' });
    expect(message).toContain('JWT_ACCESS_SECRET');
    expect(message).toContain('APP_URL');
    expect(message).not.toContain('hunter2');
    const key = messageOf({ ...secrets, ENCRYPTION_KEY: 'zz-top-secret-but-not-thirty-two-bytes' });
    expect(key).toContain('ENCRYPTION_KEY');
    expect(key).not.toContain('zz-top');
  });
});
