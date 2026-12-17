import pino from 'pino';
import { getConfig } from '../config/env';

/**
 * Structured JSON logging. Credentials are redacted at the logger level so a careless
 * `logger.info({ req })` can never print a token, cookie or password.
 */
const config = getConfig();

export const logger = pino({
  level: config.isTest ? 'silent' : config.LOG_LEVEL,
  base: { service: 'bifrost-api' },
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-hub-signature-256"]',
      'req.headers["x-bifrost-csrf"]',
      'res.headers["set-cookie"]',
      '*.password',
      '*.passwordHash',
      '*.token',
      '*.tokenEnc',
      '*.secret',
      '*.secretEnc',
      '*.apiKey',
      '*.accessToken',
      '*.refreshToken',
    ],
    censor: '[redacted]',
  },
  timestamp: pino.stdTimeFunctions.isoTime,
});

export type Logger = typeof logger;
