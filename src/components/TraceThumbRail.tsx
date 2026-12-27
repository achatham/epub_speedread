import React, { useRef, useState } from 'react';
import { ArrowLeftRight, ChevronDown, ChevronUp } from 'lucide-react';
import type { Theme } from '../stores/useSettingsStore';
import { computeRailTarget } from '../utils/reading-modes';

interface TraceThumbRailProps {
  theme: Theme;
  side: 'right' | 'left';
  onToggleSide: () => void;
  currentIndex: number;
  pageStart: number;
  pageEnd: number;
  canGoPrev: boolean;
  canGoNext: boolean;
  onIndexChange: (index: number) => void;
  onNextPage: () => void;
  onPrevPage: () => void;
}

/** Vertical thumb drag distance (CSS px) that advances or rewinds one word. */
const PX_PER_WORD = 6;
/** Extra drag past the page boundary (CSS px) required to flip the page. */
const OVERSCROLL_TURN_PX = 48;

/**
 * Clutchable thumb-zone trackpad docked along the left or right bezel for
 * large tablets. Dragging down glides the highlight forward word-by-word
 * without covering the text or reaching across the screen; dragging up
 * backtracks immediately; lifting rests in place so you can re-clutch higher.
 */
export function TraceThumbRail({
  theme,
  side,
  onToggleSide,
  currentIndex,
  pageStart,
  pageEnd,
  canGoPrev,
  canGoNext,
  onIndexChange,
  onNextPage,
  onPrevPage,
}: TraceThumbRailProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [overscrollNext, setOverscrollNext] = useState(0);
  const [overscrollPrev, setOverscrollPrev] = useState(0);
  const [liveWpm, setLiveWpm] = useState<number | null>(null);

  const dragRef = useRef<{
    startY: number;
    startIndex: number;
    lastIndex: number;
    lastMoveTime: number;
    smoothedWpm: number | null;
    didTurnPage: boolean;
  } | null>(null);

  const pageSpan = Math.max(1, pageEnd - pageStart - 1);
  const pageFraction = Math.max(0, Math.min(1, (currentIndex - pageStart) / pageSpan));

  const resetDrag = () => {
    dragRef.current = null;
    setIsDragging(false);
    setOverscrollNext(0);
    setOverscrollPrev(0);
    setLiveWpm(null);
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* not supported */
    }
    dragRef.current = {
      startY: e.clientY,
      startIndex: currentIndex,
      lastIndex: currentIndex,
      lastMoveTime: Date.now(),
      smoothedWpm: null,
      didTurnPage: false,
    };
    setIsDragging(true);
    setOverscrollNext(0);
    setOverscrollPrev(0);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    e.stopPropagation();
    const drag = dragRef.current;
    if (!drag || drag.didTurnPage) return;

    const deltaY = e.clientY - drag.startY;
    const result = computeRailTarget(
      drag.startIndex,
      deltaY,
      PX_PER_WORD,
      pageStart,
      pageEnd,
      OVERSCROLL_TURN_PX
    );

    if (result.targetIndex !== drag.lastIndex) {
      const now = Date.now();
      const dtMs = now - drag.lastMoveTime;
      const dWords = result.targetIndex - drag.lastIndex;
      if (dWords > 0 && dtMs >= 40) {
        const instantWpm = Math.min(1200, Math.max(40, (dWords / dtMs) * 60000));
        drag.smoothedWpm = drag.smoothedWpm === null
          ? instantWpm
          : drag.smoothedWpm * 0.75 + instantWpm * 0.25;
        setLiveWpm(Math.round(drag.smoothedWpm / 10) * 10);
      } else if (dWords < 0) {
        drag.smoothedWpm = null;
        setLiveWpm(null);
      }
      drag.lastIndex = result.targetIndex;
      drag.lastMoveTime = now;
      onIndexChange(result.targetIndex);
    }

    setOverscrollNext(canGoNext ? result.overscrollNext : 0);
    setOverscrollPrev(canGoPrev ? result.overscrollPrev : 0);

    if (result.shouldTurnNext && canGoNext) {
      drag.didTurnPage = true;
      navigator.vibrate?.(12);
      onNextPage();
      resetDrag();
    } else if (result.shouldTurnPrev && canGoPrev) {
      drag.didTurnPage = true;
      navigator.vibrate?.(12);
      onPrevPage();
      resetDrag();
    }
  };

  const handlePointerEnd = (e: React.PointerEvent) => {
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

  const sidePosition = side === 'right' ? 'right-2' : 'left-2';
  const badgeSide = side === 'right' ? 'right-14' : 'left-14';

  return (
    <div
      data-testid="trace-thumb-rail-container"
      data-rail-side={side}
      className={`absolute ${sidePosition} top-[18%] bottom-6 z-30 flex flex-col items-center gap-2 select-none`}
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
        className={`w-8 h-8 rounded-full border flex items-center justify-center transition-colors opacity-65 hover:opacity-100 ${railChrome}`}
        title={side === 'right' ? 'Move thumb rail to left side' : 'Move thumb rail to right side'}
        aria-label={side === 'right' ? 'Move thumb rail to left side' : 'Move thumb rail to right side'}
      >
        <ArrowLeftRight size={14} />
      </button>

      <div
        data-testid="trace-thumb-rail"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        style={{ touchAction: 'none' }}
        className={`relative flex-1 w-11 rounded-full border backdrop-blur-sm flex flex-col items-center justify-between py-2.5 cursor-ns-resize transition-colors ${
          isDragging ? activeBorder : railChrome
        }`}
        role="slider"
        aria-label="Thumb reading rail — drag down to advance, up to backtrack"
        aria-valuemin={pageStart}
        aria-valuemax={Math.max(pageStart, pageEnd - 1)}
        aria-valuenow={currentIndex}
      >
        <ChevronUp
          size={14}
          className={`transition-opacity ${overscrollPrev > 0 ? 'opacity-100 scale-110' : 'opacity-35'}`}
        />

        {/* Track groove + page position bead */}
        <div className="relative flex-1 w-1 my-2 rounded-full bg-current/15 overflow-visible">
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
            className={`absolute left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full transition-transform ${accentBg} ${
              isDragging ? 'w-3.5 h-3.5 scale-110' : 'w-2.5 h-2.5 opacity-80'
            }`}
            style={{ top: `${Math.round(pageFraction * 100)}%` }}
          />
        </div>

        <ChevronDown
          size={14}
          className={`transition-opacity ${overscrollNext > 0 ? 'opacity-100 scale-110' : 'opacity-35'}`}
        />
      </div>

      {/* Quiet live feedback badge while gliding */}
      {isDragging && (overscrollNext > 0.1 || overscrollPrev > 0.1 || liveWpm !== null) && (
        <div
          data-testid="trace-rail-status"
          className={`pointer-events-none absolute top-1/2 -translate-y-1/2 ${badgeSide} px-2.5 py-1 rounded-full border text-[11px] font-mono whitespace-nowrap shadow-sm ${badgeChrome}`}
        >
          {overscrollNext > 0.1
            ? 'Next page ↓'
            : overscrollPrev > 0.1
              ? 'Prev page ↑'
              : `${liveWpm} wpm`}
        </div>
      )}
    </div>
  );
}
