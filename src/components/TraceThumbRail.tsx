import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeftRight, ChevronDown, ChevronUp } from 'lucide-react';
import type { Theme } from '../stores/useSettingsStore';
import type { PacerUnit } from '../utils/storage';
import {
  computeLineRailTarget,
  computeRailTarget,
  EMPTY_TRACE_PACE_STATE,
  findVisualLineIndex,
  recordTracePaceStep,
  type TracePaceState,
} from '../utils/reading-modes';

interface TraceThumbRailProps {
  theme: Theme;
  side: 'right' | 'left';
  unit: PacerUnit;
  onToggleSide: () => void;
  currentIndex: number;
  pageStart: number;
  pageEnd: number;
  /** Active phrase or visual-line spans on the current page (empty in Word mode). */
  stepUnits: readonly { start: number; end: number }[];
  canGoPrev: boolean;
  canGoNext: boolean;
  onIndexChange: (index: number) => void;
  onStepForward: () => void;
  onStepBackward: () => void;
  onNextPage: () => void;
  onPrevPage: () => void;
  /** Optional callback to render the live WPM / page-turn status elsewhere (e.g. footer) instead of floating over page text. */
  onStatusChange?: (status: string | null) => void;
  /** When true (Center Scroll), the ball acts as a spring-back pull handle and resets on release. */
  continuous?: boolean;
}

/** Vertical drag distance (CSS px) per single word in Word mode. */
const PX_PER_WORD = 8;
/** Vertical drag distance (CSS px) per 2–3 word phrase in Phrase mode. */
const PX_PER_PHRASE = 18;
/** Vertical drag distance (CSS px) per visual line in Line mode. */
const PX_PER_LINE = 32;
/** Drag movement threshold (CSS px) separating a quick tap from continuous scrubbing. */
const DRAG_THRESHOLD_PX = 10;
/** Extra drag past the page boundary (CSS px) required to flip the page. */
const OVERSCROLL_TURN_PX = 48;
/** How long the quiet WPM readout stays up after lifting/pausing so finger repositions stay continuous. */
const WPM_IDLE_HIDE_MS = 4000;

/**
 * Ergonomic side-bezel control for Trace mode on both phones and large tablets:
 * - Tap the main rail body -> advance 1 word, 1 phrase, or 1 line
 * - Tap the upper button -> step back 1 word, 1 phrase, or 1 line
 * - Drag vertically on the rail -> scrub smoothly; lift & reposition anytime without losing WPM
 * - Overscroll past page start/end -> turn page automatically
 */
