import { getBufferedLogs, type LogEntry } from './console-logger';

export interface PlaybackTickEvent {
  tMs: number;
  wordIndex: number;
  wordText: string;
  readingMode: string;
  pacerUnit: string;
  scheduledMs: number;
  actualMs: number;
  driftMs: number;
  isChapterBreak: boolean;
  wpm: number;
  effectiveWpm: number;
}

export interface FrameJankEvent {
  tMs: number;
  deltaMs: number;
}

export interface LongTaskEvent {
  tMs: number;
  durationMs: number;
  name: string;
}

export interface LayoutShiftEvent {
  tMs: number;
  value: number;
  hadRecentInput: boolean;
}

export interface TelemetrySummary {
  tickCount: number;
  maxDriftMs: number;
  p95DriftMs: number;
  lateTicksOver20ms: number;
  frameCount: number;
  maxFrameMs: number;
  framesOver50ms: number;
  longTaskCount: number;
  maxLongTaskMs: number;
  layoutShiftCount: number;
}

export interface RecordingTelemetry {
  version: 1;
  startedAt: number;
  endedAt: number;
  durationMs: number;
  device: {
    userAgent: string;
    viewportWidth: number;
    viewportHeight: number;
    devicePixelRatio: number;
    hardwareConcurrency?: number;
    deviceMemory?: number;
  };
  settingsSnapshot: Record<string, unknown>;
  summary: TelemetrySummary;
  playbackTicks: PlaybackTickEvent[];
  jankFrames: FrameJankEvent[];
  longTasks: LongTaskEvent[];
  layoutShifts: LayoutShiftEvent[];
  logs: LogEntry[];
}

const MAX_TICKS = 2000;
const MAX_JANK_FRAMES = 500;
const MAX_LONG_TASKS = 200;
const MAX_LAYOUT_SHIFTS = 200;
const JANK_FRAME_THRESHOLD_MS = 25;

interface ActiveCollector {
  startedAt: number;
  startPerfMs: number;
  startLogId: number;
  settingsSnapshot: Record<string, unknown>;
  playbackTicks: PlaybackTickEvent[];
  jankFrames: FrameJankEvent[];
  longTasks: LongTaskEvent[];
  layoutShifts: LayoutShiftEvent[];
  frameCount: number;
  maxFrameMs: number;
  framesOver50ms: number;
  rafId: number | null;
  lastFramePerfMs: number | null;
  observers: PerformanceObserver[];
}

let activeCollector: ActiveCollector | null = null;

export function isTelemetryRecording(): boolean {
  return activeCollector !== null;
}

export function startTelemetryCollection(settingsSnapshot: Record<string, unknown> = {}): void {
  if (activeCollector) {
    stopTelemetryCollection();
  }

  const startedAt = Date.now();
  const startPerfMs = performance.now();
  const existingLogs = getBufferedLogs();
  const startLogId = existingLogs.length > 0 ? Math.max(...existingLogs.map(l => l.id)) : 0;

  const collector: ActiveCollector = {
    startedAt,
    startPerfMs,
    startLogId,
    settingsSnapshot,
    playbackTicks: [],
    jankFrames: [],
    longTasks: [],
    layoutShifts: [],
    frameCount: 0,
    maxFrameMs: 0,
    framesOver50ms: 0,
    rafId: null,
    lastFramePerfMs: null,
    observers: [],
  };

  activeCollector = collector;

  // Track rAF frame deltas to detect visual stutter / dropped frames
  if (typeof requestAnimationFrame === 'function') {
    const onFrame = (now: number) => {
      if (activeCollector !== collector) return;
      if (collector.lastFramePerfMs !== null) {
        const deltaMs = now - collector.lastFramePerfMs;
        collector.frameCount += 1;
        if (deltaMs > collector.maxFrameMs) collector.maxFrameMs = deltaMs;
        if (deltaMs >= 50) collector.framesOver50ms += 1;
        if (deltaMs >= JANK_FRAME_THRESHOLD_MS && collector.jankFrames.length < MAX_JANK_FRAMES) {
          collector.jankFrames.push({
            tMs: Math.round((now - collector.startPerfMs) * 10) / 10,
            deltaMs: Math.round(deltaMs * 10) / 10,
          });
        }
      }
      collector.lastFramePerfMs = now;
      collector.rafId = requestAnimationFrame(onFrame);
    };
    collector.rafId = requestAnimationFrame(onFrame);
  }

  // Observe Long Tasks (main thread stalls >= 50ms) when supported
  if (typeof PerformanceObserver !== 'undefined') {
    const supported = PerformanceObserver.supportedEntryTypes ?? [];
    if (supported.includes('longtask')) {
      try {
        const longTaskObserver = new PerformanceObserver((list) => {
          if (activeCollector !== collector) return;
          for (const entry of list.getEntries()) {
            if (collector.longTasks.length >= MAX_LONG_TASKS) break;
            collector.longTasks.push({
              tMs: Math.round((entry.startTime - collector.startPerfMs) * 10) / 10,
              durationMs: Math.round(entry.duration * 10) / 10,
              name: entry.name,
            });
          }
        });
        longTaskObserver.observe({ type: 'longtask', buffered: false });
        collector.observers.push(longTaskObserver);
      } catch {
        // Unsupported entry type or browser restriction
      }
    }

    if (supported.includes('layout-shift')) {
      try {
        const layoutShiftObserver = new PerformanceObserver((list) => {
          if (activeCollector !== collector) return;
          for (const entry of list.getEntries()) {
            if (collector.layoutShifts.length >= MAX_LAYOUT_SHIFTS) break;
            const shift = entry as PerformanceEntry & { value?: number; hadRecentInput?: boolean };
            collector.layoutShifts.push({
              tMs: Math.round((entry.startTime - collector.startPerfMs) * 10) / 10,
              value: Math.round((shift.value ?? 0) * 10000) / 10000,
              hadRecentInput: Boolean(shift.hadRecentInput),
            });
          }
        });
        layoutShiftObserver.observe({ type: 'layout-shift', buffered: false });
        collector.observers.push(layoutShiftObserver);
      } catch {
        // Unsupported entry type or browser restriction
      }
    }
  }
}

