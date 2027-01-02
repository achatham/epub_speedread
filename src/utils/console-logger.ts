export interface LogEntry {
  id: number;
  type: 'log' | 'error' | 'warn';
  message: string;
  timestamp: string;
}

const MAX_LOGS = 80;
const STORAGE_KEY = 'debug_logs';
const PERSIST_DEBOUNCE_MS = 500;

let installed = false;
let bufferedLogs: LogEntry[] = [];
let nextLogId = 1;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<(logs: LogEntry[]) => void>();

function loadPersistedLogs(): LogEntry[] {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved) as LogEntry[];
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          if (typeof entry?.id === 'number' && entry.id >= nextLogId) {
            nextLogId = Math.floor(entry.id) + 1;
          }
        }
        return parsed;
      }
    }
  } catch {
    // ignore storage errors
  }
  return [];
}

function flushPersistedLogs() {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(bufferedLogs));
  } catch {
    // ignore quota errors
  }
}

function schedulePersist(immediate: boolean) {
  if (immediate) {
    flushPersistedLogs();
    return;
  }
  if (persistTimer !== null) return;
  persistTimer = setTimeout(flushPersistedLogs, PERSIST_DEBOUNCE_MS);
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

function notifyListeners() {
  for (const listener of listeners) {
    try {
      listener(bufferedLogs);
    } catch {
      // Listener errors must never disrupt logging or cause recursion.
    }
  }
}

function pushLog(type: LogEntry['type'], args: unknown[]) {
  const newEntry: LogEntry = {
    id: nextLogId++,
    type,
    message: formatArgs(args),
    timestamp: new Date().toLocaleTimeString(),
  };
  bufferedLogs = [newEntry, ...bufferedLogs].slice(0, MAX_LOGS);
  schedulePersist(type === 'error');
  notifyListeners();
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
    originalLog.apply(console, args);
    pushLog('log', args);
  };
  console.error = (...args: unknown[]) => {
    originalError.apply(console, args);
    pushLog('error', args);
  };
  console.warn = (...args: unknown[]) => {
    originalWarn.apply(console, args);
    pushLog('warn', args);
  };

  window.addEventListener('error', (event) => {
    pushLog('error', ['Uncaught Error:', event.message, 'at', event.filename, ':', event.lineno]);
  });
  window.addEventListener('unhandledrejection', (event) => {
    pushLog('error', ['Unhandled Rejection:', event.reason]);
  });
  window.addEventListener('pagehide', flushPersistedLogs);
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
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  bufferedLogs = [];
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
  notifyListeners();
}

export function formatLogsForExport(logs: LogEntry[], origin?: string): string {
  const header = [
    origin ? `Origin: ${origin}` : null,
    typeof navigator !== 'undefined' ? `User-Agent: ${navigator.userAgent}` : null,
    `Exported: ${new Date().toISOString()}`,
    `Entries: ${logs.length}`,
  ].filter(Boolean).join('\n');

  const body = logs
    .slice()
    .reverse()
    .map(log => `[${log.timestamp}] [${log.type.toUpperCase()}] ${log.message}`)
    .join('\n');

  return body ? `${header}\n\n${body}` : header;
}