export function TraceThumbRail({
  theme,
  side,
  unit,
  onToggleSide,
  currentIndex,
  pageStart,
  pageEnd,
  stepUnits,
  canGoPrev,
  canGoNext,
  onIndexChange,
  onStepForward,
  onStepBackward,
  onNextPage,
  onPrevPage,
  onStatusChange,
  continuous = false,
}: TraceThumbRailProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [overscrollNext, setOverscrollNext] = useState(0);
  const [overscrollPrev, setOverscrollPrev] = useState(0);
  const [liveWpm, setLiveWpm] = useState<number | null>(null);
  const beadRef = useRef<HTMLDivElement>(null);

  const dragRef = useRef<{
    startY: number;
    startIndex: number;
    startUnitIdx: number;
    lastIndex: number;
    lastUnitIdx: number;
    desiredIndex: number;
    desiredUnitIdx: number;
    isScrubbing: boolean;
    didTurnPage: boolean;
  } | null>(null);
  const chaseRafRef = useRef<number | null>(null);
  const pendingTurnRef = useRef<{
    direction: 'next' | 'prev';
    pointerY: number;
    prevPageStart: number;
  } | null>(null);

  // Active-time rolling WPM tracker persists across finger lifts/repositions,
  // keeping real reading pace honest while resetting after long idle pauses.
  const paceStateRef = useRef<TracePaceState>(EMPTY_TRACE_PACE_STATE);
  const lastTrackedIndexRef = useRef<number>(currentIndex);
  const hideWpmTimerRef = useRef<number | null>(null);

  // When a drag triggers a page turn, keep the gesture alive and re-anchor on
  // the new page as soon as its geometry arrives so the reader never has to lift.
  useEffect(() => {
    const pending = pendingTurnRef.current;
    const drag = dragRef.current;
    if (!pending || !drag) return;
    if (pageStart === pending.prevPageStart) return;
    if (
      stepUnits.length > 0 &&
      (stepUnits[0].start < pageStart || stepUnits[stepUnits.length - 1].end >= pageEnd)
    ) {
      return;
    }

    const toNext = pending.direction === 'next';
    const nextWord = toNext ? pageStart : Math.max(pageStart, pageEnd - 1);
    const nextUnit = toNext ? 0 : Math.max(0, stepUnits.length - 1);
    drag.startY = pending.pointerY;
    drag.startIndex = nextWord;
    drag.lastIndex = nextWord;
    drag.desiredIndex = nextWord;
    drag.startUnitIdx = nextUnit;
    drag.lastUnitIdx = nextUnit;
    drag.desiredUnitIdx = nextUnit;
    drag.isScrubbing = true;
    drag.didTurnPage = true;
    pendingTurnRef.current = null;
    setOverscrollNext(0);
    setOverscrollPrev(0);
  }, [pageStart, pageEnd, stepUnits]);

  useEffect(() => {
    paceStateRef.current = EMPTY_TRACE_PACE_STATE;
    setLiveWpm(null);
  }, [unit]);

  useEffect(() => {
    const prevIdx = lastTrackedIndexRef.current;
    lastTrackedIndexRef.current = currentIndex;
    const dWords = currentIndex - prevIdx;
    if (dWords === 0) return;

    if (hideWpmTimerRef.current !== null) {
      window.clearTimeout(hideWpmTimerRef.current);
      hideWpmTimerRef.current = null;
    }

    const maxStepWords = unit === 'word' ? 4 : unit === 'phrase' ? 6 : 25;

    const nextState = recordTracePaceStep(paceStateRef.current, Date.now(), dWords, {
      maxStepWords,
    });
    paceStateRef.current = nextState;
    setLiveWpm(nextState.wpm);

    if (nextState.wpm !== null) {
      hideWpmTimerRef.current = window.setTimeout(() => {
        setLiveWpm(null);
        hideWpmTimerRef.current = null;
      }, WPM_IDLE_HIDE_MS);
    }
  }, [currentIndex, unit]);

  useEffect(() => {
    return () => {
      if (hideWpmTimerRef.current !== null) {
        window.clearTimeout(hideWpmTimerRef.current);
      }
      if (chaseRafRef.current !== null) {
        cancelAnimationFrame(chaseRafRef.current);
      }
    };
  }, []);

  const useChunkMode = stepUnits.length > 0;
  const activeUnitIdx = useChunkMode ? findVisualLineIndex(stepUnits, currentIndex) : -1;

  const pageFraction = useChunkMode
    ? Math.max(0, Math.min(1, activeUnitIdx / Math.max(1, stepUnits.length - 1)))
    : Math.max(0, Math.min(1, (currentIndex - pageStart) / Math.max(1, pageEnd - pageStart - 1)));

  const cancelChase = () => {
    if (chaseRafRef.current !== null) {
      cancelAnimationFrame(chaseRafRef.current);
      chaseRafRef.current = null;
    }
  };

  /**
   * Advances at most 1 word/phrase per animation frame during moderate drags
   * (<= 6 steps) so the highlight glides across every word instead of skipping
   * over short words in a single touch frame. Fast flicks (> 6 steps) snap.
   */
  const scheduleWordChase = () => {
    if (chaseRafRef.current !== null) return;
    const step = () => {
      chaseRafRef.current = null;
      const drag = dragRef.current;
      if (!drag || drag.didTurnPage) return;
      const diff = drag.desiredIndex - drag.lastIndex;
      if (diff === 0) return;
      const nextIdx = Math.abs(diff) > 6
        ? drag.desiredIndex
        : drag.lastIndex + Math.sign(diff);
      drag.lastIndex = nextIdx;
      onIndexChange(nextIdx);
      if (drag.lastIndex !== drag.desiredIndex) {
        chaseRafRef.current = requestAnimationFrame(step);
      }
    };
    chaseRafRef.current = requestAnimationFrame(step);
  };

  const scheduleChunkChase = () => {
    if (chaseRafRef.current !== null) return;
    const step = () => {
      chaseRafRef.current = null;
      const drag = dragRef.current;
      if (!drag || drag.didTurnPage) return;
      const diff = drag.desiredUnitIdx - drag.lastUnitIdx;
      if (diff === 0) return;
      const nextUnit = Math.abs(diff) > 4
        ? drag.desiredUnitIdx
        : drag.lastUnitIdx + Math.sign(diff);
      drag.lastUnitIdx = nextUnit;
      const targetWord = stepUnits[nextUnit]?.start ?? drag.lastIndex;
      drag.lastIndex = targetWord;
      if (unit === 'line') navigator.vibrate?.(5);
      onIndexChange(targetWord);
      if (drag.lastUnitIdx !== drag.desiredUnitIdx) {
        chaseRafRef.current = requestAnimationFrame(step);
      }
    };
    chaseRafRef.current = requestAnimationFrame(step);
  };

  const resetDrag = () => {
    cancelChase();
    pendingTurnRef.current = null;
    dragRef.current = null;
    setIsDragging(false);
    setOverscrollNext(0);
    setOverscrollPrev(0);
    // Intentionally keep liveWpm and paceStateRef intact so quick finger
    // repositions continue the readout seamlessly instead of resetting.
  };

  const triggerContinuousPageTurn = (direction: 'next' | 'prev', pointerY: number) => {
    const drag = dragRef.current;
    if (!drag) return;
    cancelChase();
    drag.didTurnPage = true;
    pendingTurnRef.current = { direction, pointerY, prevPageStart: pageStart };
    setOverscrollNext(0);
    setOverscrollPrev(0);
    if (!continuous) navigator.vibrate?.(12);
    if (direction === 'next') onNextPage();
    else onPrevPage();
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* not supported */
    }
    cancelChase();
    const unitIdx = useChunkMode ? Math.max(0, activeUnitIdx) : 0;
    dragRef.current = {
      startY: e.clientY,
      startIndex: currentIndex,
      startUnitIdx: unitIdx,
      lastIndex: currentIndex,
      lastUnitIdx: unitIdx,
      desiredIndex: currentIndex,
      desiredUnitIdx: unitIdx,
      isScrubbing: false,
      didTurnPage: false,
    };
    setIsDragging(true);
    setOverscrollNext(0);
    setOverscrollPrev(0);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    e.stopPropagation();
    const drag = dragRef.current;
    if (!drag) return;

    // While waiting for the new page to measure, track the pointer so we
    // re-anchor seamlessly and let the reader keep dragging without lifting.
    if (pendingTurnRef.current) {
      pendingTurnRef.current.pointerY = e.clientY;
      return;
    }

    const deltaY = e.clientY - drag.startY;
    if (!drag.isScrubbing) {
      if (Math.abs(deltaY) < DRAG_THRESHOLD_PX) return;
      drag.isScrubbing = true;
      // Anchor scrubbing cleanly from the threshold crossing so the first unit
      // doesn't jump abruptly on initial touch. Normal finger-lift time stays
      // in the WPM denominator so the readout reflects true reading pace.
      drag.startY = e.clientY;
      return;
    }

    const scrubDeltaY = e.clientY - drag.startY;

    if (useChunkMode) {
      const pxPerStep = unit === 'line' ? PX_PER_LINE : unit === 'phrase' ? PX_PER_PHRASE : PX_PER_WORD;
      const turnOverscrollPx = continuous ? pxPerStep : OVERSCROLL_TURN_PX;
      const result = computeLineRailTarget(
        drag.startUnitIdx,
        scrubDeltaY,
        pxPerStep,
        stepUnits,
        turnOverscrollPx,
        drag.desiredUnitIdx
      );

      if (result.lineIndex !== drag.desiredUnitIdx) {
        drag.desiredUnitIdx = result.lineIndex;
        const diff = drag.desiredUnitIdx - drag.lastUnitIdx;
        if (Math.abs(diff) <= 1 || Math.abs(diff) > 4) {
          cancelChase();
          drag.lastUnitIdx = drag.desiredUnitIdx;
          drag.lastIndex = result.targetWordIndex;
          if (unit === 'line') navigator.vibrate?.(5);
          onIndexChange(result.targetWordIndex);
        } else {
          // Step one unit immediately, then sweep smoothly across any remaining units.
          const nextUnit = drag.lastUnitIdx + Math.sign(diff);
          drag.lastUnitIdx = nextUnit;
          const nextWord = stepUnits[nextUnit]?.start ?? result.targetWordIndex;
          drag.lastIndex = nextWord;
          if (unit === 'line') navigator.vibrate?.(5);
          onIndexChange(nextWord);
          scheduleChunkChase();
        }
      }

      if (!continuous) {
        setOverscrollNext(canGoNext ? result.overscrollNext : 0);
        setOverscrollPrev(canGoPrev ? result.overscrollPrev : 0);
      }

      if (result.shouldTurnNext && canGoNext) {
        triggerContinuousPageTurn('next', e.clientY);
      } else if (result.shouldTurnPrev && canGoPrev) {
        triggerContinuousPageTurn('prev', e.clientY);
      }
      return;
    }

    const result = computeRailTarget(
      drag.startIndex,
      scrubDeltaY,
      PX_PER_WORD,
      pageStart,
      pageEnd,
      continuous ? PX_PER_WORD : OVERSCROLL_TURN_PX,
      drag.desiredIndex
    );

    if (result.targetIndex !== drag.desiredIndex) {
      drag.desiredIndex = result.targetIndex;
      const diff = drag.desiredIndex - drag.lastIndex;
      if (Math.abs(diff) <= 1 || Math.abs(diff) > 6) {
        cancelChase();
        drag.lastIndex = drag.desiredIndex;
        onIndexChange(drag.desiredIndex);
      } else {
        // Step one word immediately, then sweep smoothly across intermediate words.
        const nextIdx = drag.lastIndex + Math.sign(diff);
        drag.lastIndex = nextIdx;
        onIndexChange(nextIdx);
        scheduleWordChase();
      }
    }

    if (!continuous) {
      setOverscrollNext(canGoNext ? result.overscrollNext : 0);
      setOverscrollPrev(canGoPrev ? result.overscrollPrev : 0);
    }

    if (result.shouldTurnNext && canGoNext) {
      triggerContinuousPageTurn('next', e.clientY);
    } else if (result.shouldTurnPrev && canGoPrev) {
      triggerContinuousPageTurn('prev', e.clientY);
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    e.stopPropagation();
    const drag = dragRef.current;
    const wasTap = drag !== null && !drag.isScrubbing && !drag.didTurnPage;
    // If a smooth chase was mid-flight when lifting, settle cleanly onto desired target.
    if (drag && !wasTap && !drag.didTurnPage) {
      if (useChunkMode && drag.lastUnitIdx !== drag.desiredUnitIdx) {
        const finalWord = stepUnits[drag.desiredUnitIdx]?.start;
        if (finalWord !== undefined) onIndexChange(finalWord);
      } else if (!useChunkMode && drag.lastIndex !== drag.desiredIndex) {
        onIndexChange(drag.desiredIndex);
      }
    }
    resetDrag();
    if (wasTap) {
      navigator.vibrate?.(6);
      onStepForward();
    }
  };

  const handlePointerCancel = (e: React.PointerEvent) => {
    e.stopPropagation();
    resetDrag();
  };

  const railChrome = theme === 'bedtime'
    ? 'bg-zinc-950/80 border-zinc-800/80 text-stone-500'
    : 'bg-zinc-100/80 dark:bg-zinc-800/80 border-zinc-300/70 dark:border-zinc-700/70 text-zinc-500 dark:text-zinc-400';
  const activeBorder = theme === 'bedtime'
    ? 'border-amber-700/70 bg-zinc-900/90'
    : 'border-red-500/50 dark:border-red-400/50 bg-zinc-100/95 dark:bg-zinc-800/95';
  const accentBg = theme === 'bedtime' ? 'bg-amber-600' : 'bg-red-500 dark:bg-red-400';
  const badgeChrome = theme === 'bedtime'
    ? 'bg-zinc-900 border-zinc-800 text-amber-500'
    : 'bg-white/95 dark:bg-zinc-900/95 border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200';

  const sidePosition = side === 'right' ? 'right-1.5 sm:right-2' : 'left-1.5 sm:left-2';
  const badgeSide = side === 'right' ? 'right-12 sm:right-16' : 'left-12 sm:left-16';
  const statusText = !continuous && isDragging && overscrollNext > 0.1
    ? 'Next page ↓'
    : !continuous && isDragging && overscrollPrev > 0.1
      ? 'Prev page ↑'
      : liveWpm !== null
        ? `${liveWpm} wpm`
        : null;
  const showStatusBadge = !onStatusChange && statusText !== null;

  useEffect(() => {
    onStatusChange?.(statusText);
  }, [statusText, onStatusChange]);

  useEffect(() => {
    return () => {
      onStatusChange?.(null);
    };
  }, [onStatusChange]);

  return (
    <div
      data-testid="trace-thumb-rail-container"
      data-rail-side={side}
      data-pacer-unit={unit}
      className={`absolute ${sidePosition} top-[10%] sm:top-[16%] bottom-3 sm:bottom-5 [@media(max-height:500px)]:top-1.5 [@media(max-height:500px)]:bottom-1.5 z-30 flex flex-col items-center gap-1.5 sm:gap-2 [@media(max-height:500px)]:gap-1 select-none`}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        data-testid="trace-rail-flip"
        onClick={(e) => {
          e.stopPropagation();
          onToggleSide();
        }}
        onPointerDown={(e) => e.stopPropagation()}
        className={`w-7 h-7 sm:w-8 sm:h-8 [@media(max-height:500px)]:w-7 [@media(max-height:500px)]:h-6 rounded-full border flex items-center justify-center transition-colors opacity-65 hover:opacity-100 ${railChrome}`}
        title={side === 'right' ? 'Move thumb rail to left side' : 'Move thumb rail to right side'}
        aria-label={side === 'right' ? 'Move thumb rail to left side' : 'Move thumb rail to right side'}
      >
        <ArrowLeftRight size={13} />
      </button>

      {/* Dedicated step-back tap button */}
      <button
        type="button"
        data-testid="trace-rail-prev"
        onPointerDown={(e) => {
          e.stopPropagation();
          e.preventDefault();
          navigator.vibrate?.(6);
          onStepBackward();
        }}
        style={{ touchAction: 'none' }}
        className={`w-10 h-9 sm:w-12 sm:h-11 [@media(max-height:500px)]:w-10 [@media(max-height:500px)]:h-7 rounded-full border backdrop-blur-sm flex items-center justify-center transition-transform active:scale-95 opacity-80 hover:opacity-100 ${railChrome}`}
        title={unit === 'line' ? 'Previous line' : unit === 'phrase' ? 'Previous phrase' : 'Previous word'}
        aria-label={unit === 'line' ? 'Previous line' : unit === 'phrase' ? 'Previous phrase' : 'Previous word'}
      >
        <ChevronUp size={17} />
      </button>

      {/* Main tap-to-advance + smooth drag scrubber (centered ball target in continuous mode) */}
      <div
        data-testid="trace-thumb-rail"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        style={{ touchAction: 'none' }}
        className={`relative flex-1 w-10 sm:w-12 [@media(max-height:500px)]:w-10 rounded-full border backdrop-blur-sm flex flex-col items-center ${
          continuous ? 'justify-center' : 'justify-between'
        } py-2.5 sm:py-3 [@media(max-height:500px)]:py-1.5 cursor-pointer transition-colors ${
          isDragging ? activeBorder : railChrome
        }`}
        role={continuous ? 'button' : 'slider'}
        aria-label={unit === 'line'
          ? 'Thumb reading rail — tap for next line, drag to scrub lines'
          : unit === 'phrase'
            ? 'Thumb reading rail — tap for next phrase, drag to scrub phrases'
            : 'Thumb reading rail — tap for next word, drag to scrub words'}
        aria-valuemin={continuous ? undefined : pageStart}
        aria-valuemax={continuous ? undefined : Math.max(pageStart, pageEnd - 1)}
        aria-valuenow={continuous ? undefined : currentIndex}
      >
        {continuous ? (
          <div
            ref={beadRef}
            data-testid="trace-rail-bead"
            className={`rounded-full transition-all duration-150 ease-out ${accentBg} ${
              isDragging ? 'w-5 h-5 scale-110 opacity-100' : 'w-3.5 h-3.5 opacity-85'
            }`}
          />
        ) : (
          <>
            {/* Track groove + page position bead */}
            <div className="relative flex-1 w-1 my-1 rounded-full bg-current/15 overflow-visible">
              {overscrollPrev > 0 && (
                <div
                  className={`absolute top-0 left-0 right-0 rounded-full ${accentBg}`}
                  style={{ height: `${Math.round(overscrollPrev * 30)}%` }}
                />
              )}
              {overscrollNext > 0 && (
                <div
                  className={`absolute bottom-0 left-0 right-0 rounded-full ${accentBg}`}
                  style={{ height: `${Math.round(overscrollNext * 30)}%` }}
                />
              )}
              <div
                ref={beadRef}
                data-testid="trace-rail-bead"
                className={`absolute left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full transition-all duration-150 ease-out ${accentBg} ${
                  isDragging ? 'w-3.5 h-3.5 scale-110' : 'w-2.5 h-2.5 opacity-80'
                }`}
                style={{ top: `${Math.round(pageFraction * 100)}%` }}
              />
            </div>

            <ChevronDown
              size={18}
              className={`transition-opacity ${overscrollNext > 0 ? 'opacity-100 scale-110' : 'opacity-65'}`}
            />
          </>
        )}
      </div>

      {/* Quiet live feedback badge — persists across quick finger repositions */}
      {showStatusBadge && (
        <div
          data-testid="trace-rail-status"
          className={`pointer-events-none absolute top-1/2 -translate-y-1/2 ${badgeSide} px-2.5 py-1 rounded-full border text-[11px] font-mono whitespace-nowrap shadow-sm ${badgeChrome}`}
        >
          {statusText}
        </div>
      )}
    </div>
  );
}
