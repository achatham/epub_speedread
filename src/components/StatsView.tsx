import { useState, useMemo, useEffect } from 'react';
import { X, Clock, BookOpen, BarChart2, TrendingUp, Volume2, Library, Zap, Sun, Hand } from 'lucide-react';
import type { ReadingSession, BookRecord } from '../utils/storage';
import { getSessionKey, calculateFinishedBooks, getRangeThreshold, RANGE_LABELS, wordsToPages, getSessionWordsRead } from '../utils/stats';
import { useSettingsStore } from '../stores/useSettingsStore';
import { BookProgressChart } from './stats/BookProgressChart';
import { BooksReadChart } from './stats/BooksReadChart';
import { ReadingHistoryChart } from './stats/ReadingHistoryChart';

interface StatsViewProps {
  isOpen: boolean;
  onClose: () => void;
  sessions: ReadingSession[];
  books: BookRecord[];
  activeBookId: string | null;
  theme: 'light' | 'dark' | 'bedtime';
  onUpdateBookFinishedDate?: (updates: { id: string, date: number }[]) => void;
}

export function StatsView({
  isOpen,
  onClose,
  sessions: rawSessions,
  books,
  activeBookId,
  theme,
  onUpdateBookFinishedDate
}: StatsViewProps) {
  const [activeTab, setActiveTab] = useState<'book' | 'history' | 'books'>('book');
  const [timeRange, setTimeRange] = useState<string>('week');
  // Shared with the reader menu's "remaining" readout, so picking pages here
  // switches that over too.
  const { progressUnit, setProgressUnit } = useSettingsStore();

  useEffect(() => {
    if (activeTab === 'books') {
      if (!['ytd', 'pastYear', 'fiveYears'].includes(timeRange)) {
        setTimeRange('ytd');
      }
    } else if (activeTab === 'history') {
      if (!['week', 'month', 'year'].includes(timeRange)) {
        setTimeRange('week');
      }
    }
  }, [activeTab, timeRange]);

  // Perform a final in-memory aggregation to ensure UI never shows individual/duplicate records
  const sessions = useMemo(() => {
    const aggregatedMap = new Map<string, ReadingSession>();
    for (const s of rawSessions) {
      const key = getSessionKey(s);
      const existing = aggregatedMap.get(key);
      if (!existing) {
        aggregatedMap.set(key, { ...s });
      } else {
        existing.endTime = Math.max(existing.endTime, s.endTime);
        existing.startWordIndex = Math.min(existing.startWordIndex, s.startWordIndex);
        existing.endWordIndex = Math.max(existing.endWordIndex, s.endWordIndex);
        existing.wordsRead = (existing.wordsRead || 0) + (s.wordsRead || Math.max(0, s.endWordIndex - s.startWordIndex));
        existing.durationSeconds += s.durationSeconds;
      }
    }
    return Array.from(aggregatedMap.values()).sort((a, b) => b.startTime - a.startTime);
  }, [rawSessions]);

  const bgClass = theme === 'bedtime' ? 'bg-black' : 'bg-white dark:bg-zinc-900';
  const textClass = theme === 'bedtime' ? 'text-stone-400' : 'text-zinc-900 dark:text-zinc-100';
  const cardBgClass = theme === 'bedtime' ? 'bg-zinc-900/50' : 'bg-zinc-50 dark:bg-zinc-800/50';

  // 1. Determine which book to show for "Current Book" tab
  const bookToViewId = activeBookId || (sessions.length > 0 ? sessions[0].bookId : null);
  const bookToView = bookToViewId ? books.find(b => b.id === bookToViewId) : null;
  const bookSessions = bookToViewId ? sessions.filter(s => s.bookId === bookToViewId) : [];

  // 2. Lazy identification of finished books
  const finishedBooks = useMemo(() => calculateFinishedBooks(books, sessions), [books, sessions]);

  useEffect(() => {
    if (finishedBooks.booksToUpdate.length > 0 && onUpdateBookFinishedDate) {
      onUpdateBookFinishedDate(finishedBooks.booksToUpdate);
    }
  }, [finishedBooks.booksToUpdate, onUpdateBookFinishedDate]);

  // Capture the current time once per render loop inside an effect
  // to avoid impure render warnings
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (isOpen) {
      setNow(Date.now());
    }
  }, [isOpen, activeTab, timeRange]);

  // 3. Filter sessions for "Overall History" tab
  const historySessions = useMemo(
    () => sessions.filter(s => s.startTime >= getRangeThreshold(timeRange, now)),
    [sessions, timeRange, now]
  );

  // Finished books for the new tab
  const displayFinishedBooks = useMemo(() => {
    const threshold = getRangeThreshold(timeRange, now);
    const endThreshold = timeRange === 'pastYear' ? now : Infinity;

    return finishedBooks.results
      .filter(b => b.date >= threshold && b.date <= endThreshold)
      .sort((a, b) => b.date - a.date);
  }, [finishedBooks.results, timeRange, now]);

  if (!isOpen) return null;

  // Use either book sessions or history sessions based on tab
  const displaySessions = activeTab === 'book' ? bookSessions : historySessions;

  // Split totals by reading modality
  const rsvpSessions = displaySessions.filter(s => (s.type || 'reading') === 'reading' || s.type === 'rsvp');
  const spotlightSessions = displaySessions.filter(s => s.type === 'spotlight');
  const traceSessions = displaySessions.filter(s => s.type === 'trace');
  const paginatedSessions = displaySessions.filter(s => s.type === 'paginated');
  const listenSessions = displaySessions.filter(s => s.type === 'listening');

  const sumSeconds = (list: ReadingSession[]) => list.reduce((acc, s) => acc + s.durationSeconds, 0);
  const sumWords = (list: ReadingSession[]) => list.reduce((acc, s) => acc + getSessionWordsRead(s), 0);

  const totalRsvpSeconds = sumSeconds(rsvpSessions);
  const totalSpotlightSeconds = sumSeconds(spotlightSessions);
  const totalTraceSeconds = sumSeconds(traceSessions);
  const totalPaginatedSeconds = sumSeconds(paginatedSessions);
  const totalListenSeconds = sumSeconds(listenSessions);

  const totalWordsRsvp = sumWords(rsvpSessions);
  const totalWordsSpotlight = sumWords(spotlightSessions);
  const totalWordsTrace = sumWords(traceSessions);
  const totalWordsPaginated = sumWords(paginatedSessions);
  const totalWordsHeard = sumWords(listenSessions);

  const totalReadSeconds = totalRsvpSeconds + totalSpotlightSeconds + totalTraceSeconds + totalPaginatedSeconds;
  const totalReadWords = totalWordsRsvp + totalWordsSpotlight + totalWordsTrace + totalWordsPaginated;

  const totalReadMinutes = Math.round(totalReadSeconds / 60);
  const totalListenMinutes = Math.round(totalListenSeconds / 60);
  const totalMinutes = totalReadMinutes + totalListenMinutes;

  const totalPagesRead = wordsToPages(totalReadWords);
  const totalPagesHeard = wordsToPages(totalWordsHeard);
  const totalPages = totalPagesRead + totalPagesHeard;

  const modeBreakdown = [
    { id: 'rsvp', label: 'RSVP', icon: <Zap size={13} className="text-red-500 shrink-0" />, words: totalWordsRsvp, seconds: totalRsvpSeconds },
    { id: 'spotlight', label: 'Spotlight', icon: <Sun size={13} className="text-amber-500 shrink-0" />, words: totalWordsSpotlight, seconds: totalSpotlightSeconds },
    { id: 'trace', label: 'Trace', icon: <Hand size={13} className="text-emerald-500 shrink-0" />, words: totalWordsTrace, seconds: totalTraceSeconds },
    { id: 'paginated', label: 'Paginated', icon: <BookOpen size={13} className="text-blue-500 shrink-0" />, words: totalWordsPaginated, seconds: totalPaginatedSeconds },
    { id: 'listening', label: 'Listen', icon: <Volume2 size={13} className="text-purple-500 shrink-0" />, words: totalWordsHeard, seconds: totalListenSeconds },
  ].filter(m => m.words > 0 || m.seconds > 0);

  // Only show the extra By Mode breakdown row once Spotlight or Trace activity
  // exists (keeps the classic RSVP/Paginated/Listen layout crisp and familiar).
  const showModeBreakdown = totalWordsSpotlight > 0 || totalWordsTrace > 0 || totalSpotlightSeconds > 0 || totalTraceSeconds > 0;

  // The fourth card always carries the unit you did not pick, so switching to
  // pages never loses the time total outright.
  const summaryCards = progressUnit === 'pages'
    ? [
        { icon: <BookOpen size={20} className="mb-2 opacity-50 text-blue-500" />, value: totalPagesRead, label: 'Read Pages' },
        { icon: <Volume2 size={20} className="mb-2 opacity-50 text-purple-500" />, value: totalPagesHeard, label: 'Listen Pages' },
        { icon: <TrendingUp size={20} className="mb-2 opacity-50" />, value: totalPages, label: 'Total Pages' },
        { icon: <Clock size={20} className="mb-2 opacity-50" />, value: totalMinutes, label: 'Total Mins' },
      ]
    : [
        { icon: <BookOpen size={20} className="mb-2 opacity-50 text-blue-500" />, value: totalReadMinutes, label: 'Read Mins' },
        { icon: <Volume2 size={20} className="mb-2 opacity-50 text-purple-500" />, value: totalListenMinutes, label: 'Listen Mins' },
        { icon: <Clock size={20} className="mb-2 opacity-50" />, value: totalMinutes, label: 'Total Mins' },
        { icon: <TrendingUp size={20} className="mb-2 opacity-50" />, value: totalPages, label: 'Total Pages' },
      ];

  // The cards cover the selected window, not a lifetime total, so they say
  // which window: a week's worth of pages read like an all-time count without
  // it, which is a confusing thing to compare against the page you are on.
  const summaryScope = activeTab === 'book'
    ? (bookToView ? `All Time · ${bookToView.meta.title}` : 'All Time')
    : RANGE_LABELS[timeRange] || 'All Time';


  return (
    <div className="fixed inset-0 z-[150] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
      <div className={`${bgClass} ${textClass} w-full max-w-2xl max-h-[90vh] rounded-2xl shadow-2xl border border-zinc-200 dark:border-zinc-800 flex flex-col overflow-hidden`}>

        {/* Header */}
        <div className="p-6 border-b border-zinc-200 dark:border-zinc-800 flex justify-between items-center">
          <div className="flex items-center gap-3">
            <BarChart2 className="text-red-500" size={24} />
            <h2 className="text-xl font-semibold">Reading Stats</h2>
          </div>
          <button onClick={onClose} aria-label="Close stats" className="p-2 hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-full transition-colors">
            <X size={24} />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-6 border-b border-zinc-200 dark:border-zinc-800 flex gap-6 shrink-0">
          <button
            onClick={() => setActiveTab('book')}
            className={`py-3 text-sm font-medium border-b-2 transition-all flex items-center gap-2 ${activeTab === 'book' ? 'border-red-500 text-red-500' : 'border-transparent opacity-50 hover:opacity-100'}`}
          >
            <BookOpen size={18} />
            Current Book
          </button>
          <button
            onClick={() => setActiveTab('history')}
            className={`py-3 text-sm font-medium border-b-2 transition-all flex items-center gap-2 ${activeTab === 'history' ? 'border-red-500 text-red-500' : 'border-transparent opacity-50 hover:opacity-100'}`}
          >
            <Library size={18} />
            Overall History
          </button>
          <button
            onClick={() => setActiveTab('books')}
            className={`py-3 text-sm font-medium border-b-2 transition-all flex items-center gap-2 ${activeTab === 'books' ? 'border-red-500 text-red-500' : 'border-transparent opacity-50 hover:opacity-100'}`}
          >
            <BookOpen size={18} />
            Books Read
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-8">

          {/* History/Books Time Range Selector */}
          {(activeTab === 'history' || activeTab === 'books') && (
            <div className="flex justify-center -mb-2">
              <div className="bg-zinc-100 dark:bg-zinc-800 p-1 rounded-xl flex gap-1">
                {activeTab === 'history' ? (
                  (['week', 'month', 'year'] as const).map(range => (
                    <button
                      key={range}
                      onClick={() => setTimeRange(range)}
                      className={`px-6 py-2 text-xs font-semibold rounded-lg transition-all ${timeRange === range ? 'bg-white dark:bg-zinc-700 shadow-sm text-red-500' : 'opacity-50 hover:opacity-100'}`}
                    >
                      {range === 'year' ? 'Past Year' : range.charAt(0).toUpperCase() + range.slice(1)}
                    </button>
                  ))
                ) : (
                  ([
                    { id: 'ytd', label: 'YTD' },
                    { id: 'pastYear', label: 'Past Year' },
                    { id: 'fiveYears', label: '5 Years' }
                  ]).map(range => (
                    <button
                      key={range.id}
                      onClick={() => setTimeRange(range.id)}
                      className={`px-6 py-2 text-xs font-semibold rounded-lg transition-all ${timeRange === range.id ? 'bg-white dark:bg-zinc-700 shadow-sm text-red-500' : 'opacity-50 hover:opacity-100'}`}
                    >
                      {range.label}
                    </button>
                  ))
                )}
              </div>
            </div>
          )}

          {/* Summary Cards */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-medium opacity-70 truncate">Totals: {summaryScope}</h3>
              <div className="bg-zinc-100 dark:bg-zinc-800 p-1 rounded-lg flex gap-1 shrink-0">
                {([
                  { id: 'pages', label: 'Pages' },
                  { id: 'time', label: 'Time' }
                ] as const).map(unit => (
                  <button
                    key={unit.id}
                    onClick={() => setProgressUnit(unit.id)}
                    aria-pressed={progressUnit === unit.id}
                    className={`px-3 py-1 text-[11px] font-semibold rounded-md transition-all ${progressUnit === unit.id ? 'bg-white dark:bg-zinc-700 shadow-sm text-red-500' : 'opacity-50 hover:opacity-100'}`}
                  >
                    {unit.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              {summaryCards.map(card => (
                <div key={card.label} className={`p-4 rounded-xl ${cardBgClass} flex flex-col items-center justify-center text-center`}>
                  {card.icon}
                  <span className="text-xl font-bold">{card.value}</span>
                  <span className="text-[10px] uppercase tracking-wider opacity-50">{card.label}</span>
                </div>
              ))}
            </div>
            {showModeBreakdown && modeBreakdown.length > 0 && (
              <div data-testid="stats-mode-breakdown" className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-1">
                {modeBreakdown.map((m) => {
                  const mins = Math.round(m.seconds / 60);
                  const pages = wordsToPages(m.words);
                  const effectiveWpm = m.seconds >= 5 ? Math.round((m.words / m.seconds) * 60) : null;
                  return (
                    <div
                      key={m.id}
                      data-testid={`stats-mode-${m.id}`}
                      className={`px-3 py-2.5 rounded-xl ${cardBgClass} flex flex-col gap-1`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-xs font-semibold">
                          {m.icon}
                          {m.label}
                        </span>
                        {effectiveWpm !== null && (
                          <span className="text-[10px] font-mono opacity-60">{effectiveWpm} wpm</span>
                        )}
                      </div>
                      <div className="text-[11px] opacity-65 font-mono">
                        {progressUnit === 'pages'
                          ? `${pages} pg · ${mins}m`
                          : `${mins}m · ${pages} pg`}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Progress Chart / History Chart / Books Chart */}
          <div className="space-y-4">
            <h3 className="text-sm font-medium opacity-70 flex items-center gap-2">
              <TrendingUp size={16} />
              {activeTab === 'book'
                ? (activeBookId ? 'Book Progress Trend' : (bookToView ? `Recent Progress: ${bookToView.meta.title}` : 'No Book Data'))
                : activeTab === 'history'
                  ? `Reading Activity: Past ${timeRange === 'week' ? 'Week' : timeRange === 'month' ? 'Month' : 'Year'}`
                  : `Books Finished: ${timeRange === 'ytd' ? 'Year to Date' : timeRange === 'pastYear' ? 'Past Year' : 'Past 5 Years'}`
              }
            </h3>
            <div className={`p-6 rounded-xl ${cardBgClass}`}>
              {activeTab === 'book'
                ? <BookProgressChart bookToView={bookToView || null} bookSessions={bookSessions} theme={theme} />
                : activeTab === 'history'
                  ? <ReadingHistoryChart timeRange={timeRange} historySessions={historySessions} theme={theme} unit={progressUnit} total={progressUnit === 'pages' ? totalPages : totalMinutes} />
                  : <BooksReadChart now={now} timeRange={timeRange} finishedBooks={finishedBooks} theme={theme} />
              }
            </div>
          </div>

          {/* Recent Sessions / Finished Books Table */}
          <div className="space-y-4">
            <h3 className="text-sm font-medium opacity-70">
              {activeTab === 'book' ? 'Recent Book Activity' : activeTab === 'history' ? 'History Activity' : 'Finished Books'}
            </h3>
            <div className="overflow-x-auto">
              {activeTab === 'books' ? (
                <table className="w-full text-sm text-left">
                  <thead>
                    <tr className="opacity-40 border-b border-zinc-200 dark:border-zinc-800">
                      <th className="pb-2 font-medium">Book Title</th>
                      <th className="pb-2 font-medium text-right">Date Finished</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {displayFinishedBooks.map((book) => (
                      <tr key={book.id} className="group hover:bg-zinc-100/50 dark:hover:bg-zinc-800/50 transition-colors">
                        <td className="py-3 pr-4 font-medium truncate">
                          <div className="flex items-center gap-2">
                            <BookOpen size={14} className="text-blue-500 shrink-0" />
                            <span className="truncate">{book.title}</span>
                          </div>
                        </td>
                        <td className="py-3 text-right opacity-60">
                          {new Date(book.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                        </td>
                      </tr>
                    ))}
                    {displayFinishedBooks.length === 0 && (
                      <tr>
                        <td colSpan={2} className="py-8 text-center opacity-40 italic">No books finished in this period.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              ) : (
                <table className="w-full text-sm text-left">
                  <thead>
                    <tr className="opacity-40 border-b border-zinc-200 dark:border-zinc-800">
                      <th className="pb-2 font-medium">Book</th>
                      <th className="pb-2 font-medium">Date</th>
                      <th className="pb-2 font-medium text-right">Duration</th>
                      <th className="pb-2 font-medium text-right">Pages</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {displaySessions.slice(0, 10).map((session) => (
                      <tr key={session.id} className="group hover:bg-zinc-100/50 dark:hover:bg-zinc-800/50 transition-colors">
                        <td className="py-3 pr-4 font-medium truncate max-w-[150px]">
                          <div className="flex items-center gap-2">
                            {session.type === 'listening' ? (
                                <Volume2 size={14} className="text-purple-500 shrink-0" />
                            ) : session.type === 'paginated' ? (
                                <BookOpen size={14} className="text-blue-500 shrink-0" />
                            ) : session.type === 'spotlight' ? (
                                <Sun size={14} className="text-amber-500 shrink-0" />
                            ) : session.type === 'trace' ? (
                                <Hand size={14} className="text-emerald-500 shrink-0" />
                            ) : (
                                <Zap size={14} className="text-red-500 shrink-0" />
                            )}
                            <span className="truncate">{session.bookTitle}</span>
                          </div>
                        </td>
                        <td className="py-3 opacity-60">
                          {new Date(session.startTime).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                        </td>
                        <td className="py-3 text-right opacity-60">
                          {Math.floor(session.durationSeconds / 60)}m {session.durationSeconds % 60}s
                        </td>
                        <td className="py-3 text-right opacity-60">
                          {wordsToPages(getSessionWordsRead(session))}
                        </td>
                      </tr>
                    ))}
                    {displaySessions.length === 0 && (
                      <tr>
                        <td colSpan={4} className="py-8 text-center opacity-40 italic">No activity recorded for this {activeTab === 'book' ? 'book' : 'period'}.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              )}
            </div>
          </div>

        </div>
      </div>
    </div>
  );
}
