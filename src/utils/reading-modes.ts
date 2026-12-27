import type { WordData } from './text-processing';

export interface SentenceBounds {
  start: number;
  end: number;
}

/**
 * Inclusive [start, end] word indices of the sentence containing `index`.
 * Treats paragraph starts as implicit sentence starts.
 */
export function getSentenceBounds(words: WordData[], index: number): SentenceBounds {
  if (words.length === 0) return { start: 0, end: 0 };
  const clamped = Math.max(0, Math.min(words.length - 1, index));

  let start = clamped;
  while (start > 0 && !words[start].isSentenceStart && !words[start].isParagraphStart) {
    start--;
  }

  let end = clamped;
  while (
    end < words.length - 1 &&
    !words[end + 1].isSentenceStart &&
    !words[end + 1].isParagraphStart
  ) {
    end++;
  }

  return { start, end };
}

export interface RsvpContextWindow {
  start: number;
  end: number;
  sentenceStart: number;
}

/**
 * Returns a readable slice of preceding text ending at `currentIndex` for
 * RSVP hold-to-peek context. Bounded by the current chapter start and
 * `maxWords`, while always retaining at least the start of the active sentence.
 */
export function getRsvpContextWindow(
  words: WordData[],
  currentIndex: number,
  sections: { startIndex: number }[],
  maxWords: number = 60
): RsvpContextWindow {
  if (words.length === 0) return { start: 0, end: 0, sentenceStart: 0 };
  const clamped = Math.max(0, Math.min(words.length - 1, currentIndex));

  let chapterStart = 0;
  for (const section of sections) {
    if (section.startIndex <= clamped) chapterStart = section.startIndex;
    else break;
  }

  const { start: sentenceStart } = getSentenceBounds(words, clamped);
  const boundedSentenceStart = Math.max(chapterStart, sentenceStart);

  const safeMax = Math.max(10, maxWords);
  let start = Math.max(chapterStart, clamped - safeMax + 1);

  // Never clip the beginning of the current sentence unless it exceeds 2x maxWords.
  if (boundedSentenceStart < start && clamped - boundedSentenceStart < safeMax * 2) {
    start = boundedSentenceStart;
  }

  // If the window begins mid-sentence well before the active sentence, snap
  // forward to a clean sentence/paragraph boundary within the first ~35% so
  // the peek starts cleanly without throwing away too much context.
  if (start > chapterStart && start < boundedSentenceStart && !words[start].isSentenceStart) {
    const snapLimit = Math.min(
      boundedSentenceStart,
      start + Math.floor((clamped - start) * 0.35)
    );
    for (let i = start + 1; i <= snapLimit; i++) {
      if (words[i].isSentenceStart || words[i].isParagraphStart) {
        start = i;
        break;
      }
    }
  }

  return { start, end: clamped, sentenceStart: boundedSentenceStart };
}

export interface RailDragResult {
  targetIndex: number;
  /** 0..1 fill toward flipping to the next page when dragging past page end. */
  overscrollNext: number;
  /** 0..1 fill toward flipping to the previous page when dragging past page start. */
  overscrollPrev: number;
  shouldTurnNext: boolean;
  shouldTurnPrev: boolean;
}

/**
 * Maps a clutchable relative vertical drag on the tablet thumb rail into a
 * word index on the current page, plus overscroll progress for seamless page
 * turns at either boundary.
 */
export function computeRailTarget(
  startIndex: number,
  deltaY: number,
  pxPerWord: number,
  pageStart: number,
  pageEnd: number,
  overscrollPx: number = 48
): RailDragResult {
  const lastOnPage = Math.max(pageStart, pageEnd - 1);
  const wordDelta = Math.round(deltaY / pxPerWord);
  const rawTarget = startIndex + wordDelta;
  const targetIndex = Math.max(pageStart, Math.min(lastOnPage, rawTarget));

  const pxToPageEnd = (lastOnPage - startIndex) * pxPerWord;
  const pxPastBottom = deltaY - pxToPageEnd;
  const overscrollNext = pxPastBottom > 0 ? Math.min(1, pxPastBottom / overscrollPx) : 0;

  const pxToPageStart = (startIndex - pageStart) * pxPerWord;
  const pxPastTop = -deltaY - pxToPageStart;
  const overscrollPrev = pxPastTop > 0 ? Math.min(1, pxPastTop / overscrollPx) : 0;

  return {
    targetIndex,
    overscrollNext,
    overscrollPrev,
    shouldTurnNext: pxPastBottom >= overscrollPx,
    shouldTurnPrev: pxPastTop >= overscrollPx,
  };
}

