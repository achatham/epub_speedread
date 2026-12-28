import { useRef, useState, useEffect, useLayoutEffect, useCallback, useMemo } from 'react';
import { ChevronLeft, ChevronRight, FoldHorizontal, Pause, Play, RotateCcw, UnfoldHorizontal } from 'lucide-react';

import { ReaderMenu } from './ReaderMenu';
import { TraceThumbRail } from './TraceThumbRail';
import { MAX_PAGINATED_MARGIN, MIN_PAGINATED_MARGIN } from '../constants';
import { splitWord } from '../utils/orp';
import type { WordData } from '../utils/text-processing';
import { useReaderLayout } from '../hooks/useReaderLayout';
import { getParagraphStyles, LIST_MARKER_WIDTH_EM, QUOTE_INDENT_EM, type ParagraphStyle } from '../utils/word-style';
import type { GenericFamily } from '../utils/epub-css';
import { type Theme, type FontFamily } from '../stores/useSettingsStore';
import type { NavigationType } from '../utils/navigation';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useReaderStore } from '../stores/useReaderStore';
import {
  buildPhraseChunks,
  buildWordTraceUnits,
  findVisualLineIndex,
  findWordIndexAtPoint,
  getRsvpContextWindow,
  getSentenceBounds,
  measurePageGeometry,
  type SentenceBounds,
  type VisualLine,
  type WordRect,
} from '../utils/reading-modes';

interface PaginatedReaderViewProps {
  onCloseBook: () => void;
  navigate: (type: NavigationType) => void;
  onReadChapter: () => void;
  handleSetIsPlaying: (playing: boolean) => void;
  upcomingChapterTitle?: string;
}

const FONT_FAMILY_CSS: Record<FontFamily, string> = {
  system: 'ui-sans-serif, system-ui, sans-serif',
  serif: '"Georgia", "Times New Roman", serif',
  mono: 'ui-monospace, "Courier New", monospace',
  opendyslexic: 'OpenDyslexic, sans-serif',
  atkinson: 'AtkinsonHyperlegible, sans-serif',
};

/** How much one press of the margin buttons moves the page edge, in px. */
const MARGIN_STEP = 8;

/** Width of the tap-to-turn-page strip down each side of the page. */
const EDGE_TAP_WIDTH = 'clamp(56px, 14%, 140px)';

/** How far a drag must travel horizontally before it counts as a page swipe. */
const SWIPE_THRESHOLD_PX = 50;

/** How long a press on a word must be held to pick it as the place to read from. */
const LONG_PRESS_MS = 450;
/** A finger that wanders further than this is dragging, not pressing. */
const LONG_PRESS_SLOP_PX = 10;

/**
 * A book that switches font family mid-page is marking something — in Children
 * of Strife, `span.special` sets one character's speech in sans-serif so you
 * can tell who is talking. The reader picks its own base family, so preserve
 * the contrast rather than the book's literal font.
 */
function faceFamilies(base: FontFamily): Record<GenericFamily, string> {
  const contrast = base === 'serif' ? FONT_FAMILY_CSS.system : FONT_FAMILY_CSS.serif;
  return { mono: FONT_FAMILY_CSS.mono, sans: contrast, serif: contrast };
}

