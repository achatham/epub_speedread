import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useReadingSession } from './useReadingSession';
import { useReaderStore } from '../stores/useReaderStore';
import { useLibraryStore } from '../stores/useLibraryStore';
import { useSettingsStore } from '../stores/useSettingsStore';

// Mock storage provider
const mockStorageProvider = {
    logReadingSession: vi.fn().mockResolvedValue(undefined),
    aggregateSessions: vi.fn().mockResolvedValue([]),
    getAggregatedSessions: vi.fn().mockResolvedValue([]),
    updateBookStats: vi.fn().mockResolvedValue(undefined),
};

describe('useReadingSession Paginated Word Counting', () => {
    beforeEach(() => {
        vi.clearAllMocks();

        // Setup initial store states
        useReaderStore.setState({
            isPlaying: false,
            isHoldPaused: false,
            isChapterBreak: false,
            currentIndex: 0,
            words: Array(1000).fill({ text: 'word' }),
            bookTitle: 'Test Book',
            isReadingAloud: false,
            currentBookId: 'test-book-id',
        });

        useLibraryStore.setState({
            library: [{ id: 'test-book-id', meta: { title: 'Test Book' }, progress: { cumulativeWordsRead: 0, cumulativeExpectedWords: 0, cumulativeDurationSeconds: 0 } } as any],
        });

        useSettingsStore.setState({
            wpm: 300,
            rsvpSettings: {} as any,
        });
    });

    it('should count words when navigating forward in paginated mode', async () => {
        const { unmount } = renderHook(() => useReadingSession(mockStorageProvider as any));

        // Initial state: index 0
        act(() => {
            useReaderStore.setState({ currentIndex: 100 });
        });

        // Trigger session save via unmount (which triggers the cleanup effects)
        unmount();

        const totalWordsRead = mockStorageProvider.logReadingSession.mock.calls
            .filter(call => call[0].type === 'paginated')
            .reduce((acc, call) => acc + call[0].wordsRead, 0);

        expect(totalWordsRead).toBe(100);
    });

    it('should NOT double-count words when navigating forward, backward, and forward again', async () => {
        const { unmount } = renderHook(() => useReadingSession(mockStorageProvider as any));

        // Navigate forward: 0 -> 100 (+100)
        act(() => {
            useReaderStore.setState({ currentIndex: 100 });
        });

        // Navigate backward: 100 -> 0 (should be +0)
        act(() => {
            useReaderStore.setState({ currentIndex: 0 });
        });

        // Navigate forward again: 0 -> 100 (should be +0 as we already read up to 100)
        act(() => {
            useReaderStore.setState({ currentIndex: 100 });
        });

        unmount();

        const totalWordsRead = mockStorageProvider.logReadingSession.mock.calls
            .filter(call => call[0].type === 'paginated')
            .reduce((acc, call) => acc + call[0].wordsRead, 0);

        expect(totalWordsRead).toBe(100);
    });

    it('should count additional words when navigating past the furthest point reached', async () => {
        const { unmount } = renderHook(() => useReadingSession(mockStorageProvider as any));

        // 0 -> 100 (+100)
        act(() => {
            useReaderStore.setState({ currentIndex: 100 });
        });

        // 100 -> 50 (+0)
        act(() => {
            useReaderStore.setState({ currentIndex: 50 });
        });

        // 50 -> 150 (+50, because 150 - 100 = 50)
        act(() => {
            useReaderStore.setState({ currentIndex: 150 });
        });

        unmount();

        const totalWordsRead = mockStorageProvider.logReadingSession.mock.calls
            .filter(call => call[0].type === 'paginated')
            .reduce((acc, call) => acc + call[0].wordsRead, 0);

        expect(totalWordsRead).toBe(150);
    });
});