/**
 * Finds the word index of the `[data-word-idx]` element closest to (x, y)
 * within `maxDistance`. A `yWeight > 1` favors staying on the same horizontal
 * line when a finger sweeps across spaces between words.
 */
export function findWordIndexAtPoint(
  spans: Iterable<Element>,
  x: number,
  y: number,
  maxDistance: number,
  yWeight: number = 1
): number {
  let picked = -1;
  let pickedDistance = maxDistance;
  for (const span of spans) {
    for (const rect of span.getClientRects()) {
      const dx = Math.max(rect.left - x, 0, x - rect.right);
      const dy = Math.max(rect.top - y, 0, y - rect.bottom);
      const distance = Math.hypot(dx, dy * yWeight);
      if (distance < pickedDistance) {
        pickedDistance = distance;
        picked = Number(span.getAttribute('data-word-idx'));
      }
    }
  }
  return picked;
}

export interface VisualLine {
  /** Inclusive first word index on this rendered line. */
  start: number;
  /** Inclusive last word index on this rendered line. */
  end: number;
  /** Coordinates relative to the measured page container. */
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * Groups rendered `[data-word-idx]` spans inside `container` into visual lines
 * using their live client rects so line-at-a-time highlighting and stepping
 * match exact line wraps on any screen size, font, or margin.
 */
export function measureVisualLines(container: HTMLElement): VisualLine[] {
  const spans = container.querySelectorAll('[data-word-idx]');
  if (spans.length === 0) return [];

  const containerRect = container.getBoundingClientRect();
  const lines: VisualLine[] = [];
  let current: (VisualLine & { refTop: number; parent: Element | null }) | null = null;

  for (const span of spans) {
    const idx = Number(span.getAttribute('data-word-idx'));
    if (!Number.isFinite(idx)) continue;

    const rects = span.getClientRects();
    // A wrapped inline word leaves its leading space on the previous line; the
    // last fragment rect represents the actual glyphs of this word.
    const rect = rects.length > 0 ? rects[rects.length - 1] : span.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;

    const top = rect.top - containerRect.top;
    const bottom = rect.bottom - containerRect.top;
    const left = rect.left - containerRect.left;
    const right = rect.right - containerRect.left;
    const isFigure = span.tagName === 'FIGURE';
    const parent = isFigure ? span : span.parentElement;

    const sameLine =
      current !== null &&
      !isFigure &&
      current.parent === parent &&
      Math.abs(top - current.refTop) <= Math.max(4, rect.height * 0.45);

    if (sameLine && current) {
      current.end = Math.max(current.end, idx);
      current.top = Math.min(current.top, top);
      current.bottom = Math.max(current.bottom, bottom);
      current.left = Math.min(current.left, left);
      current.right = Math.max(current.right, right);
    } else {
      if (current) {
        lines.push({
          start: current.start,
          end: current.end,
          top: current.top,
          bottom: current.bottom,
          left: current.left,
          right: current.right,
        });
      }
      current = { start: idx, end: idx, top, bottom, left, right, refTop: top, parent };
    }
  }

  if (current) {
    lines.push({
      start: current.start,
      end: current.end,
      top: current.top,
      bottom: current.bottom,
      left: current.left,
      right: current.right,
    });
  }

  return lines;
}

/**
 * Finds the index in `lines` containing `wordIndex`, or the nearest line if
 * `wordIndex` falls between measured bounds. Returns -1 if `lines` is empty.
 */
export function findVisualLineIndex(
  lines: readonly { start: number; end: number }[],
  wordIndex: number
): number {
  if (lines.length === 0) return -1;
  for (let i = 0; i < lines.length; i++) {
    if (wordIndex >= lines[i].start && wordIndex <= lines[i].end) return i;
  }
  if (wordIndex < lines[0].start) return 0;
  return lines.length - 1;
}

export interface LineRailDragResult {
  lineIndex: number;
  targetWordIndex: number;
  overscrollNext: number;
  overscrollPrev: number;
  shouldTurnNext: boolean;
  shouldTurnPrev: boolean;
}

/**
 * Maps a clutchable vertical drag on the thumb rail into a visual line index
 * (e.g. 32px per line), giving calm, jitter-free line scrubbing on glass.
 */
export function computeLineRailTarget(
  startLineIdx: number,
  deltaY: number,
  pxPerLine: number,
  lines: readonly { start: number; end: number }[],
  overscrollPx: number = 48
): LineRailDragResult {
  const lastLineIdx = Math.max(0, lines.length - 1);
  const clampedStart = Math.max(0, Math.min(lastLineIdx, startLineIdx));
  const lineDelta = Math.round(deltaY / pxPerLine);
  const lineIndex = Math.max(0, Math.min(lastLineIdx, clampedStart + lineDelta));

  const pxToBottom = (lastLineIdx - clampedStart) * pxPerLine;
  const pxPastBottom = deltaY - pxToBottom;
  const overscrollNext = pxPastBottom > 0 ? Math.min(1, pxPastBottom / overscrollPx) : 0;

  const pxToTop = clampedStart * pxPerLine;
  const pxPastTop = -deltaY - pxToTop;
  const overscrollPrev = pxPastTop > 0 ? Math.min(1, pxPastTop / overscrollPx) : 0;

  return {
    lineIndex,
    targetWordIndex: lines[lineIndex]?.start ?? 0,
    overscrollNext,
    overscrollPrev,
    shouldTurnNext: pxPastBottom >= overscrollPx,
    shouldTurnPrev: pxPastTop >= overscrollPx,
  };
}

/**
 * Splits each visual line into natural 2–3 word phrase chunks while respecting
 * sentence, paragraph, and image/divider boundaries. Balances 4-word runs as
 * 2+2 instead of 3+1 to avoid awkward single-word orphans.
 */
export function buildPhraseChunks(
  words: readonly WordData[],
  lines: readonly { start: number; end: number }[],
  targetSize: number = 3
): { start: number; end: number }[] {
  if (words.length === 0 || lines.length === 0) return [];
  const step = Math.max(2, Math.round(targetSize));
  const chunks: { start: number; end: number }[] = [];

  for (const line of lines) {
    let i = Math.max(0, line.start);
    const lineEnd = Math.min(words.length - 1, line.end);

    while (i <= lineEnd) {
      const w = words[i];
      if (w?.isImage || w?.isDivider) {
        chunks.push({ start: i, end: i });
        i += 1;
        continue;
      }

      let runEnd = i;
      while (runEnd < lineEnd) {
        const next = words[runEnd + 1];
        if (!next || next.isImage || next.isDivider || next.isSentenceStart || next.isParagraphStart) {
          break;
        }
        runEnd += 1;
      }

      let cursor = i;
      while (cursor <= runEnd) {
        const remaining = runEnd - cursor + 1;
        const size = remaining <= step
          ? remaining
          : remaining === step + 1
            ? Math.ceil(remaining / 2)
            : step;
        chunks.push({ start: cursor, end: cursor + size - 1 });
        cursor += size;
      }

      i = runEnd + 1;
    }
  }

  return chunks;
}

export interface TracePaceSample {
  t: number;
  words: number;
}

/**
 * Updates a rolling window of forward Trace steps so live WPM continues
 * smoothly when the reader briefly lifts and repositions their finger on the
 * rail or page (gaps <= maxGapMs), while resetting cleanly after real pauses.
 */
export function recordTracePaceSample(
  samples: readonly TracePaceSample[],
  now: number,
  dWords: number,
  maxGapMs: number = 5000,
  windowMs: number = 8000
): { samples: TracePaceSample[]; wpm: number | null } {
  if (dWords <= 0) {
    return { samples: [], wpm: null };
  }

  const prev = samples[samples.length - 1];
  if (!prev || now - prev.t > maxGapMs) {
    // First step after idle: anchor the start of the active stretch.
    return { samples: [{ t: now, words: 0 }], wpm: null };
  }

  const next = [...samples, { t: now, words: dWords }];
  // Prune samples older than windowMs while preserving an anchor timestamp at index 0.
  let startIdx = 0;
  while (startIdx < next.length - 2 && now - next[startIdx + 1].t > windowMs) {
    startIdx += 1;
  }
  const trimmed = startIdx > 0 ? next.slice(startIdx) : next;

  const spanMs = now - trimmed[0].t;
  let totalWords = 0;
  for (let i = 1; i < trimmed.length; i++) {
    totalWords += trimmed[i].words;
  }

  if (spanMs < 500 || totalWords < 2) {
    return { samples: trimmed, wpm: null };
  }

  const rawWpm = (totalWords / spanMs) * 60000;
  const clamped = Math.min(1200, Math.max(40, rawWpm));
  return { samples: trimmed, wpm: Math.round(clamped / 10) * 10 };
}

