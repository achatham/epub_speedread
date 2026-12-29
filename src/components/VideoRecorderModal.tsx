import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Video,
  Square,
  Upload,
  X,
  Trash2,
  Copy,
  Check,
  Download,
  ExternalLink,
  Activity,
  Loader2,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { useUIStore } from '../stores/useUIStore';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useReaderStore } from '../stores/useReaderStore';
import type { FirestoreStorage, RecordingRecord } from '../utils/storage';
import {
  isTelemetryRecording,
  startTelemetryCollection,
  stopTelemetryCollection,
  type RecordingTelemetry,
} from '../utils/recording-telemetry';
import {
  shouldCompressVideo,
  supportsClientVideoCompression,
} from '../utils/video-compress';

interface VideoRecorderModalProps {
  user: User | null | undefined;
  storageProvider: FirestoreStorage | null;
}

interface PendingRecording {
  blob?: Blob;
  previewUrl?: string;
  mimeType?: string;
  durationMs?: number;
  telemetry?: RecordingTelemetry | null;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function pickSupportedMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return 'video/webm';
  }
  const candidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
    'video/mp4',
  ];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
}

function getTelemetrySettingsSnapshot(): Record<string, unknown> {
  const settings = useSettingsStore.getState();
  const reader = useReaderStore.getState();
  return {
    readingMode: settings.readingMode,
    pacerUnit: settings.pacerUnit,
    wpm: settings.wpm,
    theme: settings.theme,
    fontFamily: settings.fontFamily,
    paginatedFontSize: settings.paginatedFontSize,
    rsvpSettings: settings.rsvpSettings,
    bookId: reader.currentBookId,
    bookTitle: reader.bookTitle,
    totalWords: reader.words.length,
    startIndex: reader.currentIndex,
  };
}

