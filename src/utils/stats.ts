import type { ReadingSession, BookRecord, ProgressUnit } from './storage';

export interface FinishedBook {
  id: string;
  date: number;
  title: string;
}

export function calculateFinishedBooks(books: BookRecord[], sessions: ReadingSession[]): { results: FinishedBook[]; booksToUpdate: { id: string; date: number }[] } {
  const results: FinishedBook[] = [];
  const booksToUpdate: { id: string; date: number }[] = [];

  for (const book of books) {
    let date = book.meta.dateFinished;
    if (!date) {
      const realEnd = book.analysis?.realEndIndex || (book.meta.totalWords ? book.meta.totalWords - 1 : 0);
      if (realEnd > 0) {
        // A book is considered finished if progress rounds to 100% (>= 99.5%)
        const finishThreshold = realEnd * 0.995;
        const bookSessions = sessions.filter(s => s.bookId === book.id).sort((a, b) => a.startTime - b.startTime);
        const finishingSession = bookSessions.find(s => s.endWordIndex >= finishThreshold);
        if (finishingSession) {
          date = finishingSession.endTime;
          booksToUpdate.push({ id: book.id, date });
        }
      }
    }
    if (date) {
      results.push({ id: book.id, date, title: book.meta.title });
    }
  }
  return { results, booksToUpdate };
}

// Effective reading speed below this is physically implausible for any human
// (e.g. a stale entry showing one page read over many hours). Such entries are
// the result of old timing bugs and should be pruned rather than displayed.
export const MIN_PLAUSIBLE_WPM = 1;

export function getSessionWordsRead(s: ReadingSession): number {
  return s.wordsRead || Math.max(0, s.endWordIndex - s.startWordIndex);
}

/**
 * A "page" is a reporting unit, not a rendered page: the paginated view fits a
 * different number of words per screen at every font size and orientation, so
 * progress counted that way would change meaning between sessions. This is a
 * typical paperback page of prose, which is what "I read 20 pages" means.
 */
export const WORDS_PER_PAGE = 300;

export function wordsToPages(words: number): number {
  return Math.round(words / WORDS_PER_PAGE);
}

export function isImplausiblySlowSession(s: ReadingSession): boolean {
  const words = getSessionWordsRead(s);
  if (words <= 0 || s.durationSeconds <= 0) return false;
  const effectiveWpm = (words / s.durationSeconds) * 60;
  return effectiveWpm < MIN_PLAUSIBLE_WPM;
}

export const RANGE_LABELS: Record<string, string> = {
  week: 'Past Week',
  month: 'Past 30 Days',
  year: 'Past Year',
  ytd: 'Year to Date',
  pastYear: 'Past Year',
  fiveYears: 'Past 5 Years',
};

/**
 * Start of the selected window. Shared by the charts and the summary cards so
 * the headline totals always cover the range the selector says they do — the
 * cards used to fall back to every session ever recorded whenever a range from
 * the "Books Read" tab was active.
 */
export function getRangeThreshold(timeRange: string, now: number): number {
  const nowDate = new Date(now);
  const startOfMonthsAgo = (months: number) => {
    const d = new Date(now);
    d.setDate(1);
    d.setMonth(d.getMonth() - months);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };

  switch (timeRange) {
    case 'week': return now - 7 * 24 * 60 * 60 * 1000;
    case 'month': return now - 30 * 24 * 60 * 60 * 1000;
    case 'year':
    case 'pastYear': return startOfMonthsAgo(11);
    case 'ytd': return new Date(nowDate.getFullYear(), 0, 1).getTime();
    case 'fiveYears': return now - 5 * 365 * 24 * 60 * 60 * 1000;
    default: return 0;
  }
}

