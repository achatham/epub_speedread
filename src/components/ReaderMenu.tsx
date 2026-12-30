import React, { useState, useRef, useEffect } from 'react';
import {
  Menu, X, Minus, Plus, Settings, Settings2, BarChart2,
  Sun, Moon, Sunset, Monitor, Volume2, Sparkles, SkipBack,
  ChevronLeft, Loader2, Square, LogOut
} from 'lucide-react';
import type { NavigationType } from '../utils/navigation';
import { useSettingsStore } from '../stores/useSettingsStore';
import { wordsToPages } from '../utils/stats';
import { useReaderStore } from '../stores/useReaderStore';
import { useUIStore } from '../stores/useUIStore';

interface ReaderMenuProps {
  onCloseBook: () => void;
  onReadChapter: () => void;
  navigate: (type: NavigationType) => void;
  /** Override FAB button positioning; defaults to fixed bottom-right */
  fabClassName?: string;
  activeChapterIdx: number;
}

export function ReaderMenu(props: ReaderMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const theme = useSettingsStore(s => s.theme);

  if (!isOpen) {
    return (
      <button
        onClick={(e) => { e.stopPropagation(); setIsOpen(true); }}
        className={props.fabClassName ?? `fixed bottom-6 right-6 z-50 p-4 rounded-full shadow-lg border transition-all pointer-events-auto ${theme === 'bedtime' ? 'bg-zinc-900 border-zinc-800 text-stone-400' : 'bg-white dark:bg-zinc-800 border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100'} hover:scale-110 active:scale-95`}
        title="Open Menu"
      >
        <Menu size={24} />
      </button>
    );
  }

  return <ReaderMenuPanel {...props} setIsOpen={setIsOpen} />;
}

