import React, { useState, useEffect } from 'react';
import { useUIStore } from '../stores/useUIStore';
import {
  clearBufferedLogs,
  getBufferedLogs,
  installConsoleLogger,
  subscribeLogs,
  type LogEntry,
} from '../utils/console-logger';

export const ConsoleLogger: React.FC = () => {
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const isLogsOpen = useUIStore(state => state.isLogsOpen);
  const setIsLogsOpen = useUIStore(state => state.setIsLogsOpen);

  useEffect(() => {
    installConsoleLogger();
    if (!isLogsOpen) return;
    setLogs(getBufferedLogs());
    return subscribeLogs(setLogs);
  }, [isLogsOpen]);

  if (!isLogsOpen) {
    return null;
  }

  const startupLogs = logs.filter(l => l.message.includes('[Startup]'));

  return (
    <div className="fixed inset-0 z-[9999] bg-white dark:bg-zinc-900 flex flex-col p-4 font-mono text-xs overflow-hidden">
      <div className="flex justify-between items-center mb-3">
        <h3 className="font-bold">Debug Logs</h3>
        <div className="flex gap-2">
          <button onClick={clearBufferedLogs} className="px-2 py-1 bg-zinc-200 dark:bg-zinc-800 rounded">Clear</button>
          <button onClick={() => setIsLogsOpen(false)} className="px-2 py-1 bg-zinc-200 dark:bg-zinc-800 rounded">Close</button>
        </div>
      </div>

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