export function PaginatedReaderView({
  onCloseBook,
  navigate,
  onReadChapter,
  handleSetIsPlaying,
  upcomingChapterTitle,
}: PaginatedReaderViewProps) {
  const { 
    words, currentIndex, realEndIndex, furthestIndex, 
    setCurrentIndex, sections, bookTitle, 
    isPlaying, isHoldPaused, setIsHoldPaused, isChapterBreak,
    pickedIndex, setPickedIndex, setPageLines
  } = useReaderStore();
  const {
    theme, fontFamily, paginatedFontSize: fontSize, paginatedMargin: margin,
    readingMode, pacerUnit, traceRailSide, traceLayout, rsvpSettings,
    setPaginatedFontSize: onFontSizeChange, setPaginatedMargin: onMarginChange,
    setTraceRailSide,
  } = useSettingsStore();

  const isSpotlightMode = readingMode === 'spotlight';
  const isTraceMode = readingMode === 'trace';
  const isCenterScrollMode = isTraceMode && !isPlaying && traceLayout === 'scroll';
  const isRsvpPlaying = isPlaying && !isSpotlightMode;
  const isSpotlightPlaying = isPlaying && isSpotlightMode;
  const isLineMode = pacerUnit === 'line' && (isSpotlightMode || isTraceMode);
  const isPhraseMode = pacerUnit === 'phrase' && (isSpotlightMode || isTraceMode);

  const pressStartTimeRef = useRef<number | null>(null);
  const pressStartXRef = useRef<number | null>(null);
  const pressStartYRef = useRef<number | null>(null);
  const didPlaybackSwipeRef = useRef<boolean>(false);
  const lastPauseTimeRef = useRef<number>(0);
  const swipeStartXRef = useRef<number | null>(null);
  const swipeStartYRef = useRef<number | null>(null);
  const isSwipingRef = useRef<boolean>(false);
  const isTracingDirectRef = useRef<boolean>(false);
  const longPressRef = useRef<{ timer: number; x: number; y: number } | null>(null);

  const effectiveTotalWords = words.length;

  const readingAreaRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const scrollBeforeRef = useRef<HTMLDivElement>(null);
  const scrollAfterRef = useRef<HTMLDivElement>(null);
  const prevScrollRenderStartRef = useRef<number | null>(null);
  const prevScrollDimsRef = useRef<{ w: number; h: number } | null>(null);
  
  const [areaDims, setAreaDims] = useState<{ w: number; h: number } | null>(null);
  const [visualLines, setVisualLines] = useState<VisualLine[]>([]);
  const [wordRects, setWordRects] = useState<Map<number, WordRect>>(() => new Map());
  const pacerPillRef = useRef<HTMLDivElement>(null);
  const pacerPillLayerRef = useRef<HTMLDivElement>(null);
  const prevPillTopRef = useRef<number | null>(null);
  const activeDomNodesRef = useRef<Element[]>([]);
  const activeRangeDomNodesRef = useRef<{ nodes: Element[]; dimClass: string }>({ nodes: [], dimClass: '' });
  const [jumpNotice, setJumpNotice] = useState<string | null>(null);
  const jumpNoticeTimerRef = useRef<number | null>(null);
  const [traceRailStatus, setTraceRailStatus] = useState<string | null>(null);

  const showJumpNotice = useCallback((message: string) => {
    setJumpNotice(message);
    if (jumpNoticeTimerRef.current) clearTimeout(jumpNoticeTimerRef.current);
    jumpNoticeTimerRef.current = window.setTimeout(() => setJumpNotice(null), 700);
  }, []);

  useEffect(() => () => {
    if (jumpNoticeTimerRef.current) clearTimeout(jumpNoticeTimerRef.current);
  }, []);

  // The pause target freezes RSVP/Spotlight where it stands rather than ending
  // playback: the word stays on screen and resuming carries on from it, where
  // stopping would drop back to the page view and rewind to the start of the
  // sentence. A press doesn't freeze mid-sentence, though — it arms a pending
  // pause that lands once the displayed word is the sentence's last, so the
  // reader isn't left hanging on half a thought.
  const [isTargetPaused, setIsTargetPaused] = useState(false);
  const [isPausePending, setIsPausePending] = useState(false);
  useEffect(() => {
    if (!isPlaying) {
      setIsTargetPaused(false);
      setIsPausePending(false);
    }
  }, [isPlaying]);

  const setTargetPaused = useCallback((paused: boolean) => {
    setIsPausePending(false);
    setIsTargetPaused(paused);
    setIsHoldPaused(paused);
  }, [setIsHoldPaused]);

  const atSentenceEnd = currentIndex >= words.length - 1
    || words[currentIndex + 1]?.isSentenceStart === true;

  const togglePauseTarget = useCallback(() => {
    if (isTargetPaused || isPausePending) {
      // A second press while pending cancels the pause instead of queueing it.
      setTargetPaused(false);
    } else if (atSentenceEnd) {
      setTargetPaused(true);
    } else {
      setIsPausePending(true);
    }
  }, [isTargetPaused, isPausePending, atSentenceEnd, setTargetPaused]);

  useEffect(() => {
    if (isPausePending && atSentenceEnd) setTargetPaused(true);
  }, [isPausePending, atSentenceEnd, setTargetPaused]);

  // Track reading area dimensions
  useEffect(() => {
    if (!readingAreaRef.current) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        // Aggressive sub-pixel rounding to prevent bounce loops
        const w = Math.round(entry.contentRect.width / 10) * 10;
        const h = Math.round(entry.contentRect.height / 10) * 10;
        setAreaDims(prev => {
          if (prev && prev.w === w && prev.h === h) return prev;
          return { w, h };
        });
      }
    });
    observer.observe(readingAreaRef.current);
    return () => observer.disconnect();
  }, []);

  const fontFamilyStr = FONT_FAMILY_CSS[fontFamily];
  const lineHeight = Math.round(fontSize * 1.5);

  const isCompactScreen = (areaDims?.w ?? (typeof window !== 'undefined' ? window.innerWidth : 800)) < 640;
  const isShortLandscape = typeof window !== 'undefined'
    ? (areaDims?.h ?? window.innerHeight) <= 360 || window.innerHeight <= 500
    : false;
  const innerPaddingTop = isShortLandscape ? 12 : 32;
  const traceRailClearance = isCompactScreen || isShortLandscape ? 52 : 68;
  const effectivePaddingLeft = isTraceMode && traceRailSide === 'left' ? Math.max(margin, traceRailClearance) : margin;
  const effectivePaddingRight = isTraceMode && traceRailSide === 'right' ? Math.max(margin, traceRailClearance) : margin;

  const {
    renderStart,
    renderEnd,
    pageEnd: pageEndIndex,
    isMeasuring,
    canGoPrev,
    navigateNextPage,
    navigatePrevPage,
    invalidateLayout,
  } = useReaderLayout({
    pageRef: innerRef,
    currentIndex,
    isPlaying,
    keepPageVisible: isSpotlightMode,
    words,
    sections,
    areaDims,
    horizontalPadding: Math.max(effectivePaddingLeft, effectivePaddingRight),
    fontSize,
    fontFamilyStr,
    lineHeight,
    setCurrentIndex,
  });

  // Single-pass DOM geometry measurement on the settled page: caches both visual
  // lines and exact per-word glyph rects so Spotlight & Trace glide at 60–120fps
  // with zero per-word DOM reads or full-page React re-renders.
  useLayoutEffect(() => {
    if (isRsvpPlaying || isMeasuring || (!isSpotlightMode && !isTraceMode)) {
      if (!isSpotlightMode && !isTraceMode) {
        setVisualLines([]);
        setWordRects(new Map());
        setPageLines([]);
      }
      return;
    }
    const inner = innerRef.current;
    if (!inner) return;
    const { lines, wordRects: measuredRects } = measurePageGeometry(inner);
    setVisualLines(lines);
    setWordRects(measuredRects);
    setPageLines(lines.map(l => ({ start: l.start, end: l.end })));
  }, [
    isRsvpPlaying, isMeasuring, isSpotlightMode, isTraceMode,
    renderStart, renderEnd, areaDims, fontSize, fontFamilyStr,
    effectivePaddingLeft, effectivePaddingRight, words, setPageLines,
  ]);

  // Find chapter info early so effects can use it
  let activeChapterIdx = -1;
  for (let i = 0; i < sections.length; i++) {
    if (sections[i].startIndex <= currentIndex) activeChapterIdx = i;
    else break;
  }
  const chapterLabel = sections[activeChapterIdx]?.label || '';
  const chapterStart = sections[activeChapterIdx]?.startIndex || 0;
  const nextChapterStart = sections[activeChapterIdx + 1]?.startIndex || words.length;

  // Progress
  const bookProgress = effectiveTotalWords > 0
    ? Math.min(100, (currentIndex / effectiveTotalWords) * 100)
    : 0;

  const chapterLength = nextChapterStart - chapterStart;
  const chapterProgress = chapterLength > 0
    ? Math.min(100, ((currentIndex - chapterStart) / chapterLength) * 100)
    : 0;

  const pageWords = useMemo(
    () => words.slice(renderStart, renderEnd),
    [words, renderStart, renderEnd],
  );

  const isPacerActive = isSpotlightPlaying || isTraceMode;

  const isWordMode = !isLineMode && !isPhraseMode && (isSpotlightMode || isTraceMode);

  const phraseChunks = useMemo(() => {
    if (!isPhraseMode || visualLines.length === 0) return [];
    return buildPhraseChunks(words, visualLines);
  }, [isPhraseMode, visualLines, words]);

  const wordTraceUnits = useMemo(() => {
    if (!isWordMode) return [];
    return buildWordTraceUnits(words, renderStart, pageEndIndex ?? renderEnd);
  }, [isWordMode, words, renderStart, pageEndIndex, renderEnd]);

  const activeLine = useMemo<VisualLine | null>(() => {
    if (!isLineMode || !isPacerActive || visualLines.length === 0) return null;
    const idx = findVisualLineIndex(visualLines, currentIndex);
    return idx >= 0 ? visualLines[idx] : null;
  }, [isLineMode, isPacerActive, visualLines, currentIndex]);

  const activePhrase = useMemo<SentenceBounds | null>(() => {
    if (!isPacerActive) return null;
    const chunks = isPhraseMode ? phraseChunks : isWordMode ? wordTraceUnits : null;
    if (!chunks || chunks.length === 0) return null;
    const idx = findVisualLineIndex(chunks, currentIndex);
    return idx >= 0 ? chunks[idx] : null;
  }, [isPhraseMode, isWordMode, isPacerActive, phraseChunks, wordTraceUnits, currentIndex]);

  const activeSpotlightBounds = useMemo<SentenceBounds | undefined>(() => {
    if (!isPacerActive) return undefined;
    if (activeLine) return { start: activeLine.start, end: activeLine.end };
    return getSentenceBounds(words, currentIndex);
  }, [isPacerActive, activeLine, words, currentIndex]);

  // O(1) rect lookup for the GPU-composited Word / Phrase gliding highlight pill.
  const activePillRect = useMemo<(WordRect & { start: number; end: number }) | null>(() => {
    if (!isPacerActive || isLineMode || wordRects.size === 0) return null;
    if (activePhrase) {
      let top = Infinity;
      let bottom = -Infinity;
      let left = Infinity;
      let right = -Infinity;
      let found = false;
      for (let i = activePhrase.start; i <= activePhrase.end; i++) {
        const r = wordRects.get(i);
        if (!r) continue;
        found = true;
        top = Math.min(top, r.top);
        bottom = Math.max(bottom, r.bottom);
        left = Math.min(left, r.left);
        right = Math.max(right, r.right);
      }
      return found ? { top, bottom, left, right, start: activePhrase.start, end: activePhrase.end } : null;
    }
    const r = wordRects.get(currentIndex);
    return r ? { ...r, start: currentIndex, end: currentIndex } : null;
  }, [isPacerActive, isLineMode, wordRects, activePhrase, currentIndex]);

  // Vertical offset (px) that keeps the active word/phrase/line parked at the
  // vertical center of the reading viewport when Center Scroll is enabled.
  const centerScrollOffsetY = useMemo(() => {
    if (!isCenterScrollMode) return 0;
    const viewportH = areaDims?.h || 0;
    if (viewportH <= 0) return 0;
    if (activeLine) {
      return Math.round(viewportH / 2 - (activeLine.top + activeLine.bottom) / 2);
    }
    if (activePillRect) {
      return Math.round(viewportH / 2 - (activePillRect.top + activePillRect.bottom) / 2);
    }
    return 0;
  }, [isCenterScrollMode, areaDims?.h, activeLine, activePillRect]);

  // Glide the single GPU-composited pill smoothly across words on the same line,
  // and snap cleanly (no diagonal streak) when wrapping to a new visual line.
  // Vertical Center Scroll offset is applied on the outer pacerPillLayerRef so
  // the pill stays pixel-locked to the text while it scrolls.
  useLayoutEffect(() => {
    const el = pacerPillRef.current;
    if (!el || !activePillRect) {
      prevPillTopRef.current = null;
      return;
    }
    if (isCenterScrollMode) {
      const isGeometryCurrent = currentIndex >= activePillRect.start && currentIndex <= activePillRect.end;
      if (isMeasuring || !isGeometryCurrent) {
        return;
      }
    }
    const x = Math.max(0, activePillRect.left - 3);
    const y = activePillRect.top - 2;
    const w = Math.max(8, activePillRect.right - activePillRect.left + 6);
    const h = Math.max(16, activePillRect.bottom - activePillRect.top + 4);
    const sameLine = prevPillTopRef.current !== null && Math.abs(activePillRect.top - prevPillTopRef.current) <= 8;

    el.style.transition = sameLine
      ? 'transform 75ms cubic-bezier(0.22, 1, 0.36, 1), width 75ms cubic-bezier(0.22, 1, 0.36, 1), height 75ms ease-out'
      : 'none';
    el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    el.style.width = `${w}px`;
    el.style.height = `${h}px`;
    prevPillTopRef.current = activePillRect.top;
  }, [activePillRect, isCenterScrollMode, isMeasuring, currentIndex]);

  const spotlightStyle: 'spotlight' | 'trace' | undefined = isSpotlightPlaying
    ? 'spotlight'
    : isTraceMode
      ? 'trace'
      : undefined;
  const staticHighlightIndex = isPacerActive ? undefined : currentIndex;
  const staticHighlightPicked = !isPacerActive && pickedIndex === currentIndex;
  const maxImageHeight = areaDims ? Math.max(120, areaDims.h - 160) : undefined;
  const isLineHighlightActive = activeLine !== null;
  const activeDimClass = spotlightStyle === 'spotlight'
    ? 'opacity-35'
    : spotlightStyle === 'trace'
      ? 'opacity-45'
      : '';

  // Sync data-active-word / data-active-phrase attributes in O(1) on just the
  // 1–3 active spans so moving word-by-word never re-renders the whole page.
  useLayoutEffect(() => {
    for (const node of activeDomNodesRef.current) {
      node.removeAttribute('data-active-word');
      node.removeAttribute('data-active-phrase');
    }
    activeDomNodesRef.current = [];
    if (!isPacerActive || isRsvpPlaying) return;
    const inner = innerRef.current;
    if (!inner) return;

    const touched: Element[] = [];
    const activeWordEl = inner.querySelector(`[data-word-idx="${currentIndex}"]`);
    if (activeWordEl) {
      activeWordEl.setAttribute('data-active-word', 'true');
      touched.push(activeWordEl);
    }
    if (activePhrase) {
      for (let i = activePhrase.start; i <= activePhrase.end; i++) {
        const el = i === currentIndex ? activeWordEl : inner.querySelector(`[data-word-idx="${i}"]`);
        if (el) {
          el.setAttribute('data-active-phrase', 'true');
          if (el !== activeWordEl) touched.push(el);
        }
      }
    }
    activeDomNodesRef.current = touched;
  }, [isPacerActive, isRsvpPlaying, currentIndex, activePhrase, renderStart, renderEnd, visualLines, activeSpotlightBounds]);

  // Sync active sentence / line dim state in O(1) on just the affected spans so
  // crossing a sentence boundary (every 1–2 phrases in fast dialogue) never
  // forces React to reconcile the entire page of hundreds of word spans.
  useLayoutEffect(() => {
    const prev = activeRangeDomNodesRef.current;
    if (prev.nodes.length > 0) {
      for (const node of prev.nodes) {
        if (prev.dimClass) node.classList.add(prev.dimClass);
        node.removeAttribute('data-active-line');
      }
    }
    activeRangeDomNodesRef.current = { nodes: [], dimClass: activeDimClass };

    if (!isPacerActive || isRsvpPlaying || !activeSpotlightBounds) return;
    const inner = innerRef.current;
    if (!inner) return;

    const start = Math.max(renderStart, activeSpotlightBounds.start);
    const end = Math.min(renderEnd - 1, activeSpotlightBounds.end);
    const touched: Element[] = [];
    for (let i = start; i <= end; i++) {
      const el = inner.querySelector(`[data-word-idx="${i}"]`);
      if (!el) continue;
      if (activeDimClass) el.classList.remove(activeDimClass);
      if (isLineHighlightActive) el.setAttribute('data-active-line', 'true');
      touched.push(el);
    }
    activeRangeDomNodesRef.current = { nodes: touched, dimClass: activeDimClass };
  }, [isPacerActive, isRsvpPlaying, activeSpotlightBounds, activeDimClass, isLineHighlightActive, renderStart, renderEnd]);

  // Memoize rendered page paragraphs so advancing word-by-word, phrase-by-phrase,
  // or sentence-by-sentence in Spotlight/Trace does zero React span reconciliation.
  const renderedPageContent = useMemo(
    () => renderPageWords(pageWords, {
      theme,
      faces: faceFamilies(fontFamily),
      highlightIndex: staticHighlightIndex,
      isHighlightPicked: staticHighlightPicked,
      // When pacer is active, use fixed off-sentence bounds so all spans start
      // dimmed and the O(1) layout effect above un-dims only the active range.
      spotlightBounds: isPacerActive ? { start: -1, end: -1 } : undefined,
      spotlightStyle,
      isLineHighlight: isLineHighlightActive,
      maxImageHeight,
      onImageLoad: invalidateLayout,
    }, renderStart),
    [
      pageWords, theme, fontFamily, staticHighlightIndex, staticHighlightPicked,
      isPacerActive, spotlightStyle, isLineHighlightActive,
      maxImageHeight, invalidateLayout, renderStart,
    ],
  );

  // In Center Scroll mode, fill the upper half of the viewport with preceding
  // words from the current chapter so the top of a page never sits below blank space.
  // Use fixed off-sentence spotlightBounds so crossing a sentence boundary never
  // re-renders ~480 off-page React word spans.
  const SCROLL_CONTEXT_BEFORE_WORDS = 240;
  const scrollBeforeStart = isCenterScrollMode
    ? Math.max(chapterStart, renderStart - SCROLL_CONTEXT_BEFORE_WORDS)
    : renderStart;
  const renderedScrollBeforeContent = useMemo(() => {
    if (!isCenterScrollMode || scrollBeforeStart >= renderStart) return null;
    return renderPageWords(words.slice(scrollBeforeStart, renderStart), {
      theme,
      faces: faceFamilies(fontFamily),
      spotlightBounds: { start: -1, end: -1 },
      spotlightStyle,
      isLineHighlight: isLineHighlightActive,
      maxImageHeight,
    }, scrollBeforeStart);
  }, [
    isCenterScrollMode, scrollBeforeStart, renderStart, words, theme, fontFamily,
    spotlightStyle, isLineHighlightActive, maxImageHeight,
  ]);

  const SCROLL_CONTEXT_AFTER_WORDS = 240;
  const scrollAfterStart = pageEndIndex ?? renderEnd;
  const scrollAfterEnd = isCenterScrollMode
    ? Math.min(nextChapterStart, scrollAfterStart + SCROLL_CONTEXT_AFTER_WORDS)
    : scrollAfterStart;
  const renderedScrollAfterContent = useMemo(() => {
    if (!isCenterScrollMode || scrollAfterEnd <= scrollAfterStart) return null;
    return renderPageWords(words.slice(scrollAfterStart, scrollAfterEnd), {
      theme,
      faces: faceFamilies(fontFamily),
      spotlightBounds: { start: -1, end: -1 },
      spotlightStyle,
      isLineHighlight: isLineHighlightActive,
      maxImageHeight,
    }, scrollAfterStart);
  }, [
    isCenterScrollMode, scrollAfterStart, scrollAfterEnd, words, theme, fontFamily,
    spotlightStyle, isLineHighlightActive, maxImageHeight,
  ]);

  const lastVisualLineBottom = visualLines.length > 0 ? visualLines[visualLines.length - 1].bottom : 0;

  // Apply Center Scroll transforms together with zero transition on page-turn
  // or resize/rotation frames so layers snap cleanly instead of overlapping or
  // animating through a stale offset=0 frame while isMeasuring is true.
  // scrollBefore uses CSS translateY(-100%) so its bottom edge always stays
  // flush with inner's top text edge using live layout height (zero reflows).
  useLayoutEffect(() => {
    if (!isCenterScrollMode) {
      prevScrollRenderStartRef.current = null;
      prevScrollDimsRef.current = null;
      return;
    }
    // Wait until the new page's measured geometry actually contains currentIndex
    // (findVisualLineIndex clamps out-of-range indices to the old page's last chunk).
    const isGeometryCurrent = isLineMode
      ? activeLine !== null && currentIndex >= activeLine.start && currentIndex <= activeLine.end
      : activePillRect !== null && currentIndex >= activePillRect.start && currentIndex <= activePillRect.end;
    if (isMeasuring || !isGeometryCurrent) {
      return;
    }
    const isPageTurn = prevScrollRenderStartRef.current !== null && prevScrollRenderStartRef.current !== renderStart;
    const isResize = prevScrollDimsRef.current !== null && areaDims !== null && (
      prevScrollDimsRef.current.w !== areaDims.w || prevScrollDimsRef.current.h !== areaDims.h
    );
    prevScrollRenderStartRef.current = renderStart;
    prevScrollDimsRef.current = areaDims;
    const transition = isPageTurn || isResize ? 'none' : 'transform 140ms ease-out';

    const inner = innerRef.current;
    if (inner) {
      inner.style.transition = transition;
      inner.style.transform = `translate3d(0, ${centerScrollOffsetY}px, 0)`;
    }
    const before = scrollBeforeRef.current;
    if (before && scrollBeforeStart < renderStart) {
      before.style.transition = transition;
      before.style.transform = `translate3d(0, ${Math.round(innerPaddingTop + centerScrollOffsetY)}px, 0) translateY(-100%)`;
    }
    const after = scrollAfterRef.current;
    if (after && scrollAfterEnd > scrollAfterStart && lastVisualLineBottom > 0) {
      after.style.transition = transition;
      after.style.transform = `translate3d(0, ${Math.round(lastVisualLineBottom + centerScrollOffsetY)}px, 0)`;
    }
    const pillLayer = pacerPillLayerRef.current;
    if (pillLayer) {
      pillLayer.style.transition = transition;
      pillLayer.style.transform = `translate3d(0, ${centerScrollOffsetY}px, 0)`;
    }
  }, [
    isCenterScrollMode, isMeasuring, isLineMode, currentIndex, activeLine, activePillRect,
    renderStart, areaDims, innerPaddingTop, centerScrollOffsetY,
    scrollBeforeStart, scrollAfterStart, scrollAfterEnd, lastVisualLineBottom,
  ]);

  const traceStepUnits = useMemo(
    () => (isLineMode ? visualLines : isPhraseMode ? phraseChunks : wordTraceUnits),
    [isLineMode, isPhraseMode, visualLines, phraseChunks, wordTraceUnits],
  );

  const canGoNextPage = !(pageEndIndex !== null && pageEndIndex >= words.length);
  const pageWordEnd = pageEndIndex ?? renderEnd;

  const stepTraceForward = useCallback(() => {
    if (traceStepUnits.length > 0) {
      const idx = findVisualLineIndex(traceStepUnits, currentIndex);
      if (idx >= 0 && idx < traceStepUnits.length - 1) {
        setCurrentIndex(traceStepUnits[idx + 1].start);
        setPickedIndex(null);
      } else if (canGoNextPage) {
        navigateNextPage();
      }
      return;
    }
    const lastOnPage = Math.max(renderStart, pageWordEnd - 1);
    if (currentIndex < lastOnPage) {
      setCurrentIndex(Math.min(lastOnPage, currentIndex + 1));
      setPickedIndex(null);
    } else if (canGoNextPage) {
      navigateNextPage();
    }
  }, [traceStepUnits, currentIndex, renderStart, pageWordEnd, canGoNextPage, setCurrentIndex, setPickedIndex, navigateNextPage]);

  const stepTraceBackward = useCallback(() => {
    if (traceStepUnits.length > 0) {
      const idx = findVisualLineIndex(traceStepUnits, currentIndex);
      if (idx > 0) {
        setCurrentIndex(traceStepUnits[idx - 1].start);
        setPickedIndex(null);
      } else if (canGoPrev) {
        navigatePrevPage();
      }
      return;
    }
    if (currentIndex > renderStart) {
      setCurrentIndex(Math.max(renderStart, currentIndex - 1));
      setPickedIndex(null);
    } else if (canGoPrev) {
      navigatePrevPage();
    }
  }, [traceStepUnits, currentIndex, renderStart, canGoPrev, setCurrentIndex, setPickedIndex, navigatePrevPage]);

  const rsvpPeekContext = useMemo(() => {
    if (!isRsvpPlaying || (!isHoldPaused && !isTargetPaused) || isChapterBreak || words[currentIndex]?.isImage) {
      return null;
    }
    return getRsvpContextWindow(words, currentIndex, sections, rsvpSettings.previewWordCount);
  }, [isRsvpPlaying, isHoldPaused, isTargetPaused, isChapterBreak, words, currentIndex, sections, rsvpSettings.previewWordCount]);

  // Keyboard navigation
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      // While RSVP/Spotlight is running the page keys have nothing to turn, so
      // space pauses in place, arrows step by sentence, and escape returns to
      // the static page view.
      if (isPlaying) {
        if (e.key === ' ') {
          e.preventDefault();
          togglePauseTarget();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          lastPauseTimeRef.current = Date.now();
          handleSetIsPlaying(false);
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          navigate('prev-sentence');
          showJumpNotice('← Previous sentence');
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          navigate('next-sentence');
          showJumpNotice('Next sentence →');
        }
        return;
      }
      if (isTraceMode) {
        if (e.key === ' ' || e.key === 'ArrowDown') {
          e.preventDefault();
          stepTraceForward();
          return;
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          stepTraceBackward();
          return;
        }
      }
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
        e.preventDefault();
        navigateNextPage();
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        navigatePrevPage();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [navigateNextPage, navigatePrevPage, isPlaying, isTraceMode, handleSetIsPlaying, togglePauseTarget, navigate, showJumpNotice, stepTraceForward, stepTraceBackward]);

  // Theme-derived classes
  const mainBg = theme === 'bedtime' ? 'bg-black' : 'bg-white dark:bg-zinc-900';
  const mainText = theme === 'bedtime' ? 'text-stone-400' : 'text-zinc-900 dark:text-zinc-100';
  const borderColor = theme === 'bedtime' ? 'border-zinc-900' : 'border-zinc-200 dark:border-zinc-800';
  const mutedText = theme === 'bedtime' ? 'text-stone-600' : 'text-zinc-400 dark:text-zinc-500';
  const itemHover = theme === 'bedtime' ? 'hover:bg-zinc-900' : 'hover:bg-zinc-100 dark:hover:bg-zinc-800';
  const pauseTargetClass = theme === 'bedtime'
    ? 'bg-black border-zinc-900 text-stone-700'
    : 'bg-zinc-900/5 border-zinc-900/15 text-zinc-900/50 dark:bg-white/10 dark:border-white/20 dark:text-white/60';
  const pausedTargetClass = theme === 'bedtime'
    ? 'bg-zinc-900 border-zinc-800 text-amber-700'
    : 'bg-zinc-900/10 border-zinc-900/30 text-zinc-900/80 dark:bg-white/20 dark:border-white/30 dark:text-white';

  const handlePointerDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    // Capture the pointer so the matching up/cancel reliably fires on this
    // element even if the finger drifts. Combined with touch-action:none on the
    // overlay, this stops the browser from claiming the gesture (and firing a
    // spurious pointercancel that would resume playback mid-hold).
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* not supported */ }
    pressStartTimeRef.current = Date.now();
    pressStartXRef.current = e.clientX;
    pressStartYRef.current = e.clientY;
    didPlaybackSwipeRef.current = false;
    setIsHoldPaused(true);
  };

  const handlePlaybackPointerMove = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (pressStartXRef.current === null || pressStartYRef.current === null || didPlaybackSwipeRef.current) return;
    const deltaX = e.clientX - pressStartXRef.current;
    const deltaY = e.clientY - pressStartYRef.current;
    if (Math.abs(deltaX) > SWIPE_THRESHOLD_PX && Math.abs(deltaX) > Math.abs(deltaY)) {
      didPlaybackSwipeRef.current = true;
      if (deltaX < 0) {
        navigate('prev-sentence');
        showJumpNotice('← Previous sentence');
      } else {
        navigate('next-sentence');
        showJumpNotice('Next sentence →');
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (pressStartTimeRef.current === null) return;
    const duration = Date.now() - pressStartTimeRef.current;
    const wasSwipe = didPlaybackSwipeRef.current;
    pressStartTimeRef.current = null;
    pressStartXRef.current = null;
    pressStartYRef.current = null;
    didPlaybackSwipeRef.current = false;

    if (wasSwipe) {
      setIsHoldPaused(isTargetPaused);
      return;
    }

    if (duration < 300) {
      if (isPlaying) {
        handleSetIsPlaying(false);
        lastPauseTimeRef.current = Date.now();
      }
      setIsHoldPaused(false);
    } else {
      // A hold that ends while the pause target is engaged stays paused.
      setIsHoldPaused(isTargetPaused);
    }
  };

  const handlePointerCancel = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (pressStartTimeRef.current !== null) {
      pressStartTimeRef.current = null;
      pressStartXRef.current = null;
      pressStartYRef.current = null;
      didPlaybackSwipeRef.current = false;
      setIsHoldPaused(isTargetPaused);
    }
  };

  const cancelLongPress = useCallback(() => {
    if (longPressRef.current) clearTimeout(longPressRef.current.timer);
    longPressRef.current = null;
  }, []);
  useEffect(() => cancelLongPress, [cancelLongPress, isPlaying]);

  /**
   * Long-pressing a word makes it the reading position, so the next tap starts
   * RSVP from exactly there. The word is found by geometry rather than from
   * the event target: the edge tap strips lie over the text, and a finger
   * usually lands in the gap between two lines rather than on the glyphs.
   */
  const pickWordAt = (x: number, y: number) => {
    longPressRef.current = null;
    const spans = innerRef.current?.querySelectorAll('[data-word-idx]') ?? [];
    const picked = findWordIndexAtPoint(spans, x, y, lineHeight);
    if (picked < 0) return;

    setCurrentIndex(picked);
    setPickedIndex(picked);
    // The press is spent: lifting the finger must not swipe or start playback.
    swipeStartXRef.current = null;
    swipeStartYRef.current = null;
    isSwipingRef.current = true;
    navigator.vibrate?.(15);
  };

  /**
   * Direct finger/stylus tracing on the page text in Trace mode. On touch
   * screens we offset upward by nearly one line so the fingertip glides under
   * the line of text without occluding the highlighted word.
   */
  const traceWordAt = (x: number, y: number, pointerType: string) => {
    const spans = innerRef.current?.querySelectorAll('[data-word-idx]') ?? [];
    const touchOffset = isLineMode
      ? 0
      : isPhraseMode
        ? Math.round(lineHeight * 0.65)
        : Math.round(lineHeight * 0.95);
    const targetY = pointerType === 'touch' ? y - touchOffset : y;
    const picked = findWordIndexAtPoint(spans, x, targetY, lineHeight * 1.6, 2.2);
    if (picked < 0) return;
    if ((isLineMode || isPhraseMode) && traceStepUnits.length > 0) {
      const unitIdx = findVisualLineIndex(traceStepUnits, picked);
      if (unitIdx >= 0) {
        setCurrentIndex(traceStepUnits[unitIdx].start);
        setPickedIndex(null);
        return;
      }
    }
    setCurrentIndex(picked);
    setPickedIndex(null);
  };

  const handlePaginatedPointerDown = (e: React.PointerEvent) => {
    if (isPlaying) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    if (isTraceMode) {
      cancelLongPress();
      isTracingDirectRef.current = true;
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* not supported */ }
      traceWordAt(e.clientX, e.clientY, e.pointerType);
      return;
    }

    swipeStartXRef.current = e.clientX;
    swipeStartYRef.current = e.clientY;
    isSwipingRef.current = false;

    cancelLongPress();
    const { clientX: x, clientY: y } = e;
    longPressRef.current = { x, y, timer: window.setTimeout(() => pickWordAt(x, y), LONG_PRESS_MS) };
  };

  /**
   * Turn the page the moment the drag crosses the threshold instead of waiting
   * for the finger to lift. A phone browser can claim a drag mid-gesture and
   * fire pointercancel in place of pointerup, which silently swallowed every
   * release-based swipe; acting on the move means the gesture has already been
   * honoured by the time anything can cancel it.
   */
  const trySwipe = (clientX: number, clientY: number) => {
    if (isPlaying || isTraceMode || swipeStartXRef.current === null || swipeStartYRef.current === null) return;

    const deltaX = clientX - swipeStartXRef.current;
    const deltaY = clientY - swipeStartYRef.current;
    if (Math.abs(deltaX) <= SWIPE_THRESHOLD_PX || Math.abs(deltaX) <= Math.abs(deltaY)) return;

    // Consume the gesture so the rest of this drag — and the click that trails
    // it — can't turn a second page.
    swipeStartXRef.current = null;
    swipeStartYRef.current = null;
    isSwipingRef.current = true;

    if (deltaX > 0) navigatePrevPage();
    else navigateNextPage();
  };

  const handlePaginatedPointerMove = (e: React.PointerEvent) => {
    if (isTraceMode) {
      if (isTracingDirectRef.current) {
        traceWordAt(e.clientX, e.clientY, e.pointerType);
      }
      return;
    }
    const press = longPressRef.current;
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > LONG_PRESS_SLOP_PX) cancelLongPress();
    trySwipe(e.clientX, e.clientY);
  };

  const handlePaginatedPointerUp = (e: React.PointerEvent) => {
    if (isTraceMode) {
      isTracingDirectRef.current = false;
      return;
    }
    cancelLongPress();
    trySwipe(e.clientX, e.clientY);
    swipeStartXRef.current = null;
    swipeStartYRef.current = null;
  };

  const handlePaginatedPointerCancel = (e: React.PointerEvent) => {
    if (isTraceMode) {
      isTracingDirectRef.current = false;
      return;
    }
    cancelLongPress();
    // Last resort: the browser took the gesture before any move of ours landed.
    trySwipe(e.clientX, e.clientY);
    swipeStartXRef.current = null;
    swipeStartYRef.current = null;
  };

  /**
   * A tap only counts if it isn't the click that trails a swipe or a long
   * press, and isn't the click that trails the press which just paused RSVP. Both would otherwise
   * turn a page (or restart playback) the moment the finger lifts.
   */
  const consumeTap = () => {
    if (isSwipingRef.current) {
      isSwipingRef.current = false;
      return false;
    }
    if (Date.now() - lastPauseTimeRef.current < 400) return false;
    return true;
  };

  const handleEdgeTap = (e: React.MouseEvent, goForward: boolean) => {
    e.stopPropagation();
    if (!consumeTap()) return;
    if (goForward) navigateNextPage();
    else navigatePrevPage();
  };

  const toggleTargetPause = (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    // Act on the press, not the release. The request is either fulfilled at
    // this sentence boundary or kept pending until the next one; a
    // release-based target can lose the event when the finger drifts away.
    togglePauseTarget();
  };

  // RSVP Dynamic Font Size
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const idealFontSize = vh * 0.30;
  const { prefix: benchPrefix, suffix: benchSuffix } = splitWord("transportation");
  const benchLeftDensity = (benchPrefix.length + 0.5) / 0.4;
  const benchRightDensity = (benchSuffix.length + 0.5) / 0.6;
  const benchMaxDensity = Math.max(benchLeftDensity, benchRightDensity);
  const baseFittingFontSize = (vw * 0.9) / (0.6 * benchMaxDensity);
  
  const { prefix, focus, suffix } = splitWord(words[currentIndex]?.text || '');
  const currentLeftDensity = (prefix.length + 0.5) / 0.4;
  const currentRightDensity = (suffix.length + 0.5) / 0.6;
  const currentMaxDensity = Math.max(currentLeftDensity, currentRightDensity);
  
  let targetFontSize = Math.min(idealFontSize, baseFittingFontSize);
  if (currentMaxDensity > benchMaxDensity * 1.15) {
    const currentFittingFontSize = (vw * 0.9) / (0.6 * currentMaxDensity);
    targetFontSize = Math.min(targetFontSize, currentFittingFontSize);
  }
  const currentFontSize = isPlaying ? targetFontSize : 48;

  const rsvpFocusColor = theme === 'bedtime' ? 'text-amber-600' : (theme === 'dark' ? 'text-red-500' : 'text-red-600');
  const rsvpContextClass = theme === 'bedtime' ? 'text-stone-600' : 'opacity-90';
  const guidelinesClass = theme === 'bedtime' ? 'bg-amber-900/30' : 'bg-red-600 dark:bg-red-500 opacity-30';


  if (words.length === 0) {
    return (
      <div className={`flex flex-col items-center justify-center h-dvh ${mainBg} ${mainText}`}>
        <div className="animate-pulse flex flex-col items-center">
          <div className={`h-4 w-48 rounded mb-4 ${theme === 'bedtime' ? 'bg-zinc-800' : 'bg-zinc-200 dark:bg-zinc-800'}`} />
          <div className={`h-4 w-32 rounded ${theme === 'bedtime' ? 'bg-zinc-800' : 'bg-zinc-200 dark:bg-zinc-800'}`} />
        </div>
        <button onClick={onCloseBook} className="mt-8 text-sm opacity-50 hover:opacity-100 underline">Cancel</button>
      </div>
    );
  }

  return (
    <div
      className={`flex flex-col h-dvh transition-colors duration-300 ${mainBg} ${mainText} ${!isPlaying ? 'cursor-pointer' : ''}`}
      style={{ fontFamily: fontFamilyStr }}
      data-testid="paginated-reader"
    >
      {/* ── Header bar ─────────────────────────────────────────── */}
      {!isPlaying && (
        <div className={`flex items-center justify-between gap-2 px-2 sm:px-4 py-2 [@media(max-height:500px)]:py-1 border-b shrink-0 ${borderColor}`}>
          <div className="flex items-center gap-1.5 sm:gap-4 min-w-0">
            <button
              onClick={(e) => {
                e.stopPropagation();
                console.log("[PaginatedReaderView] Library button clicked");
                onCloseBook();
              }}
              className={`flex items-center gap-1 px-1.5 sm:px-2 py-1 rounded-md transition-colors ${itemHover} ${mutedText}`}
              title="Return to Library"
            >
              <ChevronLeft size={18} />
              <span className="hidden sm:inline text-sm font-medium">Library</span>
            </button>

            <span className={`text-xs uppercase tracking-widest font-semibold opacity-40 truncate max-w-[180px] ${(isSpotlightMode || isTraceMode) ? 'hidden sm:inline' : ''}`}>
              {bookTitle}
            </span>
            {chapterLabel && (
              <>
                <span className={`opacity-20 text-xs ${(isSpotlightMode || isTraceMode) ? 'hidden sm:inline' : ''}`}>·</span>
                <span className={`text-xs truncate max-w-[140px] ${mutedText} ${(isSpotlightMode || isTraceMode) ? 'hidden sm:inline' : ''}`}>{chapterLabel}</span>
              </>
            )}
            {(isSpotlightMode || isTraceMode) && (
              <span
                data-testid="active-mode-badge"
                className={`text-[10px] uppercase tracking-wider font-semibold px-1.5 sm:px-2 py-0.5 rounded-full border shrink-0 ${
                  theme === 'bedtime'
                    ? 'border-amber-900/60 text-amber-600 bg-amber-950/30'
                    : 'border-red-500/30 text-red-600 dark:text-red-400 bg-red-500/10'
                }`}
              >
                {isSpotlightMode ? 'Spotlight' : 'Trace'}
                <span className="hidden sm:inline"> · {pacerUnit === 'line' ? 'Line' : pacerUnit === 'phrase' ? 'Phrase' : 'Word'}</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
            <button
              onClick={() => onFontSizeChange(Math.max(12, fontSize - 2))}
              className={`px-1.5 sm:px-2 py-1 text-xs rounded border ${borderColor} ${mutedText} hover:opacity-80 transition-opacity`}
              title="Decrease font size"
            >
              A−
            </button>
            <span className={`text-xs font-mono ${mutedText} w-6 sm:w-8 text-center`}>{fontSize}</span>
            <button
              onClick={() => onFontSizeChange(Math.min(64, fontSize + 2))}
              className={`px-1.5 sm:px-2 py-1 text-xs rounded border ${borderColor} ${mutedText} hover:opacity-80 transition-opacity`}
              title="Increase font size"
            >
              A+
            </button>

            <span className={`w-px h-5 border-l ${borderColor}`} aria-hidden="true" />

            {/* Margins sit next to the type size because they are the same
                decision: how much text you want on a page. */}
            <button
              data-testid="margin-decrease"
              onClick={() => onMarginChange(Math.max(MIN_PAGINATED_MARGIN, margin - MARGIN_STEP))}
              className={`px-1.5 sm:px-2 py-1 rounded border ${borderColor} ${mutedText} hover:opacity-80 transition-opacity`}
              title="Narrower margins"
            >
              <UnfoldHorizontal size={14} />
            </button>
            <span data-testid="margin-value" className={`text-xs font-mono ${mutedText} w-6 sm:w-8 text-center`}>{margin}</span>
            <button
              data-testid="margin-increase"
              onClick={() => onMarginChange(Math.min(MAX_PAGINATED_MARGIN, margin + MARGIN_STEP))}
              className={`px-1.5 sm:px-2 py-1 rounded border ${borderColor} ${mutedText} hover:opacity-80 transition-opacity`}
              title="Wider margins"
            >
              <FoldHorizontal size={14} />
            </button>
          </div>
        </div>
      )}

      {/* ── Reading area ───────────────────────────────────────── */}
      <div
        ref={readingAreaRef}
        className={`flex-1 min-h-0 overflow-hidden border-b ${borderColor} relative
          ${isRsvpPlaying ? 'flex items-center justify-center' : ''}`}
        data-testid="paginated-reading-area"
        data-is-measuring={isMeasuring}
        data-reading-mode={isSpotlightMode ? 'spotlight' : isTraceMode ? 'trace' : 'rsvp'}
        data-trace-layout={isTraceMode ? traceLayout : undefined}
        onPointerDown={handlePaginatedPointerDown}
        onPointerMove={handlePaginatedPointerMove}
        onPointerUp={handlePaginatedPointerUp}
        onPointerCancel={handlePaginatedPointerCancel}
        // The page never scrolls, so claim touch gestures outright. Left to the
        // browser default, a horizontal drag on a phone is treated as a pan and
        // the pointer stream is cancelled before the swipe can be read.
        style={{ touchAction: 'none' }}
        onClick={() => {
          if (isTraceMode) return;
          if (!consumeTap()) return;
          if (!isPlaying) handleSetIsPlaying(true);
        }}
      >
        {isRsvpPlaying ? (
          <div className="w-full relative" style={{ minHeight: Math.max(120, currentFontSize * 1.5) }}>
            {rsvpPeekContext && (
              <div
                data-testid="rsvp-peek-context"
                className={`pointer-events-none fixed top-8 left-1/2 -translate-x-1/2 w-[min(90vw,42rem)] max-h-[30vh] overflow-hidden rounded-xl border px-4 py-3 text-sm sm:text-base leading-relaxed z-30 ${
                  theme === 'bedtime'
                    ? 'bg-zinc-950/95 border-zinc-800 text-stone-400'
                    : 'bg-zinc-50/95 dark:bg-zinc-900/95 border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 shadow-sm'
                }`}
              >
                {renderPeekWords(words, rsvpPeekContext.start, rsvpPeekContext.end, rsvpPeekContext.sentenceStart, theme)}
              </div>
            )}

            {!isChapterBreak && !words[currentIndex]?.isImage && (
              <>
                <div className={`absolute top-0 left-[40%] -translate-x-1/2 w-0.5 h-10 ${guidelinesClass}`}></div>
                <div className={`absolute bottom-0 left-[40%] -translate-x-1/2 w-0.5 h-10 ${guidelinesClass}`}></div>
              </>
            )}

            {isChapterBreak ? (
              <div className="flex flex-col items-center justify-center text-center px-4 animate-in fade-in zoom-in duration-200">
                <div className={`text-xs uppercase tracking-widest mb-3 opacity-50 font-bold ${theme === 'bedtime' ? 'text-amber-600' : 'text-zinc-500'}`}>
                  Next Chapter
                </div>
                <div className={`text-3xl font-serif italic ${theme === 'bedtime' ? 'text-stone-300' : 'text-zinc-800 dark:text-zinc-200'}`}>
                  {upcomingChapterTitle}
                </div>
              </div>
            ) : words[currentIndex]?.isImage ? (
              <div
                data-testid="rsvp-image-interstitial"
                data-word-index={currentIndex}
                className="flex flex-col items-center justify-center text-center px-6 animate-in fade-in zoom-in duration-200"
              >
                <div className={`text-[10px] uppercase tracking-widest mb-3 opacity-50 font-bold ${theme === 'bedtime' ? 'text-amber-600' : 'text-zinc-500'}`}>
                  Illustration
                </div>
                {words[currentIndex].imageSrc && (
                  <img
                    src={words[currentIndex].imageSrc}
                    alt={words[currentIndex].imageAlt || words[currentIndex].imageCaption || ''}
                    className="max-h-[55vh] max-w-[85vw] object-contain rounded shadow-sm"
                  />
                )}
                {words[currentIndex].imageCaption && (
                  <div className={`mt-3 text-sm sm:text-base italic max-w-[80vw] leading-snug ${theme === 'bedtime' ? 'text-stone-300' : 'text-zinc-700 dark:text-zinc-300'}`}>
                    {words[currentIndex].imageCaption}
                  </div>
                )}
              </div>
            ) : (
              <div
                data-testid="rsvp-word"
                data-word-index={currentIndex}
                className="flex w-full items-baseline justify-center font-medium transition-all duration-100"
                style={{ fontSize: `${currentFontSize}px` }}
              >
                <div className={`text-right whitespace-pre ${rsvpContextClass} flex-[0_0_40%] pr-[0.6ch]`}>{prefix}</div>
                <div className="w-0 flex justify-center items-baseline overflow-visible z-10">
                  <div className={`${rsvpFocusColor} font-bold text-center`}>{focus}</div>
                </div>
                <div className={`text-left whitespace-pre ${rsvpContextClass} flex-1 pl-[0.6ch]`}>{suffix}</div>
              </div>
            )}
          </div>
        ) : (
          <div
            ref={innerRef}
            // Unselectable, or holding a word would start a text selection.
            className="h-full w-full pt-8 pb-16 [@media(max-height:500px)]:pt-3 [@media(max-height:500px)]:pb-3 overflow-hidden select-none"
            style={{
              WebkitTouchCallout: 'none',
              paddingLeft: `${effectivePaddingLeft}px`,
              paddingRight: `${effectivePaddingRight}px`,
              fontSize: `${fontSize}px`,
              lineHeight: `${lineHeight}px`,
              opacity: 1,
              // :root sets font-synthesis: none, which would silently drop the
              // book's emphasis for families without real italic/bold faces.
              fontSynthesis: 'weight style',
              ...(isCenterScrollMode ? { willChange: 'transform' } : {}),
            }}
          >
            {renderedPageContent}
          </div>
        )}

        {/* Preceding chapter context above the current page in Center Scroll mode */}
        {isCenterScrollMode && renderedScrollBeforeContent && (
          <div
            ref={scrollBeforeRef}
            data-testid="center-scroll-before"
            aria-hidden="true"
            className="pointer-events-none select-none absolute inset-x-0 top-0"
            style={{
              paddingLeft: `${effectivePaddingLeft}px`,
              paddingRight: `${effectivePaddingRight}px`,
              paddingBottom: words[renderStart]?.isParagraphStart ? undefined : 0,
              fontSize: `${fontSize}px`,
              lineHeight: `${lineHeight}px`,
              fontSynthesis: 'weight style',
              willChange: 'transform',
            }}
          >
            {renderedScrollBeforeContent}
          </div>
        )}

        {/* Trailing chapter context below the current page in Center Scroll mode */}
        {isCenterScrollMode && renderedScrollAfterContent && (
          <div
            ref={scrollAfterRef}
            data-testid="center-scroll-after"
            aria-hidden="true"
            className="pointer-events-none select-none absolute inset-x-0 top-0"
            style={{
              paddingLeft: `${effectivePaddingLeft}px`,
              paddingRight: `${effectivePaddingRight}px`,
              fontSize: `${fontSize}px`,
              lineHeight: `${lineHeight}px`,
              fontSynthesis: 'weight style',
              willChange: 'transform',
            }}
          >
            {renderedScrollAfterContent}
          </div>
        )}

        {/* Soft edge fades and center gaze ticks for Center Scroll mode */}
        {isCenterScrollMode && (
          <>
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute inset-x-0 top-0 h-20 [@media(max-height:500px)]:h-10 z-10 bg-gradient-to-b ${
                theme === 'bedtime'
                  ? 'from-black to-transparent'
                  : 'from-white dark:from-zinc-900 to-transparent'
              }`}
            />
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute inset-x-0 bottom-0 h-20 [@media(max-height:500px)]:h-10 z-10 bg-gradient-to-t ${
                theme === 'bedtime'
                  ? 'from-black to-transparent'
                  : 'from-white dark:from-zinc-900 to-transparent'
              }`}
            />
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute top-1/2 -translate-y-1/2 left-1.5 w-1 h-5 rounded-full z-10 ${
                theme === 'bedtime' ? 'bg-amber-600/45' : 'bg-red-500/45'
              }`}
            />
          </>
        )}

        {/* GPU-composited gliding highlight pill for Spotlight / Trace Word & Phrase modes.
            Rendered after innerRef so `querySelector('div')` still finds the page body.
            In Center Scroll mode, pacerPillLayerRef receives the exact same transform and
            transition as innerRef so the pill stays pixel-locked to the active text. */}
        {!isRsvpPlaying && activePillRect && (
          <div
            ref={pacerPillLayerRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={isCenterScrollMode ? { willChange: 'transform' } : undefined}
          >
            <div
              ref={pacerPillRef}
              data-testid="active-pacer-pill"
              data-pill-start={activePillRect.start}
              data-pill-end={activePillRect.end}
              aria-hidden="true"
              className={`pointer-events-none absolute top-0 left-0 rounded-sm border-b-2 will-change-transform ${
                theme === 'bedtime'
                  ? 'bg-amber-600/25 border-amber-500/80'
                  : 'bg-red-500/18 dark:bg-red-500/25 border-red-600/80 dark:border-red-400/85'
              }`}
            />
          </div>
        )}

        {/* GPU-composited gliding full-line highlight band for Spotlight / Trace Line mode.
            Rendered after innerRef so `querySelector('div')` still finds the page body. */}
        {!isRsvpPlaying && activeLine && (
          <div
            data-testid="active-line-band"
            data-line-start={activeLine.start}
            data-line-end={activeLine.end}
            aria-hidden="true"
            className={`pointer-events-none absolute top-0 rounded-md border-l-2 transition-[transform,height] duration-150 ease-out will-change-transform ${
              theme === 'bedtime'
                ? 'bg-amber-900/20 border-amber-600/70'
                : 'bg-red-500/10 dark:bg-red-500/15 border-red-600/70 dark:border-red-500/70'
            }`}
            style={{
              transform: `translate3d(0, ${activeLine.top - 3 + centerScrollOffsetY}px, 0)`,
              height: `${Math.max(20, activeLine.bottom - activeLine.top + 6)}px`,
              left: `${Math.max(8, effectivePaddingLeft - 10)}px`,
              right: `${Math.max(8, effectivePaddingRight - 10)}px`,
            }}
          />
        )}

        {/* Spotlight chapter interlude card */}
        {isSpotlightPlaying && isChapterBreak && (
          <div
            data-testid="spotlight-chapter-break"
            className={`absolute inset-0 z-30 flex flex-col items-center justify-center text-center px-6 backdrop-blur-sm ${
              theme === 'bedtime' ? 'bg-black/85' : 'bg-white/85 dark:bg-zinc-900/85'
            }`}
          >
            <div className={`text-xs uppercase tracking-widest mb-3 opacity-50 font-bold ${theme === 'bedtime' ? 'text-amber-600' : 'text-zinc-500'}`}>
              Next Chapter
            </div>
            <div className={`text-3xl font-serif italic ${theme === 'bedtime' ? 'text-stone-300' : 'text-zinc-800 dark:text-zinc-200'}`}>
              {upcomingChapterTitle}
            </div>
          </div>
        )}

        {/* Full-screen gesture overlay during active playback (RSVP or Spotlight).
            Rendered after innerRef so `querySelector('div')` still finds the page body. */}
        {isPlaying && (
          <div
            className="fixed inset-0 z-40 bg-transparent cursor-pointer"
            style={{ touchAction: 'none' }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePlaybackPointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            title="Hold to pause, swipe left to rewind sentence, tap to exit"
          />
        )}

        {/* Quiet feedback toast when swiping/stepping by sentence during playback */}
        {isPlaying && jumpNotice && (
          <div
            data-testid="playback-jump-notice"
            className={`pointer-events-none fixed top-6 left-1/2 -translate-x-1/2 z-50 px-3 py-1 rounded-full border text-xs font-medium shadow-sm ${
              theme === 'bedtime'
                ? 'bg-zinc-950/90 border-zinc-800 text-amber-500'
                : 'bg-white/95 dark:bg-zinc-900/95 border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200'
            }`}
          >
            {jumpNotice}
          </div>
        )}

        {/* Ergonomic side thumb rail for Trace mode (phones & tablets) */}
        {!isPlaying && isTraceMode && (
          <TraceThumbRail
            theme={theme}
            side={traceRailSide}
            unit={pacerUnit}
            continuous={isCenterScrollMode}
            onToggleSide={() => setTraceRailSide(traceRailSide === 'right' ? 'left' : 'right')}
            currentIndex={currentIndex}
            pageStart={renderStart}
            pageEnd={pageWordEnd}
            stepUnits={traceStepUnits}
            canGoPrev={canGoPrev}
            canGoNext={canGoNextPage}
            onIndexChange={(idx) => {
              setCurrentIndex(idx);
              setPickedIndex(null);
            }}
            onStepForward={stepTraceForward}
            onStepBackward={stepTraceBackward}
            onNextPage={navigateNextPage}
            onPrevPage={navigatePrevPage}
            onStatusChange={setTraceRailStatus}
          />
        )}

        {/* Edge tap zones — tap the left/right margin to turn the page. Rendered
            after the text so they layer above it, and after the measured inner
            div so `querySelector('div')` still finds the page body. Disabled in
            Trace mode so direct line-edge tracing never flips pages by accident. */}
        {!isPlaying && !isTraceMode && (
          <>
            {canGoPrev && (
              <div
                data-testid="page-tap-prev"
                aria-hidden="true"
                onClick={(e) => handleEdgeTap(e, false)}
                className={`absolute left-0 top-0 bottom-0 z-20 flex items-center justify-center
                  cursor-pointer select-none opacity-[0.2] hover:opacity-60 active:opacity-80
                  transition-opacity ${mutedText}`}
                style={{ width: EDGE_TAP_WIDTH }}
              >
                <ChevronLeft size={32} />
              </div>
            )}
            {!(pageEndIndex !== null && pageEndIndex >= words.length) && (
              <div
                data-testid="page-tap-next"
                aria-hidden="true"
                onClick={(e) => handleEdgeTap(e, true)}
                className={`absolute right-0 top-0 bottom-0 z-20 flex items-center justify-center
                  cursor-pointer select-none opacity-[0.2] hover:opacity-60 active:opacity-80
                  transition-opacity ${mutedText}`}
                style={{ width: EDGE_TAP_WIDTH }}
              >
                <ChevronRight size={32} />
              </div>
            )}
          </>
        )}
      </div>

      {/* Visible pause targets — holding the screen is easy to get wrong, so
          give RSVP/Spotlight an unambiguous button that stops on the press itself. The
          second sits on the right edge, below the word, where a thumb holding
          a portrait tablet already rests; reaching for bottom-centre isn't. */}
      {isPlaying && ([
        ['rsvp-pause', 'bottom-16 left-1/2 -translate-x-1/2'],
        ['rsvp-pause-side', 'right-4 top-2/3 -translate-y-1/2'],
      ] as const).map(([testId, position]) => (
        <button
          key={testId}
          data-testid={testId}
          data-paused={isTargetPaused}
          data-pause-pending={isPausePending}
          onPointerDown={toggleTargetPause}
          className={`fixed ${position} z-50 w-16 h-16 rounded-full border
            flex items-center justify-center transition-transform active:scale-95
            ${isTargetPaused ? pausedTargetClass : pauseTargetClass}`}
          style={{ touchAction: 'none' }}
          aria-label={isTargetPaused ? 'Resume' : 'Pause'}
          title={isTargetPaused ? 'Resume' : 'Pause'}
        >
          {isTargetPaused ? <Play size={26} className="translate-x-0.5" /> : <Pause size={26} />}
        </button>
      ))}

      {/* Quick one-tap sentence rewind buttons while paused in place */}
      {isPlaying && isTargetPaused && ([
        ['rsvp-rewind-sentence', 'bottom-[4.5rem] left-[calc(50%-5.5rem)] -translate-x-1/2'],
        ['rsvp-rewind-sentence-side', 'right-6 top-[calc(66.666%-4.5rem)] -translate-y-1/2'],
      ] as const).map(([testId, position]) => (
        <button
          key={testId}
          data-testid={testId}
          onPointerDown={(e) => {
            e.stopPropagation();
            e.preventDefault();
            navigate('prev-sentence');
            showJumpNotice('← Previous sentence');
          }}
          className={`fixed ${position} z-50 w-12 h-12 rounded-full border
            flex items-center justify-center transition-transform active:scale-95
            ${pausedTargetClass}`}
          style={{ touchAction: 'none' }}
          aria-label="Rewind sentence"
          title="Rewind sentence"
        >
          <RotateCcw size={20} />
        </button>
      ))}

      {/* ── Footer / controls ──────────────────────────────────── */}
      <div className={`shrink-0 px-4 pt-3 pb-8 [@media(max-height:500px)]:pt-1.5 [@media(max-height:500px)]:pb-1.5 flex flex-col gap-2 [@media(max-height:500px)]:gap-1`}>
        <div className="flex flex-col gap-1.5">
          {/* Chapter Progress bar. Kept fully opaque: on a dim screen in a dark
              room the translucent version washed out into the track entirely. */}
          <div
            className={`w-full h-1 rounded-sm relative ${theme === 'bedtime' ? 'bg-zinc-900' : 'bg-zinc-200 dark:bg-zinc-800'}`}
          >
            <div
              className={`h-full rounded-sm transition-all duration-300 ${theme === 'bedtime' ? 'bg-amber-500' : 'bg-red-600 dark:bg-red-500'}`}
              style={{ width: `${chapterProgress}%` }}
            />
          </div>

          {/* Book Progress bar */}
          <div
            className={`w-full h-1 rounded-sm relative ${theme === 'bedtime' ? 'bg-zinc-900' : 'bg-zinc-200 dark:bg-zinc-800'}`}
          >
            <div
              className={`h-full rounded-sm transition-all duration-300 ${theme === 'bedtime' ? 'bg-stone-500' : 'bg-zinc-900 dark:bg-zinc-100'}`}
              style={{ width: `${bookProgress}%` }}
            />
            {furthestIndex !== null && furthestIndex > currentIndex && (
              <div
                className={`absolute top-0 bottom-0 w-0.5 opacity-40 ${theme === 'bedtime' ? 'bg-stone-400' : 'bg-zinc-400 dark:bg-zinc-600'}`}
                style={{ left: `${Math.min(100, (furthestIndex / effectiveTotalWords) * 100)}%` }}
                title="Furthest read"
              />
            )}
            {realEndIndex && (
              <div
                className="absolute top-0 bottom-0 w-0.5 bg-red-500/30"
                style={{ left: `${(realEndIndex / words.length) * 100}%` }}
                title="Real end of book"
              />
            )}
          </div>
        </div>

        {/* Navigation row */}
        {!isPlaying && (
          <div className="flex items-center justify-between">
            <button
              onClick={navigatePrevPage}
              disabled={!canGoPrev}
              className={`flex items-center gap-1 px-3 py-2 rounded-lg border text-sm font-medium transition-all
                ${!canGoPrev ? 'opacity-30 cursor-not-allowed' : 'hover:opacity-80 active:scale-95'}
                ${borderColor}`}
              aria-label="Previous page"
            >
              <ChevronLeft size={16} />
              Prev
            </button>

            <div className={`flex flex-col items-center text-xs ${mutedText}`}>
              {isTraceMode && traceRailStatus ? (
                <span
                  data-testid="trace-rail-status"
                  className={`font-mono text-[11px] font-medium whitespace-nowrap ${theme === 'bedtime' ? 'text-amber-500' : 'text-zinc-700 dark:text-zinc-200'}`}
                >
                  {traceRailStatus}
                </span>
              ) : (
                <span>{Math.round(bookProgress)}%</span>
              )}
              <span className="opacity-60">
                {isTraceMode && traceRailStatus
                  ? `${Math.round(bookProgress)}% · p.${Math.floor(currentIndex / 300) + 1}`
                  : `p.${Math.floor(currentIndex / 300) + 1}`}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <ReaderMenu
                activeChapterIdx={activeChapterIdx}
                onCloseBook={onCloseBook}
                onReadChapter={onReadChapter}
                navigate={navigate}
                fabClassName={`p-2 rounded-lg border transition-all ${theme === 'bedtime' ? 'bg-zinc-900 border-zinc-800 text-stone-400 hover:bg-zinc-800' : 'bg-white dark:bg-zinc-800 border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-700'}`}
              />

              <button
                onClick={navigateNextPage}
                disabled={isMeasuring || (pageEndIndex !== null && pageEndIndex >= words.length)}
                className={`flex items-center gap-1 px-3 py-2 rounded-lg border text-sm font-medium transition-all
                  ${(isMeasuring || (pageEndIndex !== null && pageEndIndex >= words.length)) ? 'opacity-30 cursor-not-allowed' : 'hover:opacity-80 active:scale-95'}
                  ${borderColor}`}
                aria-label="Next page"
              >
                Next
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const HIGHLIGHT_CLASS =
  'underline decoration-red-500/50 dark:decoration-red-400/50 decoration-2 underline-offset-4';
/** Added to the highlight while it marks a word the reader picked by hand. */
const PICKED_CLASS: Record<Theme, string> = {
  light: 'rounded bg-red-500/15',
  dark: 'rounded bg-red-400/20',
  bedtime: 'rounded bg-amber-700/25',
};
/** Active-word pill used in Spotlight and Trace modes without altering glyph metrics. */
const PACER_WORD_CLASS: Record<Theme, string> = {
  light: 'rounded bg-red-500/20 text-zinc-950 underline decoration-red-500/70 decoration-2 underline-offset-4',
  dark: 'rounded bg-red-400/25 text-white underline decoration-red-400/70 decoration-2 underline-offset-4',
  bedtime: 'rounded bg-amber-700/35 text-amber-200 underline decoration-amber-600/80 decoration-2 underline-offset-4',
};

function renderPeekWords(
  words: WordData[],
  start: number,
  end: number,
  sentenceStart: number,
  theme: Theme
) {
  const focusClass = theme === 'bedtime'
    ? 'text-amber-500 font-semibold'
    : 'text-red-600 dark:text-red-400 font-semibold';

  const paragraphs: { word: WordData; idx: number }[][] = [];
  let current: { word: WordData; idx: number }[] = [];
  for (let i = start; i <= end && i < words.length; i++) {
    const w = words[i];
    if (w.isImage) continue;
    if (w.isParagraphStart && current.length > 0) {
      paragraphs.push(current);
      current = [];
    }
    current.push({ word: w, idx: i });
  }
  if (current.length > 0) paragraphs.push(current);

  return (
    <div className="space-y-1.5">
      {paragraphs.map((para, pIdx) => (
        <p key={pIdx} className="m-0">
          {pIdx === 0 && start > 0 && !words[start]?.isSentenceStart ? (
            <span className="opacity-40">… </span>
          ) : null}
          {para.map(({ word, idx }, wIdx) => {
            const space = wIdx > 0 && !word.glueLeft ? ' ' : '';
            const toneClass = idx === end
              ? focusClass
              : idx >= sentenceStart
                ? 'opacity-95'
                : 'opacity-45';
            return (
              <span key={idx} className={toneClass}>
                {space}{word.text}
              </span>
            );
          })}
        </p>
      ))}
    </div>
  );
}

interface PositionedWord {
  word: WordData;
  globalIdx: number;
}

interface RenderContext {
  theme: Theme;
  /** Font stacks for runs the book set in a different family */
  faces: Record<GenericFamily, string>;
  highlightIndex?: number;
  /** The highlighted word was long-pressed, so make the mark unmissable. */
  isHighlightPicked?: boolean;
  /** Active line or sentence range kept at full contrast in Spotlight / Trace modes. */
  spotlightBounds?: SentenceBounds;
  spotlightStyle?: 'spotlight' | 'trace';
  /** True when the active line band is highlighting the entire line instead of a single word pill. */
  isLineHighlight?: boolean;
  /** Inclusive 2–3 word phrase range highlighted together in Phrase mode. */
  activePhraseBounds?: SentenceBounds;
  /** Max height in px so an image + caption never overflows a page. */
  maxImageHeight?: number;
  onImageLoad?: () => void;
}

function renderParagraph(
  para: PositionedWord[],
  style: ParagraphStyle,
  key: number,
  ctx: RenderContext
) {
  const { theme, faces, highlightIndex, spotlightBounds, spotlightStyle, isLineHighlight, activePhraseBounds } = ctx;
  const isPacerView = spotlightStyle !== undefined;
  const highlightClass = isPacerView
    ? (isLineHighlight ? '' : PACER_WORD_CLASS[theme])
    : ctx.isHighlightPicked
      ? `${HIGHLIGHT_CLASS} ${PICKED_CLASS[theme]}`
      : HIGHLIGHT_CLASS;
  const dimClass = spotlightStyle === 'spotlight' ? 'opacity-35' : spotlightStyle === 'trace' ? 'opacity-45' : '';
  const isDivider = para.length === 1 && para[0].word.isDivider;

  if (isDivider) {
    const { globalIdx } = para[0];
    return (
      <div key={key} className="w-full flex justify-center my-8 opacity-40">
        <span
          data-word-idx={globalIdx}
          className={`tracking-[0.5em] ${globalIdx === highlightIndex ? highlightClass : ''}`}
        >
          * * *
        </span>
      </div>
    );
  }

  const isImage = para.length === 1 && para[0].word.isImage;
  if (isImage) {
    const { word, globalIdx } = para[0];
    const isHighlighted = globalIdx === highlightIndex;
    const captionColor = theme === 'bedtime' ? 'text-stone-500' : 'text-zinc-500 dark:text-zinc-400';
    const imgStyle: React.CSSProperties = {
      maxHeight: ctx.maxImageHeight ? `${ctx.maxImageHeight}px` : '55vh',
    };
    if (word.imageWidth && word.imageHeight) {
      imgStyle.aspectRatio = `${word.imageWidth} / ${word.imageHeight}`;
    }
    return (
      <figure
        key={key}
        data-word-idx={globalIdx}
        className={`my-4 flex flex-col items-center justify-center ${
          isHighlighted && ctx.isHighlightPicked ? `p-1 ${PICKED_CLASS[theme]}` : ''
        }`}
      >
        {word.imageSrc && (
          <img
            src={word.imageSrc}
            alt={word.imageAlt || word.imageCaption || ''}
            className={`max-w-full object-contain rounded ${
              isHighlighted && !ctx.isHighlightPicked ? 'ring-2 ring-red-500/40' : ''
            }`}
            style={imgStyle}
            onLoad={word.imageWidth && word.imageHeight ? undefined : ctx.onImageLoad}
          />
        )}
        {word.imageCaption && (
          <figcaption className={`mt-2 text-center text-[0.8em] leading-snug italic ${captionColor} max-w-[90%]`}>
            {word.imageCaption}
          </figcaption>
        )}
      </figure>
    );
  }

  const paraTextColor = theme === 'bedtime' ? 'text-stone-400' : 'text-zinc-800 dark:text-zinc-200';
  const paraStyle: React.CSSProperties = {
    marginTop: style.marginTopEm > 0 ? `${style.marginTopEm}em` : 0,
    marginBottom: style.marginBottomEm > 0 ? `${style.marginBottomEm}em` : 0,
    marginLeft: 0,
    marginRight: 0,
  };
  if (style.fontScale !== 1) paraStyle.fontSize = `${style.fontScale}em`;
  if (style.textIndentEm > 0) paraStyle.textIndent = `${style.textIndentEm}em`;
  if (style.listLevel > 0) {
    // Hanging indent so wrapped lines clear the bullet/number
    paraStyle.paddingLeft = `${LIST_MARKER_WIDTH_EM}em`;
    paraStyle.textIndent = `-${LIST_MARKER_WIDTH_EM}em`;
  }

  return (
    <p
      key={key}
      className={`leading-[inherit] ${paraTextColor} ${style.isHeading ? 'font-bold' : ''}`}
      style={paraStyle}
    >
      {style.listMarker && (
        <span
          className="inline-block opacity-70"
          style={{ width: `${LIST_MARKER_WIDTH_EM}em`, textIndent: 0 }}
        >
          {style.listMarker}
        </span>
      )}
      {para.map(({ word, globalIdx }, wIdx) => {
        const inActiveRange = spotlightBounds
          ? globalIdx >= spotlightBounds.start && globalIdx <= spotlightBounds.end
          : true;
        const inActivePhrase = activePhraseBounds !== undefined
          && globalIdx >= activePhraseBounds.start
          && globalIdx <= activePhraseBounds.end;
        const isHighlightedWord = activePhraseBounds
          ? inActivePhrase
          : globalIdx === highlightIndex;
        const wordClass = [
          isHighlightedWord ? highlightClass : '',
          !inActiveRange && dimClass ? dimClass : '',
          isPacerView ? 'transition-opacity duration-150' : '',
          word.isItalic ? 'italic' : '',
          word.isBold && !style.isHeading ? 'font-bold' : '',
        ].filter(Boolean).join(' ');
        // "well-known" and "robot—the" are several RSVP tokens but one word on
        // the page, so a glued token gets no leading space.
        const space = wIdx > 0 && !word.glueLeft ? ' ' : '';
        return (
          <span
            key={globalIdx}
            data-word-idx={globalIdx}
            data-active-word={globalIdx === highlightIndex ? 'true' : undefined}
            data-active-phrase={inActivePhrase ? 'true' : undefined}
            data-active-line={isLineHighlight && inActiveRange ? 'true' : undefined}
            className={wordClass}
            style={word.face ? { fontFamily: faces[word.face] } : undefined}
          >
            {space}{word.text}
          </span>
        );
      })}
    </p>
  );
}

function renderPageWords(
  pageWords: WordData[],
  ctx: RenderContext,
  pageStartIndex: number
) {
  const { theme } = ctx;
  if (pageWords.length === 0) return null;

  // Group words into paragraphs
  const paragraphs: PositionedWord[][] = [];
  let current: PositionedWord[] = [];
  let currentGlobalIdx = pageStartIndex;

  for (const word of pageWords) {
    if (word.isParagraphStart && current.length > 0) {
      paragraphs.push(current);
      current = [];
    }
    current.push({ word, globalIdx: currentGlobalIdx++ });
  }
  if (current.length > 0) paragraphs.push(current);

  const styles = getParagraphStyles(paragraphs.map(para => para.map(p => p.word)));

  const quoteBorder = theme === 'bedtime'
    ? 'border-zinc-800'
    : 'border-zinc-300 dark:border-zinc-700';

  // Consecutive quoted paragraphs share one indent rule so a multi-paragraph
  // blockquote reads as a single block.
  const blocks: React.ReactNode[] = [];
  for (let i = 0; i < paragraphs.length; i++) {
    const quoteLevel = styles[i].quoteLevel;
    if (quoteLevel === 0) {
      blocks.push(renderParagraph(paragraphs[i], styles[i], i, ctx));
      continue;
    }

    const group: number[] = [];
    const startIdx = i;
    while (i < paragraphs.length && styles[i].quoteLevel === quoteLevel) {
      group.push(i);
      i++;
    }
    i--;

    blocks.push(
      <div
        key={`q${startIdx}`}
        className={`border-l-2 ${quoteBorder} opacity-90`}
        style={{ paddingLeft: `${QUOTE_INDENT_EM * quoteLevel - 0.25}em`, marginLeft: '0.25em' }}
      >
        {group.map(pIdx => renderParagraph(paragraphs[pIdx], styles[pIdx], pIdx, ctx))}
      </div>
    );
  }

  return <>{blocks}</>;
}
