import { describe, it, expect, beforeEach } from 'vitest';
import {
  APP_LOG_MAX_ENTRIES,
  APP_LOG_MAX_MESSAGE_LENGTH,
  clearAppLogs,
  getAppLogs,
  recordAppLog
} from '../../../src/renderer/services/appLog';

beforeEach(() => {
  clearAppLogs();
});

describe('appLog', () => {
  it('records messages in order with a timestamp and level', () => {
    recordAppLog('first');
    recordAppLog('second', 'error');

    const logs = getAppLogs();
    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatchObject({ level: 'info', message: 'first' });
    expect(logs[1]).toMatchObject({ level: 'error', message: 'second' });
    expect(new Date(logs[0].timestamp).toString()).not.toBe('Invalid Date');
  });

  it('caps the buffer at the newest APP_LOG_MAX_ENTRIES entries', () => {
    for (let i = 0; i < APP_LOG_MAX_ENTRIES + 25; i += 1) {
      recordAppLog(`message ${i}`);
    }

    const logs = getAppLogs();
    expect(logs).toHaveLength(APP_LOG_MAX_ENTRIES);
    expect(logs[0].message).toBe('message 25');
    expect(logs[logs.length - 1].message).toBe(`message ${APP_LOG_MAX_ENTRIES + 24}`);
  });

  it('truncates very long messages', () => {
    recordAppLog('x'.repeat(APP_LOG_MAX_MESSAGE_LENGTH + 100));

    const [entry] = getAppLogs();
    expect(entry.message.length).toBe(APP_LOG_MAX_MESSAGE_LENGTH + 1);
    expect(entry.message.endsWith('…')).toBe(true);
  });

  it('returns a defensive copy', () => {
    recordAppLog('original');

    const first = getAppLogs();
    first[0].message = 'mutated';
    first.push({ timestamp: '', level: 'error', message: 'injected' });

    const second = getAppLogs();
    expect(second).toHaveLength(1);
    expect(second[0].message).toBe('original');
  });
});
