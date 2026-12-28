import { describe, it, expect, afterEach } from 'vitest';
import {
  isTelemetryRecording,
  startTelemetryCollection,
  stopTelemetryCollection,
  recordPlaybackTick,
  computeTelemetrySummary,
} from './recording-telemetry';
import { mimeTypeToVideoExtension } from './storage';

describe('recording-telemetry', () => {
  afterEach(() => {
    stopTelemetryCollection();
  });

  it('does nothing when not recording', () => {
    expect(isTelemetryRecording()).toBe(false);
    recordPlaybackTick({
      wordIndex: 0,
      wordText: 'hello',
      readingMode: 'rsvp',
      pacerUnit: 'word',
      scheduledMs: 200,
      actualMs: 205,
      isChapterBreak: false,
      wpm: 300,
      effectiveWpm: 300,
    });
    expect(stopTelemetryCollection()).toBeNull();
  });

  it('captures playback ticks and computes drift summary while recording', () => {
    startTelemetryCollection({ readingMode: 'spotlight', pacerUnit: 'phrase', wpm: 350 });
    expect(isTelemetryRecording()).toBe(true);

    recordPlaybackTick({
      wordIndex: 10,
      wordText: 'alpha',
      readingMode: 'spotlight',
      pacerUnit: 'phrase',
      scheduledMs: 200,
      actualMs: 210,
      isChapterBreak: false,
      wpm: 350,
      effectiveWpm: 350,
    });
    recordPlaybackTick({
      wordIndex: 11,
      wordText: 'beta',
      readingMode: 'spotlight',
      pacerUnit: 'phrase',
      scheduledMs: 200,
      actualMs: 265,
      isChapterBreak: false,
      wpm: 350,
      effectiveWpm: 350,
    });

    const telemetry = stopTelemetryCollection();
    expect(isTelemetryRecording()).toBe(false);
    expect(telemetry).not.toBeNull();
    expect(telemetry!.version).toBe(1);
    expect(telemetry!.settingsSnapshot).toEqual({
      readingMode: 'spotlight',
      pacerUnit: 'phrase',
      wpm: 350,
    });
    expect(telemetry!.playbackTicks).toHaveLength(2);
    expect(telemetry!.playbackTicks[0].driftMs).toBe(10);
    expect(telemetry!.playbackTicks[1].driftMs).toBe(65);
    expect(telemetry!.summary.tickCount).toBe(2);
    expect(telemetry!.summary.maxDriftMs).toBe(65);
    expect(telemetry!.summary.lateTicksOver20ms).toBe(1);
  });

  it('computes summary stats accurately for empty and populated inputs', () => {
    const empty = computeTelemetrySummary([], 0, 0, 0, [], []);
    expect(empty).toEqual({
      tickCount: 0,
      maxDriftMs: 0,
      p95DriftMs: 0,
      lateTicksOver20ms: 0,
      frameCount: 0,
      maxFrameMs: 0,
      framesOver50ms: 0,
      longTaskCount: 0,
      maxLongTaskMs: 0,
      layoutShiftCount: 0,
    });

    const summary = computeTelemetrySummary(
      [
        { tMs: 100, wordIndex: 0, wordText: 'a', readingMode: 'rsvp', pacerUnit: 'word', scheduledMs: 100, actualMs: 105, driftMs: 5, isChapterBreak: false, wpm: 300, effectiveWpm: 300 },
        { tMs: 200, wordIndex: 1, wordText: 'b', readingMode: 'rsvp', pacerUnit: 'word', scheduledMs: 100, actualMs: 145, driftMs: 45, isChapterBreak: false, wpm: 300, effectiveWpm: 300 },
      ],
      60,
      82.34,
      2,
      [{ tMs: 150, durationMs: 74.2, name: 'self' }],
      [{ tMs: 180, value: 0.05, hadRecentInput: false }]
    );
    expect(summary.maxDriftMs).toBe(45);
    expect(summary.lateTicksOver20ms).toBe(1);
    expect(summary.frameCount).toBe(60);
    expect(summary.maxFrameMs).toBe(82.3);
    expect(summary.framesOver50ms).toBe(2);
    expect(summary.longTaskCount).toBe(1);
    expect(summary.maxLongTaskMs).toBe(74.2);
    expect(summary.layoutShiftCount).toBe(1);
  });
});

describe('mimeTypeToVideoExtension', () => {
  it('maps common video mime types to extensions', () => {
    expect(mimeTypeToVideoExtension('video/webm;codecs=vp9')).toBe('webm');
    expect(mimeTypeToVideoExtension('video/mp4')).toBe('mp4');
    expect(mimeTypeToVideoExtension('video/quicktime')).toBe('mov');
    expect(mimeTypeToVideoExtension('video/x-matroska')).toBe('mkv');
    expect(mimeTypeToVideoExtension('video/unknown')).toBe('webm');
  });
});