describe('useReadingSession Paginated Session Timing', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();

        useReaderStore.setState({
            isPlaying: false,
            isHoldPaused: false,
            isChapterBreak: false,
            currentIndex: 0,
            words: Array(1000).fill({ text: 'word' }),
            bookTitle: 'Test Book',
            isReadingAloud: false,
            currentBookId: 'test-book-id',
        });

        useLibraryStore.setState({
            library: [{ id: 'test-book-id', meta: { title: 'Test Book' }, progress: { cumulativeWordsRead: 0, cumulativeExpectedWords: 0, cumulativeDurationSeconds: 0 } } as any],
        });

        useSettingsStore.setState({ wpm: 300, rsvpSettings: {} as any });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('logs the real start of the reading stretch, not endTime minus duration', () => {
        const start = Date.now();
        const setVisibility = (state: 'visible' | 'hidden') => {
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
            document.dispatchEvent(new Event('visibilitychange'));
        };
        setVisibility('visible');

        const { unmount } = renderHook(() => useReadingSession(mockStorageProvider as any));

        // A page turn a minute in flushes the first chunk and starts a new one.
        act(() => {
            vi.setSystemTime(start + 60_000);
            useReaderStore.setState({ currentIndex: 100 });
        });

        // The app is backgrounded for ten minutes, which doesn't count as
        // reading, then a page is turned a minute after coming back.
        act(() => {
            vi.setSystemTime(start + 120_000);
            setVisibility('hidden');
        });
        act(() => {
            vi.setSystemTime(start + 720_000);
            setVisibility('visible');
        });
        act(() => {
            vi.setSystemTime(start + 780_000);
            useReaderStore.setState({ currentIndex: 200 });
        });
        unmount();

        const paginated = mockStorageProvider.logReadingSession.mock.calls
            .map(c => c[0])
            .filter(s => s.type === 'paginated');

        expect(paginated[0]).toMatchObject({ startTime: start, endTime: start + 60_000, durationSeconds: 60 });

        // The second chunk spans 1m–13m but only two of those minutes were
        // active. Deriving the start from the duration would have claimed the
        // reading happened at 11m, ten minutes after it began.
        const second = paginated[1];
        expect(second.startTime).toBe(start + 60_000);
        expect(second.endTime).toBe(start + 780_000);
        expect(second.durationSeconds).toBe(120);
    });
});

describe('useReadingSession Trace Active-Only Timing & Mode Separation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();

        useReaderStore.setState({
            isPlaying: false,
            isHoldPaused: false,
            isChapterBreak: false,
            currentIndex: 0,
            words: Array(1000).fill({ text: 'word' }),
            bookTitle: 'Test Book',
            isReadingAloud: false,
            currentBookId: 'test-book-id',
        });

        useLibraryStore.setState({
            library: [{ id: 'test-book-id', meta: { title: 'Test Book' }, progress: { cumulativeWordsRead: 0, cumulativeExpectedWords: 0, cumulativeDurationSeconds: 0 } } as any],
        });

        useSettingsStore.setState({
            wpm: 300,
            readingMode: 'trace',
            rsvpSettings: {} as any,
        });
    });

    afterEach(() => {
        useSettingsStore.setState({ readingMode: 'rsvp' });
        vi.useRealTimers();
    });

    it('counts only active movement intervals in Trace mode and ignores idle pauses', () => {
        const start = Date.now();
        const { unmount } = renderHook(() => useReadingSession(mockStorageProvider as any));

        // 2 minutes of idle time before touching anything must NOT count.
        act(() => {
            vi.setSystemTime(start + 120_000);
            useReaderStore.setState({ currentIndex: 10 });
        });
        // Active line steps 3 seconds apart (+3s, +3s = 6s active).
        act(() => {
            vi.setSystemTime(start + 123_000);
            useReaderStore.setState({ currentIndex: 20 });
        });
        act(() => {
            vi.setSystemTime(start + 126_000);
            useReaderStore.setState({ currentIndex: 30 });
        });
        // 3 minutes idle in the middle (> 15s gap) must NOT count.
        act(() => {
            vi.setSystemTime(start + 306_000);
            useReaderStore.setState({ currentIndex: 40 });
        });
        // One more active step 4 seconds later (+4s => total 10s active).
        act(() => {
            vi.setSystemTime(start + 310_000);
            useReaderStore.setState({ currentIndex: 50 });
        });
        // Another 2 minutes idle before closing must NOT count.
        act(() => {
            vi.setSystemTime(start + 430_000);
        });
        unmount();

        const traceSessions = mockStorageProvider.logReadingSession.mock.calls
            .map(c => c[0])
            .filter(s => s.type === 'trace');
        expect(traceSessions).toHaveLength(1);
        expect(traceSessions[0].wordsRead).toBe(50);
        expect(traceSessions[0].durationSeconds).toBe(10);
    });

    it('logs nothing in Trace mode when user sits idle without interacting', () => {
        const start = Date.now();
        const { unmount } = renderHook(() => useReadingSession(mockStorageProvider as any));

        act(() => {
            vi.setSystemTime(start + 180_000);
        });
        unmount();

        expect(mockStorageProvider.logReadingSession).not.toHaveBeenCalled();
    });

    it('logs Spotlight playback under type "spotlight" separately from RSVP', () => {
        const start = Date.now();
        useSettingsStore.setState({ readingMode: 'spotlight' });
        const { unmount } = renderHook(() => useReadingSession(mockStorageProvider as any));

        act(() => {
            useReaderStore.setState({ isPlaying: true, currentIndex: 0 });
        });
        act(() => {
            vi.setSystemTime(start + 3_000);
            useReaderStore.setState({ currentIndex: 12 });
        });
        act(() => {
            vi.setSystemTime(start + 6_000);
            useReaderStore.setState({ currentIndex: 24 });
        });
        act(() => {
            useReaderStore.setState({ isPlaying: false });
        });
        unmount();

        const spotlightSessions = mockStorageProvider.logReadingSession.mock.calls
            .map(c => c[0])
            .filter(s => s.type === 'spotlight');
        expect(spotlightSessions).toHaveLength(1);
        expect(spotlightSessions[0].wordsRead).toBe(25);
        expect(spotlightSessions[0].durationSeconds).toBe(6);
    });
});