function ReaderMenuPanel({
  onCloseBook,
  onReadChapter,
  navigate,
  activeChapterIdx,
  setIsOpen,
}: ReaderMenuProps & { setIsOpen: (open: boolean) => void }) {
  const [activeTab, setActiveTab] = useState<'main' | 'toc' | 'nav'>('main');
  const activeChapterRef = useRef<HTMLButtonElement>(null);

  const { wpm, setWpm, theme, toggleTheme, progressUnit, readingMode, setReadingMode, pacerUnit, setPacerUnit, traceLayout, setTraceLayout } = useSettingsStore();
  const { bookTitle, sections, setCurrentIndex, isReadingAloud, isSynthesizing, furthestIndex, words, currentIndex } = useReaderStore();
  const { setIsSettingsOpen, setIsBookSettingsOpen, setIsStatsOpen, setIsAskAiOpen } = useUIStore();

  const activeMode = readingMode === 'spotlight' || readingMode === 'trace' ? readingMode : 'rsvp';

  const effectiveTotalWords = words.length;

  const nextChapterStart = sections[activeChapterIdx + 1]?.startIndex ?? words.length;
  const wordsLeftChapter = Math.max(0, nextChapterStart - currentIndex);
  const wordsLeftBook = Math.max(0, effectiveTotalWords - currentIndex);

  const formatTimeLeft = (minutes: number) => {
    if (minutes < 1) return '< 1 min';
    const hrs = Math.floor(minutes / 60);
    const mins = Math.floor(minutes % 60);
    if (hrs > 0) return `${hrs}h ${mins}m`;
    return `${mins} min`;
  };

  const formatPagesLeft = (words: number) => {
    const pages = wordsToPages(words);
    if (pages < 1) return '< 1 page';
    return `${pages} page${pages === 1 ? '' : 's'}`;
  };

  // Pages don't move when you change WPM, which is the point: the toggle lives
  // on the stats view and this readout follows it.
  const formatLeft = (words: number) =>
    progressUnit === 'pages' ? formatPagesLeft(words) : formatTimeLeft(words / wpm);

  useEffect(() => {
    if (activeTab === 'toc' && activeChapterRef.current) {
      activeChapterRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [activeTab]);

  const menuBg = theme === 'bedtime' ? 'bg-black border-zinc-900' : 'bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-800';
  const itemHover = theme === 'bedtime' ? 'hover:bg-zinc-900' : 'hover:bg-zinc-100 dark:hover:bg-zinc-800';
  const textColor = theme === 'bedtime' ? 'text-stone-400' : 'text-zinc-900 dark:text-zinc-100';

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:justify-end p-4 pointer-events-none">
      <div
        className="fixed inset-0 bg-black/20 backdrop-blur-[2px] pointer-events-auto"
        onClick={() => setIsOpen(false)}
      />

      <div className={`relative w-full max-w-sm sm:w-80 landscape:sm:max-w-xl landscape:sm:w-full max-h-[90vh] overflow-hidden rounded-2xl border shadow-2xl flex flex-col pointer-events-auto ${menuBg} ${textColor} animate-in slide-in-from-bottom-4 duration-200`}>
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-zinc-100 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            {activeTab !== 'main' && (
              <button
                aria-label="Back to main menu"
                onClick={() => setActiveTab('main')}
                className={`p-1 rounded-md ${itemHover}`}
              >
                <ChevronLeft size={20} />
              </button>
            )}
            <h2 className="font-semibold truncate max-w-[180px] landscape:max-w-md">
              {activeTab === 'main' ? bookTitle : activeTab === 'toc' ? 'Table of Contents' : 'Navigate'}
            </h2>
          </div>
          <button
            onClick={() => setIsOpen(false)}
            className={`p-1 rounded-md ${itemHover}`}
          >
            <X size={20} />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-2">
          {activeTab === 'main' && (
            <div className="space-y-4 p-2">
              {/* Reading Mode Selector */}
              <div className="flex flex-col gap-1.5">
                <span className="text-[10px] uppercase font-bold tracking-widest opacity-50">Reading Mode</span>
                <div
                  role="radiogroup"
                  aria-label="Reading Mode"
                  className={`grid grid-cols-3 gap-1 p-1 rounded-xl border ${
                    theme === 'bedtime'
                      ? 'bg-zinc-950 border-zinc-900'
                      : 'bg-zinc-100/80 dark:bg-zinc-950/60 border-zinc-200/80 dark:border-zinc-800'
                  }`}
                >
                  {([
                    { id: 'rsvp', label: 'RSVP' },
                    { id: 'spotlight', label: 'Spotlight' },
                    { id: 'trace', label: 'Trace' },
                  ] as const).map((mode) => {
                    const selected = activeMode === mode.id;
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        data-testid={`reading-mode-${mode.id}`}
                        onClick={() => {
                          setReadingMode(mode.id);
                        }}
                        className={`py-2 px-2 rounded-lg text-xs font-semibold transition-all ${
                          selected
                            ? (theme === 'bedtime'
                              ? 'bg-zinc-800 text-amber-500 shadow-sm'
                              : 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-sm')
                            : 'opacity-55 hover:opacity-90'
                        }`}
                      >
                        {mode.label}
                      </button>
                    );
                  })}
                </div>

                {(activeMode === 'spotlight' || activeMode === 'trace') && (
                  <div
                    role="radiogroup"
                    aria-label="Highlight Unit"
                    className={`grid grid-cols-3 gap-1 p-1 rounded-xl border ${
                      theme === 'bedtime'
                        ? 'bg-zinc-950 border-zinc-900'
                        : 'bg-zinc-100/80 dark:bg-zinc-950/60 border-zinc-200/80 dark:border-zinc-800'
                    }`}
                  >
                    {([
                      { id: 'word', label: 'Word' },
                      { id: 'phrase', label: 'Phrase' },
                      { id: 'line', label: 'Line' },
                    ] as const).map((unit) => {
                      const selected = pacerUnit === unit.id;
                      return (
                        <button
                          key={unit.id}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          data-testid={`pacer-unit-${unit.id}`}
                          onClick={() => setPacerUnit(unit.id)}
                          className={`py-1.5 px-2 rounded-lg text-[11px] font-semibold transition-all ${
                            selected
                              ? (theme === 'bedtime'
                                ? 'bg-zinc-800 text-amber-500 shadow-sm'
                                : 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-sm')
                              : 'opacity-55 hover:opacity-90'
                          }`}
                        >
                          {unit.label}
                        </button>
                      );
                    })}
                  </div>
                )}

                {(activeMode === 'spotlight' || activeMode === 'trace') && (
                  <div
                    role="radiogroup"
                    aria-label="Page Layout"
                    className={`grid grid-cols-2 gap-1 p-1 rounded-xl border ${
                      theme === 'bedtime'
                        ? 'bg-zinc-950 border-zinc-900'
                        : 'bg-zinc-100/80 dark:bg-zinc-950/60 border-zinc-200/80 dark:border-zinc-800'
                    }`}
                  >
                    {([
                      { id: 'page', label: 'Static Page' },
                      { id: 'scroll', label: 'Center Scroll' },
                    ] as const).map((layout) => {
                      const selected = traceLayout === layout.id;
                      return (
                        <button
                          key={layout.id}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          data-testid={`trace-layout-${layout.id}`}
                          onClick={() => setTraceLayout(layout.id)}
                          className={`py-1.5 px-2 rounded-lg text-[11px] font-semibold transition-all ${
                            selected
                              ? (theme === 'bedtime'
                                ? 'bg-zinc-800 text-amber-500 shadow-sm'
                                : 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-sm')
                              : 'opacity-55 hover:opacity-90'
                          }`}
                        >
                          {layout.label}
                        </button>
                      );
                    })}
                  </div>
                )}

                <p className="text-[11px] opacity-55 px-1 leading-snug">
                  {activeMode === 'rsvp'
                    ? 'Single-word ORP flash. Hold to peek context; swipe left to rewind a sentence.'
                    : activeMode === 'spotlight'
                      ? (traceLayout === 'scroll'
                        ? 'Center Scroll: text glides up past the center at your WPM so your eyes stay parked.'
                        : pacerUnit === 'line'
                          ? 'Highlights one full line at a time at your WPM so your eyes sweep naturally.'
                          : pacerUnit === 'phrase'
                            ? 'Highlights 2–3 word phrases across the page at your WPM for smooth chunk reading.'
                            : 'Guided word highlight sweeps across the page so your eyes can backtrack freely.')
                      : traceLayout === 'scroll'
                        ? 'Center Scroll: text glides up past the center so your eyes stay parked while you drag.'
                        : (pacerUnit === 'line'
                          ? 'Self-paced: tap the side rail for next/prev line, drag to scrub, or tap any line.'
                          : pacerUnit === 'phrase'
                            ? 'Self-paced: tap or drag the side rail 2–3 words at a time, or trace directly on text.'
                            : 'Self-paced: lift & reposition anytime on the side rail, tap to step, or trace under text.')}
                </p>
              </div>

              {/* WPM Controls */}
              <div className="flex flex-col gap-2">
                <span className="text-[10px] uppercase font-bold tracking-widest opacity-50">Reading Speed</span>
                <div className="flex items-center justify-between bg-zinc-50 dark:bg-zinc-950/50 p-3 rounded-xl border border-zinc-100 dark:border-zinc-800">
                  <button
                    onClick={() => setWpm(Math.max(100, Math.round(wpm / 25) * 25 - 25))}
                    className={`p-2 rounded-lg border transition-colors ${theme === 'bedtime' ? 'border-zinc-800 hover:bg-zinc-900' : 'border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800'}`}
                    title="Decrease Speed"
                  >
                    <Minus size={20} />
                  </button>
                  <div className="flex flex-col items-center">
                    <span className="text-2xl font-bold">{Math.round(wpm)}</span>
                    <span className="text-[10px] opacity-40 font-semibold uppercase">WPM</span>
                  </div>
                  <button
                    onClick={() => setWpm(Math.min(1200, Math.round(wpm / 25) * 25 + 25))}
                    className={`p-2 rounded-lg border transition-colors ${theme === 'bedtime' ? 'border-zinc-800 hover:bg-zinc-900' : 'border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800'}`}
                    title="Increase Speed"
                  >
                    <Plus size={20} />
                  </button>
                </div>
                <div className="flex justify-between px-1 text-[11px] opacity-60 font-medium">
                  <span>{formatLeft(wordsLeftChapter)} remaining in chapter</span>
                  <span>{formatLeft(wordsLeftBook)} remaining in book</span>
                </div>
              </div>

              {/* Grid Actions */}
              <div className="grid grid-cols-3 gap-2 landscape:grid-cols-6">
                <MenuButton
                  icon={<BarChart2 size={20} />}
                  label="Stats"
                  onClick={() => { setIsStatsOpen(true); setIsOpen(false); }}
                  hoverClass={itemHover}
                />
                <MenuButton
                  icon={<Settings size={20} />}
                  label="Settings"
                  onClick={() => { setIsSettingsOpen(true); setIsOpen(false); }}
                  hoverClass={itemHover}
                />
                <MenuButton
                  icon={<Settings2 size={20} />}
                  label="Book"
                  onClick={() => { setIsBookSettingsOpen(true); setIsOpen(false); }}
                  hoverClass={itemHover}
                />
                <MenuButton
                  icon={theme === 'light' ? <Sun size={20} /> : theme === 'dark' ? <Moon size={20} /> : theme === 'bedtime' ? <Sunset size={20} className="text-amber-600" /> : <Monitor size={20} />}
                  label="Theme"
                  onClick={toggleTheme}
                  hoverClass={itemHover}
                />
                <MenuButton
                  icon={isSynthesizing ? <Loader2 size={20} className="animate-spin" /> : isReadingAloud ? <Square size={20} fill="currentColor" /> : <Volume2 size={20} />}
                  label={isReadingAloud ? "Stop" : "Listen"}
                  onClick={() => { onReadChapter(); setIsOpen(false); }}
                  disabled={isSynthesizing && !isReadingAloud}
                  hoverClass={itemHover}
                  active={isReadingAloud}
                />
                <MenuButton
                  icon={<Sparkles size={20} />}
                  label="Ask AI"
                  onClick={() => { setIsAskAiOpen(true); setIsOpen(false); }}
                  hoverClass={itemHover}
                />
              </div>

              {/* Sub-menu Triggers */}
              <div className="space-y-1 pt-2 landscape:flex landscape:gap-2 landscape:space-y-0">
                <button
                  onClick={() => setActiveTab('toc')}
                  className={`w-full flex items-center justify-between p-3 rounded-lg transition-colors ${itemHover}`}
                >
                  <div className="flex items-center gap-3">
                    <Settings2 size={20} className="opacity-60" />
                    <span className="text-sm font-medium">Table of Contents</span>
                  </div>
                  <span className="text-[10px] bg-zinc-100 dark:bg-zinc-800 px-2 py-1 rounded-full opacity-60">
                    {sections.length} Chapters
                  </span>
                </button>
                <button
                  onClick={() => setActiveTab('nav')}
                  className={`w-full flex items-center justify-between p-3 rounded-lg transition-colors ${itemHover}`}
                >
                  <div className="flex items-center gap-3">
                    <SkipBack size={20} className="opacity-60" />
                    <span className="text-sm font-medium">Navigation Jumps</span>
                  </div>
                </button>
              </div>

              {/* Close Book */}
              <div className="pt-2 landscape:pt-0">
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    console.log("[ReaderMenu] Close Book clicked");
                    onCloseBook();
                  }}
                  className={`w-full flex items-center gap-3 p-3 rounded-lg transition-colors text-red-500 hover:bg-red-500/10`}
                >
                  <LogOut size={20} />
                  <span className="text-sm font-medium">Close Book</span>
                </button>
              </div>
            </div>
          )}

          {activeTab === 'toc' && (
            <div className="p-1 space-y-1">
              {sections.length === 0 ? (
                <div className="p-8 text-center opacity-40 text-sm italic">No chapters found</div>
              ) : (
                sections.map((section, idx) => {
                  const isCurrent = idx === activeChapterIdx;
                  return (
                    <button
                      key={idx}
                      ref={isCurrent ? activeChapterRef : null}
                      className={`w-full text-left px-3 py-3 text-sm rounded-lg transition-colors flex justify-between items-center ${isCurrent
                        ? (theme === 'bedtime' ? 'bg-zinc-900 text-amber-600 font-bold' : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 font-bold')
                        : (theme === 'bedtime' ? 'text-stone-400 hover:bg-zinc-900' : 'hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-300')
                        }`}
                      onClick={() => {
                        setCurrentIndex(section.startIndex);
                        setIsOpen(false);
                      }}
                    >
                      <span className="truncate flex-1">{section.label}</span>
                      {isCurrent && <div className="w-1.5 h-1.5 rounded-full bg-current ml-2 shrink-0" />}
                    </button>
                  );
                })
              )}
            </div>
          )}

          {activeTab === 'nav' && (
            <div className="p-1 space-y-1 landscape:grid landscape:grid-cols-2 landscape:gap-1 landscape:space-y-0">
              <NavButton
                label="Previous Paragraph"
                sub="Paragraph"
                onClick={() => { navigate('prev-paragraph'); setIsOpen(false); }}
                hoverClass={itemHover}
              />
              <NavButton
                label="Previous Sentence"
                sub="Sentence"
                onClick={() => { navigate('prev-sentence'); setIsOpen(false); }}
                hoverClass={itemHover}
              />
              <div className="h-px bg-zinc-100 dark:bg-zinc-800 my-1 mx-2 landscape:hidden" />
              <NavButton
                label="Next Sentence"
                onClick={() => { navigate('next-sentence'); setIsOpen(false); }}
                hoverClass={itemHover}
              />
              <NavButton
                label="Next Paragraph"
                onClick={() => { navigate('next-paragraph'); setIsOpen(false); }}
                hoverClass={itemHover}
              />
              <div className="h-px bg-zinc-100 dark:bg-zinc-800 my-1 mx-2 landscape:hidden" />
              <button
                onClick={() => {
                  if (furthestIndex !== null && furthestIndex > currentIndex + 10) {
                    setCurrentIndex(furthestIndex);
                    setIsOpen(false);
                  }
                }}
                disabled={!(furthestIndex !== null && furthestIndex > currentIndex + 10)}
                className={`w-full text-left px-3 py-3 text-sm rounded-lg flex justify-between items-center transition-all ${theme === 'bedtime'
                    ? 'text-stone-400 hover:enabled:bg-zinc-900 disabled:opacity-20'
                    : 'hover:enabled:bg-zinc-100 dark:hover:enabled:bg-zinc-800 text-zinc-700 dark:text-zinc-300 disabled:opacity-30'
                  }`}
              >
                <span>Jump to Furthest</span>
                <span className="opacity-50 text-xs">
                  {furthestIndex !== null ? `${(furthestIndex / effectiveTotalWords * 100).toFixed(0)}%` : '0%'}
                </span>
              </button>
              <NavButton
                label="Restart Chapter"
                onClick={() => { navigate('chapter'); setIsOpen(false); }}
                hoverClass={itemHover}
              />
              <button
                onClick={() => { navigate('book'); setIsOpen(false); }}
                className={`w-full text-left px-3 py-3 text-sm rounded-lg font-semibold text-red-600 dark:text-red-400 ${itemHover} landscape:col-span-2`}
              >
                Restart Book
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function MenuButton({ icon, label, onClick, disabled, hoverClass, active }: { icon: React.ReactNode, label: string, onClick: () => void, disabled?: boolean, hoverClass: string, active?: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`flex flex-col items-center justify-center gap-1.5 p-3 rounded-xl transition-all ${hoverClass} ${active ? 'bg-zinc-100 dark:bg-zinc-800' : ''} ${disabled ? 'opacity-30' : ''}`}
    >
      <div className="opacity-80">{icon}</div>
      <span className="text-[10px] font-bold uppercase tracking-tighter opacity-60">{label}</span>
    </button>
  );
}

function NavButton({ label, sub, onClick, hoverClass }: { label: string, sub?: string, onClick: () => void, hoverClass: string }) {
  return (
    <button
      onClick={onClick}
      className={`w-full text-left px-3 py-3 text-sm rounded-lg flex justify-between items-center group transition-colors ${hoverClass}`}
    >
      <span>{label}</span>
      {sub && <span className="opacity-40 text-[10px] uppercase font-bold group-hover:opacity-100 transition-opacity">{sub}</span>}
    </button>
  );
}