export function getDayKey(startTime: number): string {
  const d = new Date(startTime);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function getSessionKey(s: ReadingSession): string {
  const date = getDayKey(s.startTime);
  const type = s.type || 'reading';
  return `${s.bookId}-${date}-${type}`;
}

export interface HistoryDataPoint {
  key: string;
  rsvp: number;
  spotlight: number;
  trace: number;
  paginated: number;
  listen: number;
  timestamp: number;
}

/**
 * Per-bucket totals for the history chart, in whichever unit the reader asked
 * for: minutes spent, or pages covered.
 */
export function getHistoryRangeData(
  timeRange: 'week' | 'month' | 'year',
  sessions: ReadingSession[],
  unit: ProgressUnit = 'time'
): HistoryDataPoint[] {
  const isYear = timeRange === 'year';
  const data = new Map<string, HistoryDataPoint>();

  // 1. Pre-fill with zeros based on timeRange
  const now = new Date();
  if (timeRange === 'week') {
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      const key = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      data.set(key, { key, rsvp: 0, spotlight: 0, trace: 0, paginated: 0, listen: 0, timestamp: d.getTime() });
    }
  } else if (timeRange === 'month') {
    for (let i = 29; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      const key = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      data.set(key, { key, rsvp: 0, spotlight: 0, trace: 0, paginated: 0, listen: 0, timestamp: d.getTime() });
    }
  } else if (timeRange === 'year') {
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now);
      // Set to 1st of month to ensure consistent grouping and avoid issues with months of different lengths
      d.setDate(1);
      d.setMonth(now.getMonth() - i);
      const key = d.toLocaleDateString(undefined, { month: 'short', year: '2-digit' });
      data.set(key, { key, rsvp: 0, spotlight: 0, trace: 0, paginated: 0, listen: 0, timestamp: d.getTime() });
    }
  }

  // 2. Aggregate sessions into the pre-filled buckets
  for (const s of sessions) {
    const d = new Date(s.startTime);
    const key = isYear
      ? d.toLocaleDateString(undefined, { month: 'short', year: '2-digit' })
      : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

    const existing = data.get(key);
    if (existing) {
      // Kept fractional and only rounded for display: a run of short sessions
      // would otherwise each round to zero and vanish from the bar.
      const amount = unit === 'pages'
        ? getSessionWordsRead(s) / WORDS_PER_PAGE
        : s.durationSeconds / 60;
      if (s.type === 'listening') {
          existing.listen += amount;
      } else if (s.type === 'paginated') {
          existing.paginated += amount;
      } else if (s.type === 'spotlight') {
          existing.spotlight += amount;
      } else if (s.type === 'trace') {
          existing.trace += amount;
      } else {
          // Legacy 'reading' and new 'rsvp' both map to RSVP
          existing.rsvp += amount;
      }
    }
  }

  return Array.from(data.values())
    .sort((a, b) => a.timestamp - b.timestamp);
}

export interface ProgressTrendPoint {
  index: number;
  time: number;
  hasActivity: boolean;
  type?: ReadingSession['type'];
}

export function getBookProgressTrendData(
  sessions: ReadingSession[]
): ProgressTrendPoint[] {
  if (sessions.length === 0) return [];

  const chrono = [...sessions].sort((a, b) => a.startTime - b.startTime);

  // Find max position per day
  const dailyMax = new Map<string, ReadingSession>();
  for (const s of chrono) {
    const date = getDayKey(s.startTime);
    const existing = dailyMax.get(date);
    if (!existing || s.endWordIndex >= existing.endWordIndex) {
      dailyMax.set(date, s);
    }
  }

  const firstTime = chrono[0].startTime;
  const lastTime = Date.now();

  const firstDay = new Date(firstTime);
  firstDay.setHours(0, 0, 0, 0);
  const lastDay = new Date(lastTime);
  lastDay.setHours(0, 0, 0, 0);

  // Special case: If only one day of activity total, show the progress within that day
  const uniqueDays = new Set(Array.from(dailyMax.keys())).size;
  if (uniqueDays === 1 && firstDay.getTime() === lastDay.getTime()) {
    const s = chrono[0];
    const lastS = chrono[chrono.length - 1];
    // If the session is very short, ensure we have two points for the line
    return [
      { index: s.startWordIndex, time: s.startTime, hasActivity: true, type: s.type },
      { index: lastS.endWordIndex, time: lastS.endTime, hasActivity: true, type: lastS.type }
    ];
  }

  const result: ProgressTrendPoint[] = [];
  let currentMaxIndex = 0;

  // Fill every day from first session to today
  for (let d = new Date(firstDay); d <= lastDay; d.setDate(d.getDate() + 1)) {
    const key = getDayKey(d.getTime());
    const session = dailyMax.get(key);
    if (session) {
      currentMaxIndex = Math.max(currentMaxIndex, session.endWordIndex);
      result.push({
        index: currentMaxIndex,
        time: session.endTime,
        hasActivity: true,
        type: session.type
      });
    } else {
      const endOfDay = new Date(d);
      endOfDay.setHours(23, 59, 59, 999);
      result.push({
        index: currentMaxIndex,
        time: endOfDay.getTime(),
        hasActivity: false
      });
    }
  }

  return result;
}

/**
 * Rebuilds the per-day aggregates from scratch out of the raw session log.
 *
 * This is deliberately a pure function of the raw sessions rather than an
 * incremental "existing aggregate + new sessions" merge. The incremental form
 * was not idempotent: two overlapping aggregation runs each minted a fresh
 * `crypto.randomUUID()` document for the same day, so Firestore saw two
 * non-conflicting writes and kept both. The next run then folded *all* of the
 * duplicates back into one group and summed them, multiplying the totals.
 *
 * The document id is the session key (book + local day + type), so concurrent
 * runs converge on the same document and repeated runs produce the same value.
 */
