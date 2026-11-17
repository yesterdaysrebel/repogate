import { pino, type DestinationStream, type Logger } from 'pino';

export type { Logger };

/**
 * Field names that must never reach a log line, at the top level or one level
 * down (for example `{ github: { privateKey } }`). Values are replaced with
 * "[Redacted]".
 */
export const SECRET_FIELDS = [
  'token',
  'accessToken',
  'appToken',
  'botToken',
  'agentToken',
  'privateKey',
  'secret',
  'clientSecret',
  'webhookSecret',
  'password',
  'authorization',
] as const;

const redactPaths = SECRET_FIELDS.flatMap((f) => [f, `*.${f}`]);

/** Structured JSON logger. Pass `destination` in tests to capture output. */
export function createLogger(
  options: { level?: string; destination?: DestinationStream } = {},
): Logger {
  return pino(
    {
      level: options.level ?? 'info',
      base: { service: 'repogate' },
      timestamp: pino.stdTimeFunctions.isoTime,
      redact: { paths: redactPaths, censor: '[Redacted]' },
      formatters: { level: (label) => ({ level: label }) },
    },
    options.destination,
  );
}
