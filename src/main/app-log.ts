import { format } from 'util';

export interface BackendLogEntry {
  timestamp: string;
  level: string;
  message: string;
}

export const BACKEND_LOG_MAX_ENTRIES = 500;
export const BACKEND_LOG_MAX_MESSAGE_LENGTH = 4000;

let entries: BackendLogEntry[] = [];
let installed = false;

function record(level: string, args: unknown[]): void {
  let message = '';
  try {
    message = format(...args);
  } catch {
    message = args.map((arg) => String(arg)).join(' ');
  }
  entries.push({
    timestamp: new Date().toISOString(),
    level,
    message:
      message.length > BACKEND_LOG_MAX_MESSAGE_LENGTH
        ? `${message.slice(0, BACKEND_LOG_MAX_MESSAGE_LENGTH)}…`
        : message
  });
  if (entries.length > BACKEND_LOG_MAX_ENTRIES) {
    entries = entries.slice(entries.length - BACKEND_LOG_MAX_ENTRIES);
  }
}

/**
 * Mirror main-process console output into a bounded in-memory buffer. The
 * buffer is included in support reports; console behaviour is unchanged.
 */
export function installConsoleCapture(): void {
  if (installed) return;
  installed = true;
  const methods: Array<[keyof Console, string]> = [
    ['debug', 'debug'],
    ['log', 'info'],
    ['info', 'info'],
    ['warn', 'warn'],
    ['error', 'error']
  ];
  for (const [method, level] of methods) {
    const original = (console as any)[method]?.bind(console);
    if (!original) continue;
    (console as any)[method] = (...args: unknown[]) => {
      record(level, args);
      return original(...args);
    };
  }
}

/** Snapshot of the current session's main-process output, oldest first. */
export function getBackendLogs(): BackendLogEntry[] {
  return entries.map((entry) => ({ ...entry }));
}

/** Clear the buffer. Intended for tests. */
export function clearBackendLogs(): void {
  entries = [];
}
