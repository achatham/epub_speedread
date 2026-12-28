export interface LogEntry {
  id: number;
  type: 'log' | 'error' | 'warn';
  message: string;
  timestamp: string;
}

const MAX_LOGS = 80;
const STORAGE_KEY = 'debug_logs';

let installed = false;
let bufferedLogs: LogEntry[] = [];
const listeners = new Set<(logs: LogEntry[]) => void>();

function loadPersistedLogs(): LogEntry[] {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return JSON.parse(saved) as LogEntry[];
  } catch {
    // ignore storage errors
  }
  return [];
}

function formatArgs(args: unknown[]): string {
  return args.map(arg => {
    if (typeof arg === 'object' && arg !== null) {
      if (arg instanceof Error) return `${arg.name}: ${arg.message}\n${arg.stack}`;
      try {
        return JSON.stringify(arg, null, 2);
      } catch {
        return '[Unserializable object]';
      }
    }
    return String(arg);
  }).join(' ');
}

function pushLog(type: LogEntry['type'], args: unknown[]) {
  const newEntry: LogEntry = {
    id: Date.now() + Math.random(),
    type,
    message: formatArgs(args),
    timestamp: new Date().toLocaleTimeString(),
  };
  bufferedLogs = [newEntry, ...bufferedLogs].slice(0, MAX_LOGS);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(bufferedLogs));
  } catch {
    // ignore quota errors
  }
  for (const listener of listeners) {
    listener(bufferedLogs);
  }
}

/**
 * Installs the console interceptor once at app boot (before React renders)
 * so early [Startup] timing logs emitted during auth/loading are never missed
 * on mobile devices.
 */
export function installConsoleLogger(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  bufferedLogs = loadPersistedLogs();

  const originalLog = console.log;
  const originalError = console.error;
  const originalWarn = console.warn;

  console.log = (...args: unknown[]) => {
    pushLog('log', args);
    originalLog.apply(console, args);
  };
  console.error = (...args: unknown[]) => {
    pushLog('error', args);
    originalError.apply(console, args);
  };
  console.warn = (...args: unknown[]) => {
    pushLog('warn', args);
    originalWarn.apply(console, args);
  };

  window.addEventListener('error', (event) => {
    pushLog('error', ['Uncaught Error:', event.message, 'at', event.filename, ':', event.lineno]);
  });
  window.addEventListener('unhandledrejection', (event) => {
    pushLog('error', ['Unhandled Rejection:', event.reason]);
  });
}

export function getBufferedLogs(): LogEntry[] {
  return bufferedLogs;
}

export function subscribeLogs(listener: (logs: LogEntry[]) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function clearBufferedLogs(): void {
  bufferedLogs = [];
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
  for (const listener of listeners) {
    listener(bufferedLogs);
  }
}