export function recordPlaybackTick(
  tick: Omit<PlaybackTickEvent, 'tMs' | 'driftMs'> & { driftMs?: number }
): void {
  const collector = activeCollector;
  if (!collector || collector.playbackTicks.length >= MAX_TICKS) return;

  const tMs = Math.round((performance.now() - collector.startPerfMs) * 10) / 10;
  const scheduledMs = Math.round(tick.scheduledMs * 10) / 10;
  const actualMs = Math.round(tick.actualMs * 10) / 10;
  const driftMs = Math.round((tick.driftMs ?? (actualMs - scheduledMs)) * 10) / 10;

  collector.playbackTicks.push({
    tMs,
    wordIndex: tick.wordIndex,
    wordText: tick.wordText.slice(0, 32),
    readingMode: tick.readingMode,
    pacerUnit: tick.pacerUnit,
    scheduledMs,
    actualMs,
    driftMs,
    isChapterBreak: tick.isChapterBreak,
    wpm: tick.wpm,
    effectiveWpm: Math.round(tick.effectiveWpm * 10) / 10,
  });
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx] * 10) / 10;
}

export function computeTelemetrySummary(
  playbackTicks: PlaybackTickEvent[],
  frameCount: number,
  maxFrameMs: number,
  framesOver50ms: number,
  longTasks: LongTaskEvent[],
  layoutShifts: LayoutShiftEvent[]
): TelemetrySummary {
  const drifts = playbackTicks.map(t => t.driftMs);
  const maxDriftMs = drifts.length > 0 ? Math.round(Math.max(...drifts) * 10) / 10 : 0;
  const p95DriftMs = percentile(drifts, 95);
  const lateTicksOver20ms = drifts.filter(d => d >= 20).length;
  const maxLongTaskMs = longTasks.length > 0
    ? Math.round(Math.max(...longTasks.map(t => t.durationMs)) * 10) / 10
    : 0;

  return {
    tickCount: playbackTicks.length,
    maxDriftMs,
    p95DriftMs,
    lateTicksOver20ms,
    frameCount,
    maxFrameMs: Math.round(maxFrameMs * 10) / 10,
    framesOver50ms,
    longTaskCount: longTasks.length,
    maxLongTaskMs,
    layoutShiftCount: layoutShifts.length,
  };
}

export function stopTelemetryCollection(): RecordingTelemetry | null {
  const collector = activeCollector;
  if (!collector) return null;
  activeCollector = null;

  if (collector.rafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(collector.rafId);
  }
  for (const observer of collector.observers) {
    try {
      observer.disconnect();
    } catch {
      // Ignore disconnect errors
    }
  }

  const endedAt = Date.now();
  const durationMs = Math.max(0, Math.round(performance.now() - collector.startPerfMs));
  const nav = typeof navigator !== 'undefined'
    ? (navigator as Navigator & { deviceMemory?: number })
    : undefined;

  const newLogs = getBufferedLogs().filter(l => l.id > collector.startLogId);

  return {
    version: 1,
    startedAt: collector.startedAt,
    endedAt,
    durationMs,
    device: {
      userAgent: nav?.userAgent ?? '',
      viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 0,
      viewportHeight: typeof window !== 'undefined' ? window.innerHeight : 0,
      devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio : 1,
      ...(nav?.hardwareConcurrency !== undefined ? { hardwareConcurrency: nav.hardwareConcurrency } : {}),
      ...(nav?.deviceMemory !== undefined ? { deviceMemory: nav.deviceMemory } : {}),
    },
    settingsSnapshot: collector.settingsSnapshot,
    summary: computeTelemetrySummary(
      collector.playbackTicks,
      collector.frameCount,
      collector.maxFrameMs,
      collector.framesOver50ms,
      collector.longTasks,
      collector.layoutShifts
    ),
    playbackTicks: collector.playbackTicks,
    jankFrames: collector.jankFrames,
    longTasks: collector.longTasks,
    layoutShifts: collector.layoutShifts,
    logs: newLogs,
  };
}
