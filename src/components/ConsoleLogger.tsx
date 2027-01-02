import React, { useState, useEffect, useCallback } from 'react';
import { useUIStore } from '../stores/useUIStore';
import {
  clearBufferedLogs,
  formatLogsForExport,
  getBufferedLogs,
  installConsoleLogger,
  subscribeLogs,
  type LogEntry,
} from '../utils/console-logger';
import type { FirestoreStorage } from '../utils/storage';

interface ConsoleLoggerProps {
  storageProvider?: FirestoreStorage | null;
}

export const ConsoleLogger: React.FC<ConsoleLoggerProps> = ({ storageProvider }) => {
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [status, setStatus] = useState<{ kind: 'idle' | 'uploading' | 'ok' | 'error'; message: string }>({
    kind: 'idle',
    message: '',
  });
  const isLogsOpen = useUIStore(state => state.isLogsOpen);
  const setIsLogsOpen = useUIStore(state => state.setIsLogsOpen);

  useEffect(() => {
    installConsoleLogger();
    if (!isLogsOpen) return;
    setLogs(getBufferedLogs());
    return subscribeLogs(setLogs);
  }, [isLogsOpen]);

  const handleUpload = useCallback(async () => {
    if (!storageProvider?.uploadDebugLogs) {
      setStatus({ kind: 'error', message: 'Sign in first to upload logs.' });
      return;
    }
    setStatus({ kind: 'uploading', message: 'Uploading logs...' });
    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
      const text = formatLogsForExport(logs, origin);
      const id = await storageProvider.uploadDebugLogs(text, {
        logCount: logs.length,
        origin,
      });
      setStatus({ kind: 'ok', message: `Uploaded (id: ${id.slice(0, 8)})` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatus({ kind: 'error', message: `Upload failed: ${msg}` });
    }
  }, [logs, storageProvider]);

  const handleCopy = useCallback(async () => {
    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
      const text = formatLogsForExport(logs, origin);
      await navigator.clipboard.writeText(text);
      setStatus({ kind: 'ok', message: 'Copied logs to clipboard' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatus({ kind: 'error', message: `Copy failed: ${msg}` });
    }
  }, [logs]);

  if (!isLogsOpen) {
    return null;
  }

  const startupLogs = logs.filter(l => l.message.includes('[Startup]'));

  return (
    <div className="fixed inset-0 z-[9999] bg-white dark:bg-zinc-900 flex flex-col p-4 font-mono text-xs overflow-hidden">
      <div className="flex justify-between items-center mb-3 gap-2">
        <h3 className="font-bold shrink-0">Debug Logs</h3>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            onClick={handleUpload}
            disabled={status.kind === 'uploading'}
            className="px-2.5 py-1 bg-blue-600 text-white rounded disabled:opacity-50"
          >
            {status.kind === 'uploading' ? 'Uploading...' : 'Upload'}
          </button>
          <button onClick={handleCopy} className="px-2 py-1 bg-zinc-200 dark:bg-zinc-800 rounded">Copy</button>
          <button onClick={clearBufferedLogs} className="px-2 py-1 bg-zinc-200 dark:bg-zinc-800 rounded">Clear</button>
          <button onClick={() => setIsLogsOpen(false)} className="px-2 py-1 bg-zinc-200 dark:bg-zinc-800 rounded">Close</button>
        </div>
      </div>

      {status.kind !== 'idle' && (
        <div
          role="status"
          className={`mb-3 px-2.5 py-1.5 rounded border text-[11px] shrink-0 ${
            status.kind === 'ok'
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : status.kind === 'error'
                ? 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
                : 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300'
          }`}
        >
          {status.message}
        </div>
      )}

      {startupLogs.length > 0 && (
        <div
          data-testid="startup-timings-summary"
          className="mb-3 p-2.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-zinc-800 dark:text-zinc-100 space-y-1 shrink-0 max-h-40 overflow-y-auto"
        >
          <div className="text-[10px] uppercase tracking-wider font-bold text-emerald-700 dark:text-emerald-400">
            Startup Timings
          </div>
          {startupLogs.slice(0, 10).map(log => (
            <div key={`s-${log.id}`} className="text-[11px] leading-snug">
              <span className="opacity-50 mr-1.5">[{log.timestamp}]</span>
              <span>{log.message.replace(/^\[Startup\]\s*/, '')}</span>
            </div>
          ))}
        </div>
      )}

      <div className="flex-1 overflow-y-auto space-y-2 border border-zinc-200 dark:border-zinc-800 p-2 rounded">
        <div className="mb-2 text-blue-500">Origin: {window.location.origin}</div>
        {logs.map(log => (
          <div key={log.id} className={`${
            log.type === 'error' ? 'text-red-500' :
            log.type === 'warn' ? 'text-yellow-500' :
            'text-zinc-700 dark:text-zinc-300'
          }`}>
            <span className="opacity-50 mr-2">[{log.timestamp}]</span>
            <pre className="whitespace-pre-wrap break-all">{log.message}</pre>
          </div>
        ))}
      </div>
    </div>
  );
};
