import type { WordData } from './text-processing';
import { findChapterBounds } from './navigation';

export interface SentenceBounds {
  start: number;
  end: number;
}

function isEllipsisOrDotToken(word: WordData | undefined): boolean {
  if (!word || word.isImage || word.isDivider) return false;
  return /^(\.+|…)$/.test(word.text);
}

/**
 * Inclusive [start, end] word indices of the sentence containing `index`.
 * Treats paragraph starts as implicit sentence starts.
 */
export function getSentenceBounds(words: WordData[], index: number): SentenceBounds {
  if (words.length === 0) return { start: 0, end: 0 };
  const clamped = Math.max(0, Math.min(words.length - 1, index));

  let start = clamped;
  while (
    start > 0 &&
    !words[start].isParagraphStart &&
    (!words[start].isSentenceStart || isPunctuationOnlyToken(words[start]) || isEllipsisOrDotToken(words[start - 1]))
  ) {
    start--;
  }

  let end = clamped;
  while (
    end < words.length - 1 &&
    !words[end + 1].isParagraphStart &&
    (!words[end + 1].isSentenceStart || isPunctuationOnlyToken(words[end + 1]) || isEllipsisOrDotToken(words[end]))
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

  const chapterStart = findChapterBounds(sections, words.length, clamped).start;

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
 * Applies a small deadband around half-step boundaries so micro-tremor from a
 * fingertip resting near a word/line boundary doesn't stutter back and forth.
 */
export function applyStepHysteresis(
  rawFloat: number,
  prevStep?: number,
  deadband: number = 0.18
): number {
  if (prevStep === undefined) return Math.round(rawFloat);
  if (rawFloat > prevStep + 0.5 + deadband) {
    return Math.round(rawFloat - deadband);
  }
  if (rawFloat < prevStep - 0.5 - deadband) {
    return Math.round(rawFloat + deadband);
  }
  return prevStep;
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
  overscrollPx: number = 48,
  currentIndex?: number
): RailDragResult {
  const lastOnPage = Math.max(pageStart, pageEnd - 1);
  const prevOffset = currentIndex !== undefined ? currentIndex - startIndex : undefined;
  const wordDelta = applyStepHysteresis(deltaY / pxPerWord, prevOffset);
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

/**
 * Finds the closest word index in cached container-relative `wordRects` without
 * triggering per-word DOM reflows.
 */
export function findWordIndexInWordRects(
  wordRects: ReadonlyMap<number, WordRect>,
  x: number,
  y: number,
  maxDistance: number,
  yWeight: number = 1
): number {
  let picked = -1;
  let pickedDistance = maxDistance;
  for (const [idx, rect] of wordRects) {
    const dx = Math.max(rect.left - x, 0, x - rect.right);
    const dy = Math.max(rect.top - y, 0, y - rect.bottom);
    const distance = Math.hypot(dx, dy * yWeight);
    if (distance < pickedDistance) {
      pickedDistance = distance;
      picked = idx;
    }
  }
  return picked;
}

export interface WordRect {
  /** Coordinates relative to the measured page container. */
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface VisualLine extends WordRect {
  /** Inclusive first word index on this rendered line. */
  start: number;
  /** Inclusive last word index on this rendered line. */
  end: number;
}

/**
 * Measures the glyph bounding box of a `[data-word-idx]` element, excluding any
 * leading inter-word space so gliding highlight pills hug the exact word cleanly.
 */
function measureSpanGlyphRect(span: Element): DOMRect | null {
  if (span.tagName !== 'FIGURE' && typeof document !== 'undefined' && document.createRange) {
    const firstNode = span.firstChild;
    const lastNode = span.lastChild;
    if (firstNode?.nodeType === Node.TEXT_NODE && lastNode?.nodeType === Node.TEXT_NODE) {
      const firstText = firstNode.textContent ?? '';
      const lastText = lastNode.textContent ?? '';
      let startOffset = 0;
      while (startOffset < firstText.length && firstText[startOffset] === ' ') {
        startOffset += 1;
      }
      if (startOffset < firstText.length || firstNode !== lastNode) {
        try {
          const range = document.createRange();
          range.setStart(firstNode, startOffset);
          range.setEnd(lastNode, lastText.length);
          const rects = range.getClientRects();
          if (rects.length > 0) {
            return rects[rects.length - 1];
          }
        } catch {
          // Fall through to span rects
        }
      }
    }
  }
  const rects = span.getClientRects();
  const rect = rects.length > 0 ? rects[rects.length - 1] : span.getBoundingClientRect();
  return rect.width === 0 && rect.height === 0 ? null : rect;
}

/**
 * Single-pass DOM geometry measurement on a settled page: returns visual line
 * bounds, per-word glyph rects, and element references so Spotlight & Trace can
 * update highlights in O(1) without repeated DOM queries or reflows.
 */
export function measurePageGeometry(container: HTMLElement): {
  lines: VisualLine[];
  wordRects: Map<number, WordRect>;
  wordElements: Map<number, Element>;
} {
  const spans = container.querySelectorAll('[data-word-idx]');
  const wordRects = new Map<number, WordRect>();
  const wordElements = new Map<number, Element>();
  if (spans.length === 0) return { lines: [], wordRects, wordElements };

  const containerRect = container.getBoundingClientRect();
  const lines: VisualLine[] = [];
  let current: (VisualLine & { refTop: number; parent: Element | null }) | null = null;

  for (const span of spans) {
    const idx = Number(span.getAttribute('data-word-idx'));
    if (!Number.isFinite(idx)) continue;

    // Cache element references before the empty-rect skip so JSDOM tests still resolve spans.
    wordElements.set(idx, span);

    const rect = measureSpanGlyphRect(span);
    if (!rect || (rect.width === 0 && rect.height === 0)) continue;

    const top = rect.top - containerRect.top;
    const bottom = rect.bottom - containerRect.top;
    const left = rect.left - containerRect.left;
    const right = rect.right - containerRect.left;
    wordRects.set(idx, { top, bottom, left, right });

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

  return { lines, wordRects, wordElements };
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
 * Maps a clutchable vertical drag on the thumb rail into a visual line or
 * phrase index with anti-jitter hysteresis for calm scrubbing on glass.
 */
export function computeLineRailTarget(
  startLineIdx: number,
  deltaY: number,
  pxPerLine: number,
  lines: readonly { start: number; end: number }[],
  overscrollPx: number = 48,
  currentLineIdx?: number
): LineRailDragResult {
  const lastLineIdx = Math.max(0, lines.length - 1);
  const clampedStart = Math.max(0, Math.min(lastLineIdx, startLineIdx));
  const prevOffset = currentLineIdx !== undefined ? currentLineIdx - clampedStart : undefined;
  const lineDelta = applyStepHysteresis(deltaY / pxPerLine, prevOffset);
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
 * True when a token contains no letters or digits (e.g. `...`, `…`, `—`, `–`,
 * lone quotes/brackets, or detached punctuation). Images and dividers return false.
 */
export function isPunctuationOnlyToken(word: WordData | undefined): boolean {
  if (!word || word.isImage || word.isDivider) return false;
  return !/[\p{L}\p{N}]/u.test(word.text);
}

/**
 * Groups page tokens into natural word-level Trace/Spotlight units without
 * mutating the underlying RSVP `words[]` array:
 * - Ellipses (`...`, `…`), em/en dashes (`—`, `–`), and lone closing quotes or
 *   punctuation attach to the preceding word (or following word at paragraph start).
 * - Glued hyphenated word halves (`well-` + `known`) merge into one highlight unit.
 */
export function buildWordTraceUnits(
  words: readonly WordData[],
  start: number,
  end: number
): { start: number; end: number }[] {
  const clampedStart = Math.max(0, start);
  const clampedEnd = Math.min(words.length, end);
  if (clampedStart >= clampedEnd) return [];

  const units: { start: number; end: number }[] = [];
  let leadingPunctStart: number | null = null;

  for (let i = clampedStart; i < clampedEnd; i++) {
    const w = words[i];
    if (!w || w.isImage || w.isDivider) {
      if (leadingPunctStart !== null) {
        units.push({ start: leadingPunctStart, end: i - 1 });
        leadingPunctStart = null;
      }
      units.push({ start: i, end: i });
      continue;
    }

    if (isPunctuationOnlyToken(w)) {
      const isOpeningPunct = /^[“‘"([«‹¡¿]+$/.test(w.text);
      const prev = units.length > 0 ? units[units.length - 1] : null;
      const prevWord = prev ? words[prev.end] : undefined;
      const canAttachBack =
        !isOpeningPunct &&
        prev !== null &&
        !w.isParagraphStart &&
        leadingPunctStart === null &&
        prevWord !== undefined &&
        !prevWord.isImage &&
        !prevWord.isDivider;

      if (canAttachBack) {
        prev.end = i;
      } else if (leadingPunctStart === null) {
        leadingPunctStart = i;
      }
      continue;
    }

    if (leadingPunctStart !== null) {
      units.push({ start: leadingPunctStart, end: i });
      leadingPunctStart = null;
      continue;
    }

    const prev = units.length > 0 ? units[units.length - 1] : null;
    const prevWord = prev ? words[prev.end] : undefined;
    const isHyphenContinuation =
      prev !== null &&
      w.glueLeft === true &&
      !w.isParagraphStart &&
      prevWord !== undefined &&
      !prevWord.isImage &&
      !prevWord.isDivider &&
      prevWord.text.endsWith('-');

    if (isHyphenContinuation) {
      prev.end = i;
    } else {
      units.push({ start: i, end: i });
    }
  }

  if (leadingPunctStart !== null) {
    units.push({ start: leadingPunctStart, end: clampedEnd - 1 });
  }

  return units;
}

/**
 * Splits each visual line into natural 2–3 word phrase chunks while respecting
 * sentence, paragraph, and image/divider boundaries. Balances 4-word runs as
 * 2+2 instead of 3+1 to avoid awkward single-word orphans. Punctuation-only
 * tokens (ellipses, dashes, lone quotes) and hyphenated continuations stay
 * attached to their neighboring word and do not consume the phrase word budget.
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
        if (!next || next.isImage || next.isDivider || next.isParagraphStart) {
          break;
        }
        if (next.isSentenceStart && !isPunctuationOnlyToken(next) && !isEllipsisOrDotToken(words[runEnd])) {
          break;
        }
        runEnd += 1;
      }

      const units = buildWordTraceUnits(words, i, runEnd + 1);
      let cursor = 0;
      while (cursor < units.length) {
        const remaining = units.length - cursor;
        const size = remaining <= step
          ? remaining
          : remaining === step + 1
            ? Math.ceil(remaining / 2)
            : step;
        chunks.push({ start: units[cursor].start, end: units[cursor + size - 1].end });
        cursor += size;
      }

      i = runEnd + 1;
    }
  }

  return chunks;
}

export interface TracePaceSample {
  words: number;
  activeMs: number;
}

export interface TracePaceState {
  samples: TracePaceSample[];
  lastStepTime: number | null;
  wpm: number | null;
}

export const EMPTY_TRACE_PACE_STATE: TracePaceState = {
  samples: [],
  lastStepTime: null,
  wpm: null,
};

/**
 * Updates an active-time rolling WPM window for Trace mode:
 * - Excludes finger-reposition air-time (`isRepositionAnchor = true`) while
 *   keeping the existing rolling window & WPM continuous.
 * - Rejects large page/paragraph jumps (`dWords > maxStepWords`) so jumping
 *   around the page never spikes WPM to unrealistic values.
 * - Requires at least `minWindowMs` (1.5s) and `minWords` (5) of active reading
 *   before displaying a reading speed so short bursts don't spike.
 */
export function recordTracePaceStep(
  state: TracePaceState,
  now: number,
  dWords: number,
  options: {
    isRepositionAnchor?: boolean;
    maxGapMs?: number;
    maxActiveWindowMs?: number;
    minWindowMs?: number;
    minWords?: number;
    maxStepWords?: number;
  } = {}
): TracePaceState {
  const {
    isRepositionAnchor = false,
    maxGapMs = 8000,
    maxActiveWindowMs = 10000,
    minWindowMs = 1500,
    minWords = 5,
    maxStepWords = 25,
  } = options;

  if (dWords < 0) {
    return EMPTY_TRACE_PACE_STATE;
  }
  if (dWords === 0 || dWords > maxStepWords) {
    // Seek/jump: re-anchor timestamp without polluting or wiping the pace window.
    return { ...state, lastStepTime: now };
  }

  if (state.lastStepTime === null) {
    return { samples: [], lastStepTime: now, wpm: null };
  }

  const dtMs = now - state.lastStepTime;
  if (dtMs > maxGapMs) {
    // Real reading pause: start a fresh stretch anchored here.
    return { samples: [], lastStepTime: now, wpm: null };
  }

  if (isRepositionAnchor) {
    // First movement after lifting & repositioning the finger: skip the air-time
    // gap in the denominator while keeping prior samples and displayed WPM intact.
    return { ...state, lastStepTime: now };
  }

  if (dtMs <= 0) {
    return state;
  }

  // Reject sudden multi-word jumps/flicks (> 1200 WPM instantaneous) as seeks.
  if (dWords > 1 && (dWords / dtMs) * 60000 > 1200) {
    return { ...state, lastStepTime: now };
  }

  const nextSamples = [...state.samples, { words: dWords, activeMs: dtMs }];
  let totalActiveMs = 0;
  let totalWords = 0;
  for (const s of nextSamples) {
    totalActiveMs += s.activeMs;
    totalWords += s.words;
  }

  // Trim oldest samples once we exceed maxActiveWindowMs (keeping at least 1).
  let trimIdx = 0;
  while (trimIdx < nextSamples.length - 1 && totalActiveMs - nextSamples[trimIdx].activeMs >= maxActiveWindowMs) {
    totalActiveMs -= nextSamples[trimIdx].activeMs;
    totalWords -= nextSamples[trimIdx].words;
    trimIdx += 1;
  }
  const trimmed = trimIdx > 0 ? nextSamples.slice(trimIdx) : nextSamples;

  if (totalActiveMs < minWindowMs || totalWords < minWords) {
    return { samples: trimmed, lastStepTime: now, wpm: state.wpm };
  }

  const rawWpm = (totalWords / totalActiveMs) * 60000;
  const clamped = Math.min(1000, Math.max(40, rawWpm));
  const rounded = Math.round(clamped / 10) * 10;
  return { samples: trimmed, lastStepTime: now, wpm: rounded };
}

