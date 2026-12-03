export interface AppLogEntry {
  timestamp: string;
  level: string;
  message: string;
}

export const APP_LOG_MAX_ENTRIES = 500;
export const APP_LOG_MAX_MESSAGE_LENGTH = 4000;

let entries: AppLogEntry[] = [];

/**
 * Record a message shown through `logMessage` so it can be included in a
 * support report. This is intentionally in-memory only: it covers the current
 * app session and never writes user activity to disk.
 */
export function recordAppLog(message: string, level = 'info'): void {
  const text = String(message ?? '');
  entries.push({
    timestamp: new Date().toISOString(),
    level: level || 'info',
    message:
      text.length > APP_LOG_MAX_MESSAGE_LENGTH
        ? `${text.slice(0, APP_LOG_MAX_MESSAGE_LENGTH)}…`
        : text
  });
  if (entries.length > APP_LOG_MAX_ENTRIES) {
    entries = entries.slice(entries.length - APP_LOG_MAX_ENTRIES);
  }
}

/** Snapshot of the current session's messages, oldest first. */
export function getAppLogs(): AppLogEntry[] {
  return entries.map((entry) => ({ ...entry }));
}

/** Clear the buffer. Intended for tests and explicit resets. */
export function clearAppLogs(): void {
  entries = [];
}