export function buildAggregatedSessions(rawSessions: ReadingSession[]): ReadingSession[] {
  const groups = new Map<string, ReadingSession[]>();
  for (const s of rawSessions) {
    const key = getSessionKey(s);
    const group = groups.get(key);
    if (group) {
      group.push(s);
    } else {
      groups.set(key, [s]);
    }
  }

  const aggregated: ReadingSession[] = [];
  for (const [key, group] of groups) {
    const first = [...group].sort((a, b) => a.startTime - b.startTime)[0];
    aggregated.push({
      id: key,
      bookId: first.bookId,
      bookTitle: first.bookTitle,
      startTime: first.startTime,
      endTime: Math.max(...group.map(s => s.endTime)),
      startWordIndex: Math.min(...group.map(s => s.startWordIndex)),
      endWordIndex: Math.max(...group.map(s => s.endWordIndex)),
      wordsRead: group.reduce((acc, s) => acc + getSessionWordsRead(s), 0),
      durationSeconds: group.reduce((acc, s) => acc + s.durationSeconds, 0),
      type: (first.type || 'reading') as ReadingSession['type']
    });
  }

  return aggregated.sort((a, b) => b.startTime - a.startTime);
}

function isSameAggregate(a: ReadingSession | undefined, b: ReadingSession): boolean {
  return !!a
    && a.startTime === b.startTime
    && a.endTime === b.endTime
    && a.startWordIndex === b.startWordIndex
    && a.endWordIndex === b.endWordIndex
    && a.wordsRead === b.wordsRead
    && a.durationSeconds === b.durationSeconds
    && a.bookTitle === b.bookTitle;
}

/**
 * Diffs the stored aggregates against what the raw sessions say they should be.
 *
 * `deleteIds` covers both days whose raw sessions have since been removed and
 * the legacy random-UUID duplicates written before ids were derived from the
 * session key, so running this repairs an inflated collection in place.
 */
export function getAggregationPlan(
  existingAggregated: ReadingSession[],
  rawSessions: ReadingSession[]
): { deleteIds: string[], upsertSessions: ReadingSession[], sessions: ReadingSession[] } {
  const sessions = buildAggregatedSessions(rawSessions);
  const desiredById = new Map(sessions.map(s => [s.id, s]));
  const existingById = new Map(existingAggregated.map(s => [s.id, s]));

  const deleteIds = existingAggregated
    .map(s => s.id)
    .filter(id => !desiredById.has(id));

  const upsertSessions = sessions.filter(s => !isSameAggregate(existingById.get(s.id), s));

  return { deleteIds, upsertSessions, sessions };
}

/**
 * Incrementally folds a single newly logged session into the in-memory daily
 * aggregates list (O(n) over ~200 daily aggregates instead of scanning thousands
 * of raw session docs). Keeps Stats live and offline-accurate during reading;
 * the authoritative full rebuild still runs once in the background at startup.
 */
export function mergeSessionIntoAggregates(
  existingAggregates: ReadingSession[],
  incoming: Omit<ReadingSession, 'id'>
): ReadingSession[] {
  const key = getSessionKey({ ...incoming, id: '' });
  const words = incoming.wordsRead || Math.max(0, incoming.endWordIndex - incoming.startWordIndex);
  const idx = existingAggregates.findIndex(s => s.id === key);

  if (idx === -1) {
    const created: ReadingSession = {
      ...incoming,
      id: key,
      wordsRead: words,
      type: (incoming.type || 'reading') as ReadingSession['type'],
    };
    return [created, ...existingAggregates].sort((a, b) => b.startTime - a.startTime);
  }

  const prev = existingAggregates[idx];
  const updated: ReadingSession = {
    ...prev,
    startTime: Math.min(prev.startTime, incoming.startTime),
    endTime: Math.max(prev.endTime, incoming.endTime),
    startWordIndex: Math.min(prev.startWordIndex, incoming.startWordIndex),
    endWordIndex: Math.max(prev.endWordIndex, incoming.endWordIndex),
    wordsRead: getSessionWordsRead(prev) + words,
    durationSeconds: prev.durationSeconds + incoming.durationSeconds,
    bookTitle: incoming.bookTitle || prev.bookTitle,
  };

  const next = [...existingAggregates];
  next[idx] = updated;
  return next.sort((a, b) => b.startTime - a.startTime);
}