describe('useReadingSession RSVP stop, mid-playback library updates, and periodic save', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();

        useReaderStore.setState({
            isPlaying: false,
            isHoldPaused: false,
            isChapterBreak: false,
            currentIndex: 0,
            words: Array(1000).fill({ text: 'word' }),
            bookTitle: 'Test Book',
            isReadingAloud: false,
            currentBookId: 'test-book-id',
        });

        useLibraryStore.setState({
            library: [{
                id: 'test-book-id',
                meta: { title: 'Test Book' },
                progress: { cumulativeWordsRead: 0, cumulativeExpectedWords: 0, cumulativeDurationSeconds: 0 },
            } as any],
            sessions: [],
        });

        useSettingsStore.setState({
            wpm: 300,
            readingMode: 'rsvp',
            rsvpSettings: {} as any,
        });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('calls updateBookStats with non-zero cumulative words and expected words on RSVP stop', async () => {
        const start = Date.now();
        const { unmount } = renderHook(() => useReadingSession(mockStorageProvider as any));

        act(() => {
            useReaderStore.setState({ isPlaying: true, currentIndex: 0 });
        });
        act(() => {
            vi.setSystemTime(start + 3_000);
            useReaderStore.setState({ currentIndex: 1 });
        });
        act(() => {
            vi.setSystemTime(start + 6_000);
            useReaderStore.setState({ currentIndex: 2 });
        });
        act(() => {
            useReaderStore.setState({ isPlaying: false });
        });

        await Promise.resolve();
        unmount();

        expect(mockStorageProvider.logReadingSession).toHaveBeenCalledTimes(1);
        expect(mockStorageProvider.updateBookStats).toHaveBeenCalledTimes(1);
        const [bookId, stats] = mockStorageProvider.updateBookStats.mock.calls[0];
        expect(bookId).toBe('test-book-id');
        expect(stats.cumulativeWordsRead).toBe(3);
        expect(stats.cumulativeExpectedWords).toBeGreaterThan(0);
        expect(stats.cumulativeDurationSeconds).toBe(6);
    });

    it('does not add phantom words when library updates mid-playback', () => {
        const start = Date.now();
        const { unmount } = renderHook(() => useReadingSession(mockStorageProvider as any));

        act(() => {
            useReaderStore.setState({ isPlaying: true, currentIndex: 0 });
        });
        act(() => {
            vi.setSystemTime(start + 2_000);
            useReaderStore.setState({ currentIndex: 1 });
        });
        act(() => {
            useLibraryStore.setState({
                library: [{
                    id: 'test-book-id',
                    meta: { title: 'Test Book' },
                    progress: { cumulativeWordsRead: 10, cumulativeExpectedWords: 10, cumulativeDurationSeconds: 20 },
                } as any],
            });
        });
        act(() => {
            vi.setSystemTime(start + 6_000);
            useReaderStore.setState({ isPlaying: false });
        });
        unmount();

        const rsvpSessions = mockStorageProvider.logReadingSession.mock.calls
            .map(c => c[0])
            .filter(s => s.type === 'rsvp');
        expect(rsvpSessions).toHaveLength(1);
        expect(rsvpSessions[0].wordsRead).toBe(2);
    });

    it('updates sessions state and calls updateBookStats on periodic 60s save', async () => {
        const start = Date.now();
        const { unmount } = renderHook(() => useReadingSession(mockStorageProvider as any));

        act(() => {
            useReaderStore.setState({ isPlaying: true, currentIndex: 0 });
        });
        act(() => {
            vi.setSystemTime(start + 30_000);
            useReaderStore.setState({ currentIndex: 1 });
        });
        expect(mockStorageProvider.logReadingSession).not.toHaveBeenCalled();

        act(() => {
            vi.setSystemTime(start + 61_000);
            useReaderStore.setState({ currentIndex: 2 });
        });

        await Promise.resolve();
        unmount();

        expect(mockStorageProvider.logReadingSession).toHaveBeenCalledTimes(1);
        expect(mockStorageProvider.updateBookStats).toHaveBeenCalledTimes(1);
        expect(useLibraryStore.getState().sessions.length).toBeGreaterThan(0);
        const totalLoggedWords = useLibraryStore.getState().sessions.reduce((sum, s) => sum + s.wordsRead, 0);
        expect(totalLoggedWords).toBe(3);
    });
});
