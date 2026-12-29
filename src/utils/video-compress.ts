export interface CompressVideoOptions {
  maxLongEdge?: number;
  videoBitsPerSecond?: number;
  fps?: number;
  onProgress?: (progress: number) => void;
  signal?: AbortSignal;
}

export interface CompressVideoResult {
  blob: Blob;
  mimeType: string;
  compressed: boolean;
  originalBytes: number;
  resultBytes: number;
  width: number;
  height: number;
}

const DEFAULT_MAX_LONG_EDGE = 960;
const DEFAULT_VIDEO_BITRATE = 1_000_000; // ~1 Mbps (~2.5 MB per 20s)
const DEFAULT_FPS = 30;
const MIN_COMPRESS_THRESHOLD_BYTES = 3 * 1024 * 1024; // 3 MB

function toEven(n: number): number {
  const rounded = Math.max(2, Math.round(n));
  return rounded % 2 === 0 ? rounded : rounded - 1;
}

/**
 * Computes scaled video dimensions preserving aspect ratio without upscaling,
 * rounded to even integers as required by H.264/VP8/VP9 encoders.
 */
export function computeScaledDimensions(
  width: number,
  height: number,
  maxLongEdge: number = DEFAULT_MAX_LONG_EDGE
): { width: number; height: number } {
  if (width <= 0 || height <= 0) {
    return { width: 2, height: 2 };
  }
  const longEdge = Math.max(width, height);
  if (longEdge <= maxLongEdge) {
    return { width: toEven(width), height: toEven(height) };
  }
  const scale = maxLongEdge / longEdge;
  return {
    width: toEven(width * scale),
    height: toEven(height * scale),
  };
}

export function shouldCompressVideo(
  sizeBytes: number,
  thresholdBytes: number = MIN_COMPRESS_THRESHOLD_BYTES
): boolean {
  return sizeBytes > thresholdBytes;
}

let cachedCompressionSupport: boolean | null = null;

export function supportsClientVideoCompression(): boolean {
  if (cachedCompressionSupport !== null) {
    return cachedCompressionSupport;
  }
  if (typeof document === 'undefined' || typeof MediaRecorder === 'undefined') {
    cachedCompressionSupport = false;
    return false;
  }
  const canvas = document.createElement('canvas');
  cachedCompressionSupport = typeof canvas.captureStream === 'function';
  return cachedCompressionSupport;
}

function pickCompressionMimeType(): string {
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

/**
 * Re-encodes a video Blob/File in the browser using <video> + <canvas> + MediaRecorder
 * to drastically reduce upload size without heavy WASM dependencies.
 * Falls back gracefully to the original blob if compression isn't supported or
 * doesn't make the file smaller.
 */
export async function compressVideo(
  input: Blob,
  options: CompressVideoOptions = {}
): Promise<CompressVideoResult> {
  const originalBytes = input.size;
  const maxLongEdge = options.maxLongEdge ?? DEFAULT_MAX_LONG_EDGE;
  const videoBitsPerSecond = options.videoBitsPerSecond ?? DEFAULT_VIDEO_BITRATE;
  const fps = options.fps ?? DEFAULT_FPS;

  if (!supportsClientVideoCompression()) {
    return {
      blob: input,
      mimeType: input.type || 'video/mp4',
      compressed: false,
      originalBytes,
      resultBytes: originalBytes,
      width: 0,
      height: 0,
    };
  }

  const objectUrl = URL.createObjectURL(input);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = objectUrl;

  let stream: MediaStream | null = null;
  let recorder: MediaRecorder | null = null;
  let rafId: number | null = null;
  let aborted = false;
  let onAbort: (() => void) | null = null;

  const cleanup = () => {
    if (onAbort && options.signal) {
      options.signal.removeEventListener('abort', onAbort);
      onAbort = null;
    }
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        recorder.onerror = null;
        recorder.stop();
      } catch {
        // ignore recorder teardown errors
      }
    }
    recorder = null;
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(objectUrl);
  };

  try {
    await new Promise<void>((resolve, reject) => {
      const onLoaded = () => resolve();
      const onError = () => reject(new Error('Failed to load video metadata'));
      video.addEventListener('loadedmetadata', onLoaded, { once: true });
      video.addEventListener('error', onError, { once: true });
    });

    if (options.signal?.aborted) {
      aborted = true;
      throw new DOMException('Aborted', 'AbortError');
    }

    const { width, height } = computeScaledDimensions(video.videoWidth, video.videoHeight, maxLongEdge);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not acquire 2D canvas context');
    }

    const mimeType = pickCompressionMimeType();
    stream = canvas.captureStream(fps);
    recorder = mimeType
      ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond })
      : new MediaRecorder(stream, { videoBitsPerSecond });

    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        chunks.push(e.data);
      }
    };

    const done = new Promise<Blob>((resolve, reject) => {
      if (!recorder) {
        reject(new Error('Recorder not initialized'));
        return;
      }
      recorder.onstop = () => {
        const resolvedMime = recorder?.mimeType || mimeType || 'video/webm';
        resolve(new Blob(chunks, { type: resolvedMime }));
      };
      recorder.onerror = () => reject(new Error('MediaRecorder failed during compression'));
    });

    onAbort = () => {
      aborted = true;
      if (recorder && recorder.state !== 'inactive') {
        recorder.stop();
      }
      video.pause();
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const drawFrame = () => {
      if (aborted) return;
      ctx.drawImage(video, 0, 0, width, height);
      if (duration > 0 && options.onProgress) {
        options.onProgress(Math.min(1, video.currentTime / duration));
      }
      if (!video.paused && !video.ended) {
        rafId = requestAnimationFrame(drawFrame);
      }
    };

    // Draw first frame before starting recording so frame 0 isn't blank.
    ctx.drawImage(video, 0, 0, width, height);
    recorder.start(250);

    video.addEventListener('ended', () => {
      if (recorder && recorder.state !== 'inactive') {
        recorder.stop();
      }
    }, { once: true });

    await video.play();
    rafId = requestAnimationFrame(drawFrame);

    const outputBlob = await done;

    if (aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    options.onProgress?.(1);

    if (outputBlob.size === 0 || outputBlob.size >= originalBytes) {
      return {
        blob: input,
        mimeType: input.type || 'video/mp4',
        compressed: false,
        originalBytes,
        resultBytes: originalBytes,
        width,
        height,
      };
    }

    return {
      blob: outputBlob,
      mimeType: outputBlob.type || mimeType || 'video/webm',
      compressed: true,
      originalBytes,
      resultBytes: outputBlob.size,
      width,
      height,
    };
  } finally {
    cleanup();
  }
}