export const VideoRecorderModal: React.FC<VideoRecorderModalProps> = ({ user, storageProvider }) => {
  const isOpen = useUIStore((s) => s.isRecordingsOpen);
  const setIsOpen = useUIStore((s) => s.setIsRecordingsOpen);

  const [recordingMode, setRecordingMode] = useState<'none' | 'video' | 'telemetry'>('none');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [pending, setPending] = useState<PendingRecording | null>(null);
  const [note, setNote] = useState('');
  const [isUploading, setIsUploading] = useState(false);
  const [compressBeforeUpload, setCompressBeforeUpload] = useState(true);
  const [isCompressing, setIsCompressing] = useState(false);
  const [compressionProgress, setCompressionProgress] = useState(0);
  const [compressionSummary, setCompressionSummary] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recordings, setRecordings] = useState<RecordingRecord[]>([]);
  const [isLoadingList, setIsLoadingList] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef<number>(0);
  const timerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingRef = useRef<PendingRecording | null>(null);
  const compressAbortRef = useRef<AbortController | null>(null);

  const isRecording = recordingMode !== 'none';

  useEffect(() => {
    pendingRef.current = pending;
  }, [pending]);

  useEffect(() => {
    return () => {
      compressAbortRef.current?.abort();
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.ondataavailable = null;
          mediaRecorderRef.current.onstop = null;
          mediaRecorderRef.current.stop();
        } catch {
          // ignore teardown errors
        }
      }
      mediaRecorderRef.current = null;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
      if (isTelemetryRecording()) {
        stopTelemetryCollection();
      }
      if (pendingRef.current?.previewUrl) {
        URL.revokeObjectURL(pendingRef.current.previewUrl);
      }
      if (timerRef.current) {
        clearInterval(timerRef.current);
      }
    };
  }, []);

  const supportsScreenRecording =
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getDisplayMedia === 'function' &&
    typeof MediaRecorder !== 'undefined';

  const supportsCompression = useMemo(() => supportsClientVideoCompression(), []);

  const loadRecordings = useCallback(async () => {
    if (!storageProvider || !user) return;
    setIsLoadingList(true);
    try {
      const list = await storageProvider.getRecordings();
      setRecordings(list);
    } catch (e) {
      console.error('Failed to load recordings', e);
      setError('Failed to load uploaded recordings.');
    } finally {
      setIsLoadingList(false);
    }
  }, [storageProvider, user]);

  useEffect(() => {
    if (isOpen && storageProvider && user) {
      loadRecordings();
    }
  }, [isOpen, storageProvider, user, loadRecordings]);

  const stopRecording = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }

    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
      return;
    }

    // Telemetry-only stop
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    const telemetry = stopTelemetryCollection();
    const durationMs = Date.now() - startedAtRef.current;
    if (pendingRef.current?.previewUrl) {
      URL.revokeObjectURL(pendingRef.current.previewUrl);
    }
    if (telemetry) {
      setPending({ durationMs, telemetry });
    }
    setRecordingMode('none');
    setIsOpen(true);
  }, [setIsOpen]);

  const startTelemetryOnly = () => {
    setError(null);
    startTelemetryCollection(getTelemetrySettingsSnapshot());
    startedAtRef.current = Date.now();
    setElapsedMs(0);
    setRecordingMode('telemetry');
    setIsOpen(false);
    timerRef.current = window.setInterval(() => {
      setElapsedMs(Date.now() - startedAtRef.current);
    }, 250);
  };

  const startScreenRecording = async () => {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });
      streamRef.current = stream;
      chunksRef.current = [];

      const mimeType = pickSupportedMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      startTelemetryCollection(getTelemetrySettingsSnapshot());
      startedAtRef.current = Date.now();
      setElapsedMs(0);

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        const telemetry = stopTelemetryCollection();
        const durationMs = Date.now() - startedAtRef.current;
        const resolvedMime = recorder.mimeType || mimeType || 'video/webm';
        const blob = new Blob(chunksRef.current, { type: resolvedMime });
        chunksRef.current = [];
        mediaRecorderRef.current = null;

        if (pendingRef.current?.previewUrl) {
          URL.revokeObjectURL(pendingRef.current.previewUrl);
        }

        if (blob.size > 0) {
          const previewUrl = URL.createObjectURL(blob);
          setPending({
            blob,
            previewUrl,
            mimeType: resolvedMime,
            durationMs,
            telemetry,
          });
        } else if (telemetry) {
          setPending({ durationMs, telemetry });
        }
        setRecordingMode('none');
        setIsOpen(true);
      };

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.addEventListener('ended', () => {
          stopRecording();
        });
      }

      recorder.start(250);
      setRecordingMode('video');
      setIsOpen(false);
      timerRef.current = window.setInterval(() => {
        setElapsedMs(Date.now() - startedAtRef.current);
      }, 250);
    } catch (e) {
      stopTelemetryCollection();
      const err = e as Error;
      if (err?.name !== 'AbortError' && err?.name !== 'NotAllowedError') {
        setError(`Could not start screen recording: ${err?.message || 'Unknown error'}`);
      }
      setRecordingMode('none');
    }
  };

  const handleFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    if (pendingRef.current?.previewUrl) {
      URL.revokeObjectURL(pendingRef.current.previewUrl);
    }
    const previewUrl = URL.createObjectURL(file);
    setPending((prev) => ({
      blob: file,
      previewUrl,
      mimeType: file.type || 'video/mp4',
      ...(prev?.durationMs !== undefined ? { durationMs: prev.durationMs } : {}),
      ...(prev?.telemetry ? { telemetry: prev.telemetry } : {}),
    }));
  };

  const handleDiscard = () => {
    compressAbortRef.current?.abort();
    compressAbortRef.current = null;
    if (pending?.previewUrl) {
      URL.revokeObjectURL(pending.previewUrl);
    }
    setPending(null);
    setNote('');
    setCompressionProgress(0);
    setIsCompressing(false);
    setError(null);
  };

  const handleDownloadPendingVideo = () => {
    if (!pending?.previewUrl || !pending.mimeType) return;
    const a = document.createElement('a');
    a.href = pending.previewUrl;
    const ext = pending.mimeType.includes('mp4') ? 'mp4' : 'webm';
    a.download = `reading-recording-${Date.now()}.${ext}`;
    a.click();
  };

  const handleDownloadPendingTelemetry = () => {
    if (!pending?.telemetry) return;
    const blob = new Blob([JSON.stringify(pending.telemetry, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `reading-telemetry-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleUpload = async () => {
    if (!pending || !storageProvider || !user) return;
    setIsUploading(true);
    setCompressionSummary(null);
    setError(null);
    try {
      let record: RecordingRecord;
      if (pending.blob) {
        let uploadBlob = pending.blob;
        let uploadMimeType = pending.mimeType;

        if (compressBeforeUpload && supportsCompression && shouldCompressVideo(pending.blob.size)) {
          const controller = new AbortController();
          compressAbortRef.current = controller;
          setIsCompressing(true);
          setCompressionProgress(0);
          try {
            const { compressVideo } = await import('../utils/video-compress');
            const result = await compressVideo(pending.blob, {
              onProgress: (p) => setCompressionProgress(p),
              signal: controller.signal,
            });
            uploadBlob = result.blob;
            uploadMimeType = result.mimeType;
            if (result.compressed) {
              setCompressionSummary(
                `Compressed ${formatBytes(result.originalBytes)} → ${formatBytes(result.resultBytes)}`
              );
            }
          } catch (compressErr) {
            const err = compressErr as Error;
            if (err?.name === 'AbortError') {
              return;
            }
            console.warn('Video compression failed, uploading original:', compressErr);
            setCompressionSummary('Compression failed — uploaded original video.');
          } finally {
            setIsCompressing(false);
            compressAbortRef.current = null;
          }
        }

        record = await storageProvider.uploadRecording(uploadBlob, {
          mimeType: uploadMimeType,
          durationMs: pending.durationMs,
          note,
          ...(pending.telemetry ? { telemetry: { ...pending.telemetry } } : {}),
        });
      } else if (pending.telemetry) {
        record = await storageProvider.uploadTelemetry({ ...pending.telemetry }, { note });
      } else {
        return;
      }
      setRecordings((prev) => [record, ...prev]);
      handleDiscard();
    } catch (e) {
      const err = e as Error;
      console.error('Upload failed', err);
      setError(`Upload failed: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsCompressing(false);
      setIsUploading(false);
    }
  };

  const handleDelete = async (rec: RecordingRecord) => {
    if (!storageProvider) return;
    try {
      await storageProvider.deleteRecording(rec.id, rec.storagePath, rec.telemetryStoragePath);
      setRecordings((prev) => prev.filter((r) => r.id !== rec.id));
    } catch (e) {
      console.error('Failed to delete recording', e);
      setError('Failed to delete recording.');
    }
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      setError('Could not copy to clipboard.');
    }
  };

  // Floating unobtrusive indicator while recording so the user can read uninterrupted.
  const floatingPill = isRecording ? (
    <div
      data-testid="recording-pill"
      className="fixed top-4 right-4 z-[9999] flex items-center gap-2.5 bg-zinc-900/90 text-white px-3.5 py-2 rounded-full shadow-lg border border-red-500/40 backdrop-blur-sm text-xs font-medium"
    >
      <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse" />
      <span className="text-[11px] opacity-80">{recordingMode === 'video' ? 'REC' : 'LOG'}</span>
      <span className="font-mono tabular-nums">{formatDuration(elapsedMs)}</span>
      <button
        onClick={stopRecording}
        className="flex items-center gap-1 bg-red-600 hover:bg-red-700 text-white px-2.5 py-1 rounded-full transition-colors"
      >
        <Square size={10} fill="currentColor" />
        Stop
      </button>
    </div>
  ) : null;

  if (!isOpen) {
    return floatingPill;
  }

  return (
    <>
      {floatingPill}
      <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[110] p-4 text-zinc-900 dark:text-zinc-100">
        <div className="bg-white dark:bg-zinc-900 p-6 rounded-xl w-full max-w-lg shadow-2xl border border-zinc-200 dark:border-zinc-800 max-h-[90vh] overflow-y-auto space-y-5">
          <div className="flex justify-between items-center">
            <h2 className="text-lg font-semibold flex items-center gap-2">
              <Video size={18} />
              Record &amp; Upload Debug Capture
            </h2>
            <button onClick={() => setIsOpen(false)} className="opacity-50 hover:opacity-100">
              <X size={22} />
            </button>
          </div>

          <p className="text-xs opacity-70 leading-relaxed">
            Use <strong>Record Telemetry</strong> on any device (including Android/iOS) to capture
            playback tick drift, dropped frames, long tasks, layout shifts, and console logs with
            no extra permissions or stutter overhead. On desktop you can also record video directly;
            on mobile you can upload a video from your device&apos;s screen recorder.
          </p>

          {error && (
            <div className="p-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400 text-xs break-words [overflow-wrap:anywhere]">
              {error}
            </div>
          )}

          {compressionSummary && (
            <div className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs">
              {compressionSummary}
            </div>
          )}

          {/* Actions */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              onClick={startTelemetryOnly}
              disabled={isRecording || isUploading}
              className="flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium rounded-lg bg-amber-600 hover:bg-amber-700 text-white disabled:opacity-50 transition-colors"
            >
              <Activity size={16} />
              Record Telemetry
            </button>
            {supportsScreenRecording && (
              <button
                onClick={startScreenRecording}
                disabled={isRecording || isUploading}
                className="flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium rounded-lg bg-red-600 hover:bg-red-700 text-white disabled:opacity-50 transition-colors"
              >
                <Video size={16} />
                Record Screen + Telemetry
              </button>
            )}
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploading}
              className={`flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium rounded-lg border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-50 transition-colors ${
                supportsScreenRecording ? 'sm:col-span-2' : ''
              }`}
            >
              <Upload size={16} />
              Upload Video File
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="video/*"
              className="hidden"
              onChange={handleFilePicked}
            />
          </div>

          {!supportsScreenRecording && (
            <p className="text-[11px] opacity-60 leading-snug">
              In-browser screen recording isn&apos;t supported by this browser (common on Android/iOS).
              Use <strong>Record Telemetry</strong> inside the app, or record with your device&apos;s
              screen recorder and tap <strong>Upload Video File</strong>.
            </p>
          )}

          {/* Pending recording preview */}
          {pending && (
            <div className="p-3.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800/50 space-y-3">
              {pending.previewUrl && (
                <video
                  src={pending.previewUrl}
                  controls
                  playsInline
                  className="w-full max-h-60 rounded-lg bg-black"
                />
              )}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] opacity-70 font-mono">
                {pending.blob && <span>{formatBytes(pending.blob.size)}</span>}
                {pending.durationMs !== undefined && <span>{formatDuration(pending.durationMs)}</span>}
                {pending.mimeType && <span>{pending.mimeType.split(';')[0]}</span>}
                {!pending.blob && <span>telemetry-only</span>}
              </div>

              {pending.telemetry && (
                <div className="p-2.5 rounded border border-amber-500/30 bg-amber-500/10 text-[11px] space-y-1">
                  <div className="font-semibold flex items-center gap-1.5 text-amber-800 dark:text-amber-300">
                    <Activity size={13} />
                    Captured Stutter Telemetry
                  </div>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 font-mono opacity-85">
                    <span>Ticks: {pending.telemetry.summary.tickCount}</span>
                    <span>Late &ge;20ms: {pending.telemetry.summary.lateTicksOver20ms}</span>
                    <span>Max drift: {pending.telemetry.summary.maxDriftMs}ms</span>
                    <span>p95 drift: {pending.telemetry.summary.p95DriftMs}ms</span>
                    <span>Frames &ge;50ms: {pending.telemetry.summary.framesOver50ms}</span>
                    <span>Max frame: {pending.telemetry.summary.maxFrameMs}ms</span>
                    <span>Long tasks: {pending.telemetry.summary.longTaskCount}</span>
                    <span>Layout shifts: {pending.telemetry.summary.layoutShiftCount}</span>
                  </div>
                </div>
              )}

              {pending.blob && supportsCompression && shouldCompressVideo(pending.blob.size) && (
                <label className="flex items-center gap-2 text-xs cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={compressBeforeUpload}
                    onChange={(e) => setCompressBeforeUpload(e.target.checked)}
                    disabled={isUploading}
                    className="rounded border-zinc-400"
                  />
                  <span>
                    Compress before upload <span className="opacity-60">(max 960px, ~1 Mbps)</span>
                  </span>
                </label>
              )}

              {isCompressing && (
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] font-mono opacity-80">
                    <span>Compressing video...</span>
                    <span>{Math.round(compressionProgress * 100)}%</span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-zinc-200 dark:bg-zinc-700 overflow-hidden">
                    <div
                      className="h-full bg-amber-500 transition-all duration-150"
                      style={{ width: `${Math.round(compressionProgress * 100)}%` }}
                    />
                  </div>
                </div>
              )}

              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Optional note (e.g. stutter at chapter turn, spotlight phrase mode)"
                className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-400"
              />

              {!user && (
                <p className="text-[11px] text-amber-700 dark:text-amber-400">
                  Sign in via Settings to upload to cloud storage. You can still download locally.
                </p>
              )}

              <div className="flex flex-wrap gap-2">
                {user && storageProvider && (
                  <button
                    onClick={handleUpload}
                    disabled={isUploading}
                    className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:opacity-90 disabled:opacity-50"
                  >
                    {isUploading ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
                    {isCompressing
                      ? `Compressing ${Math.round(compressionProgress * 100)}%...`
                      : isUploading
                        ? 'Uploading...'
                        : pending.blob && pending.telemetry
                          ? 'Upload Video + Telemetry'
                          : pending.blob
                            ? 'Upload Video'
                            : 'Upload Telemetry'}
                  </button>
                )}
                {pending.previewUrl && (
                  <button
                    onClick={handleDownloadPendingVideo}
                    disabled={isUploading}
                    className="flex items-center justify-center gap-1 px-3 py-2 text-xs font-medium rounded-lg border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
                  >
                    <Download size={13} />
                    Video
                  </button>
                )}
                {pending.telemetry && (
                  <button
                    onClick={handleDownloadPendingTelemetry}
                    disabled={isUploading}
                    className="flex items-center justify-center gap-1 px-3 py-2 text-xs font-medium rounded-lg border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
                  >
                    <Download size={13} />
                    JSON
                  </button>
                )}
                <button
                  onClick={handleDiscard}
                  disabled={isUploading && !isCompressing}
                  className="px-3 py-2 text-xs font-medium rounded-lg text-red-600 dark:text-red-400 hover:bg-red-500/10"
                >
                  {isCompressing ? 'Cancel' : 'Discard'}
                </button>
              </div>
            </div>
          )}

          {/* Uploaded recordings list */}
          {user && storageProvider && (
            <div className="space-y-2.5 pt-2 border-t border-zinc-200 dark:border-zinc-800">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider opacity-60">
                  Uploaded Captures
                </h3>
                {isLoadingList && <Loader2 size={12} className="animate-spin opacity-50" />}
              </div>

              {recordings.length === 0 && !isLoadingList ? (
                <p className="text-xs opacity-50">No captures uploaded yet.</p>
              ) : (
                <div className="space-y-2">
                  {recordings.map((rec) => (
                    <div
                      key={rec.id}
                      className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs space-y-1.5"
                    >
                      <div className="flex justify-between items-start gap-2">
                        <div className="min-w-0">
                          <div className="font-medium truncate">
                            {rec.note || new Date(rec.createdAt).toLocaleString()}
                          </div>
                          <div className="text-[10px] opacity-60 font-mono flex flex-wrap gap-x-2">
                            {rec.note && <span>{new Date(rec.createdAt).toLocaleString()}</span>}
                            {rec.sizeBytes !== undefined && <span>{formatBytes(rec.sizeBytes)}</span>}
                            {rec.durationMs !== undefined && <span>{formatDuration(rec.durationMs)}</span>}
                            {!rec.url && <span>telemetry</span>}
                          </div>
                        </div>
                        <button
                          onClick={() => handleDelete(rec)}
                          title="Delete capture"
                          className="p-1 opacity-50 hover:opacity-100 hover:text-red-500"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      {rec.telemetrySummary && (
                        <div className="text-[10px] font-mono opacity-75 flex flex-wrap gap-x-2.5 gap-y-0.5">
                          <span>ticks:{rec.telemetrySummary.tickCount}</span>
                          <span>maxDrift:{rec.telemetrySummary.maxDriftMs}ms</span>
                          <span>frames&ge;50ms:{rec.telemetrySummary.framesOver50ms}</span>
                          <span>longTasks:{rec.telemetrySummary.longTaskCount}</span>
                        </div>
                      )}

                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {rec.url && (
                          <>
                            <button
                              onClick={() => handleCopy(`v-${rec.id}`, rec.url!)}
                              className="flex items-center gap-1 px-2 py-1 text-[11px] rounded border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-800"
                            >
                              {copiedKey === `v-${rec.id}` ? <Check size={11} /> : <Copy size={11} />}
                              {copiedKey === `v-${rec.id}` ? 'Copied' : 'Copy Video URL'}
                            </button>
                            <a
                              href={rec.url}
                              target="_blank"
                              rel="noreferrer"
                              className="flex items-center gap-1 px-2 py-1 text-[11px] rounded border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-800"
                            >
                              <ExternalLink size={11} />
                              Open
                            </a>
                          </>
                        )}
                        {rec.telemetryUrl && (
                          <button
                            onClick={() => handleCopy(`t-${rec.id}`, rec.telemetryUrl!)}
                            className="flex items-center gap-1 px-2 py-1 text-[11px] rounded border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-800"
                          >
                            {copiedKey === `t-${rec.id}` ? <Check size={11} /> : <Copy size={11} />}
                            {copiedKey === `t-${rec.id}` ? 'Copied' : 'Copy Telemetry URL'}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
};
