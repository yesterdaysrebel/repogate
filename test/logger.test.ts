import { describe, expect, it } from 'vitest';
import { SECRET_FIELDS } from '../src/logger.js';
import { captureLogger } from './helpers.js';

describe('logger', () => {
  it('writes one JSON object per line with level, time and message', () => {
    const { logger, lines } = captureLogger();
    logger.info({ jobId: 'j1' }, 'job queued');
    expect(lines[0]).toMatchObject({ level: 'info', service: 'repogate', jobId: 'j1', msg: 'job queued' });
    expect(typeof lines[0]?.time).toBe('string');
  });

  it('never writes secret values, at the top level or one level down', () => {
    const { logger, raw } = captureLogger();
    const secret = 'super-secret-value';
    for (const field of SECRET_FIELDS) {
      logger.info({ [field]: secret, github: { [field]: secret } }, 'with secrets');
    }
    expect(raw).toHaveLength(SECRET_FIELDS.length);
    for (const line of raw) {
      expect(line).not.toContain(secret);
      expect(line).toContain('[Redacted]');
    }
  });
});
