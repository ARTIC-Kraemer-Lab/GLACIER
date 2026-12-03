import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  BACKEND_LOG_MAX_ENTRIES,
  clearBackendLogs,
  getBackendLogs,
  installConsoleCapture
} from '../../src/main/app-log.js';

const originalConsole = {
  debug: console.debug,
  log: console.log,
  info: console.info,
  warn: console.warn,
  error: console.error
};

beforeAll(() => {
  // Silence the forwarded output while still exercising the wrappers.
  console.debug = () => undefined;
  console.log = () => undefined;
  console.info = () => undefined;
  console.warn = () => undefined;
  console.error = () => undefined;
  installConsoleCapture();
});

afterAll(() => {
  Object.assign(console, originalConsole);
});

beforeEach(() => {
  clearBackendLogs();
});

describe('backend app log', () => {
  it('captures console methods with their level', () => {
    console.debug('debug message');
    console.log('log message', { key: 'value' });
    console.info('info message');
    console.warn('warn message');
    console.error('error message');

    const logs = getBackendLogs();
    expect(logs).toHaveLength(5);
    expect(logs.map((entry) => entry.level)).toEqual(['debug', 'info', 'info', 'warn', 'error']);
    expect(logs[1].message).toContain('log message');
    expect(logs[1].message).toContain("key: 'value'");
  });

  it('caps the buffer at the newest entries', () => {
    for (let i = 0; i < BACKEND_LOG_MAX_ENTRIES + 10; i += 1) {
      console.log(`message ${i}`);
    }

    const logs = getBackendLogs();
    expect(logs).toHaveLength(BACKEND_LOG_MAX_ENTRIES);
    expect(logs[0].message).toBe('message 10');
    expect(logs[logs.length - 1].message).toBe(`message ${BACKEND_LOG_MAX_ENTRIES + 9}`);
  });

  it('returns a defensive copy', () => {
    console.log('original');

    const first = getBackendLogs();
    first[0].message = 'mutated';
    first.push({ timestamp: '', level: 'error', message: 'injected' });

    const second = getBackendLogs();
    expect(second).toHaveLength(1);
    expect(second[0].message).toBe('original');
  });
});
