import { useEffect, useRef, useState } from 'react';
import type { FirestoreStorage, ReadingSession, SessionType } from '../utils/storage';
import { calculateRsvpMultiplier } from '../utils/text-processing';
import { mergeSessionIntoAggregates } from '../utils/stats';
import { useReaderStore } from '../stores/useReaderStore';
import { useLibraryStore } from '../stores/useLibraryStore';
import { useSettingsStore } from '../stores/useSettingsStore';

function commitSession(
    storageProvider: FirestoreStorage,
    payload: Omit<ReadingSession, 'id'>,
    expectedWords: number,
    durationSecondsForStats: number
) {
    useLibraryStore.getState().setSessions(prev => mergeSessionIntoAggregates(prev, payload));

    const bookRecord = useLibraryStore.getState().library.find(b => b.id === payload.bookId);
    const nextStats = bookRecord
        ? {
            cumulativeWordsRead: (bookRecord.progress.cumulativeWordsRead || 0) + payload.wordsRead,
            cumulativeExpectedWords: (bookRecord.progress.cumulativeExpectedWords || 0) + expectedWords,
            cumulativeDurationSeconds: (bookRecord.progress.cumulativeDurationSeconds || 0) + durationSecondsForStats,
        }
        : null;

    if (nextStats) {
        useLibraryStore.getState().setLibrary(prev => prev.map(b => b.id === payload.bookId ? {
            ...b,
            progress: {
                ...b.progress,
                ...nextStats,
            }
        } : b));
    }

    storageProvider.logReadingSession(payload)
        .then(() => nextStats ? storageProvider.updateBookStats(payload.bookId, nextStats) : undefined)
        .catch(err => console.error("Failed to save reading session", err));
}

export function useReadingSession(storageProvider: FirestoreStorage | null) {
    const isPlaying = useReaderStore(state => state.isPlaying);
    const isHoldPaused = useReaderStore(state => state.isHoldPaused);
    const isChapterBreak = useReaderStore(state => state.isChapterBreak);
    const currentIndex = useReaderStore(state => state.currentIndex);
    const bookTitle = useReaderStore(state => state.bookTitle);
    const isReadingAloud = useReaderStore(state => state.isReadingAloud);
    const currentBookId = useReaderStore(state => state.currentBookId);

    const readingMode = useSettingsStore(state => state.readingMode);

    const activePlaybackType: 'rsvp' | 'spotlight' = readingMode === 'spotlight' ? 'spotlight' : 'rsvp';
    const activeStaticType: 'paginated' | 'trace' = readingMode === 'trace' ? 'trace' : 'paginated';

    // Active Playback (RSVP / Spotlight) Session Refs
    const sessionStartTimeRef = useRef<number | null>(null);
    const sessionTypeRef = useRef<'rsvp' | 'spotlight'>('rsvp');
    const lastRsvpIndexRef = useRef<number>(currentIndex);
    const lastCountedRsvpIndexRef = useRef<number | null>(null);
    const sessionBookIdRef = useRef<string | null>(null);
    const sessionBookTitleRef = useRef<string>('');
    const wordsReadInSessionRef = useRef<number>(0);
    const multipliersSumInSessionRef = useRef<number>(0);
    const sessionStartIndexRef = useRef<number | null>(null);
    const lastSessionSaveTimeRef = useRef<number>(0);

    const fullSessionStartTimeRef = useRef<number | null>(null);
    const totalWordsInFullSessionRef = useRef<number>(0);

    // Static Page (Paginated / Trace) Session Refs
    const paginatedSessionStartTimeRef = useRef<number | null>(null);
    const paginatedSessionTypeRef = useRef<'paginated' | 'trace'>('paginated');
    const paginatedWordsReadRef = useRef<number>(0);
    const paginatedSessionStartIndexRef = useRef<number | null>(null);
    const lastPaginatedIndexRef = useRef<number>(currentIndex);
    const lastPaginatedSaveTimeRef = useRef<number>(0);
    const paginatedBookIdRef = useRef<string | null>(null);
    const paginatedBookTitleRef = useRef<string>('');
    const paginatedMaxIndexReachedRef = useRef<number>(currentIndex);

    // Wall-clock start of the stretch of paginated/trace reading currently being
    // accumulated. Distinct from paginatedSessionStartTimeRef, which restarts
    // on every visibility change: this is what gets logged as the session's
    // startTime so the record lands where the reading actually happened.
    const paginatedWindowStartTimeRef = useRef<number | null>(null);

    const [isDocumentVisible, setIsDocumentVisible] = useState(document.visibilityState === 'visible');
    const lastInteractionTimeRef = useRef<number>(0);
    const paginatedAccumulatedDurationMsRef = useRef<number>(0);
    // Trace mode counts only active word/line movement time, dropping any idle
    // pause longer than TRACE_ACTIVE_GAP_MS instead of using the 5-minute page idle buffer.
    const traceActiveDurationMsRef = useRef<number>(0);
    const lastTraceMoveTimeRef = useRef<number | null>(null);

    const IDLE_BUFFER_MS = 300000; // 5 minutes (paginated)
    const TRACE_ACTIVE_GAP_MS = 15000; // 15 seconds max gap between active Trace steps

    const getEffectiveStaticDurationMs = (type: 'paginated' | 'trace') => {
        if (type === 'trace') return traceActiveDurationMsRef.current;
        if (paginatedSessionStartTimeRef.current === null) return paginatedAccumulatedDurationMsRef.current;
        const now = Date.now();
        const cappedEndTime = Math.min(now, lastInteractionTimeRef.current + IDLE_BUFFER_MS);
        const segmentDuration = Math.max(0, cappedEndTime - paginatedSessionStartTimeRef.current);
        return paginatedAccumulatedDurationMsRef.current + segmentDuration;
    };

    // Track Document Visibility
    useEffect(() => {
        const handler = () => setIsDocumentVisible(document.visibilityState === 'visible');
        document.addEventListener('visibilitychange', handler);
        return () => document.removeEventListener('visibilitychange', handler);
    }, []);

    // Track Global Interactions
    useEffect(() => {
        lastInteractionTimeRef.current = Date.now();
        const handler = () => {
            lastInteractionTimeRef.current = Date.now();
        };
        window.addEventListener('pointerdown', handler, true);
        window.addEventListener('keydown', handler, true);
        return () => {
            window.removeEventListener('pointerdown', handler, true);
            window.removeEventListener('keydown', handler, true);
        };
    }, []);

    // Keep title refs synced after async book processing
    useEffect(() => {
        if (bookTitle) {
            sessionBookTitleRef.current = bookTitle;
            paginatedBookTitleRef.current = bookTitle;
        }
    }, [bookTitle]);

    // Track Active Playback (RSVP / Spotlight) Session Start / Stop
    useEffect(() => {
        if (isPlaying && sessionStartTimeRef.current === null && currentBookId) {
            const reader = useReaderStore.getState();
            const now = Date.now();
            sessionStartTimeRef.current = now;
            sessionTypeRef.current = activePlaybackType;
            fullSessionStartTimeRef.current = now;
            sessionStartIndexRef.current = reader.currentIndex;
            lastRsvpIndexRef.current = reader.currentIndex;
            lastCountedRsvpIndexRef.current = null;
            wordsReadInSessionRef.current = 0;
            totalWordsInFullSessionRef.current = 0;
            multipliersSumInSessionRef.current = 0;
            lastSessionSaveTimeRef.current = now;
            sessionBookIdRef.current = currentBookId;
            sessionBookTitleRef.current = reader.bookTitle;
        } else if (!isPlaying && sessionStartTimeRef.current !== null && storageProvider && sessionBookIdRef.current) {
            // Capture all session values before clearing refs
            const now = Date.now();
            const savedBookId = sessionBookIdRef.current;
            const savedTitle = sessionBookTitleRef.current;
            const savedStartTime = sessionStartTimeRef.current;
            const savedStartIndex = sessionStartIndexRef.current || 0;
            const savedEndIndex = lastRsvpIndexRef.current;
            const savedWordsRead = wordsReadInSessionRef.current;
            const savedExpectedWords = multipliersSumInSessionRef.current;
            const sessionType: SessionType = sessionTypeRef.current;
            const durationMs = now - savedStartTime;
            const fullDurationMs = now - (fullSessionStartTimeRef.current || savedStartTime);
            const totalWordsRead = totalWordsInFullSessionRef.current;
            const wpm = useSettingsStore.getState().wpm;

            sessionStartTimeRef.current = null;
            wordsReadInSessionRef.current = 0;
            multipliersSumInSessionRef.current = 0;
            fullSessionStartTimeRef.current = null;
            totalWordsInFullSessionRef.current = 0;
            sessionBookIdRef.current = null;
            lastCountedRsvpIndexRef.current = null;

            if (totalWordsRead > 0 && fullDurationMs > 0) {
                const durationSeconds = Math.round(fullDurationMs / 1000);
                const effectiveWpm = Math.round((totalWordsRead / (fullDurationMs / 1000)) * 60);
                console.log(`[${sessionType.toUpperCase()} Session] Finished:
- Duration: ${durationSeconds}s
- Words: ${totalWordsRead}
- Desired WPM: ${wpm}
- Effective WPM: ${effectiveWpm}`);
            }

            // Only save if duration > 5 seconds
            if (durationMs > 5000 && savedWordsRead > 0) {
                const durationSeconds = Math.round(durationMs / 1000);
                commitSession(
                    storageProvider,
                    {
                        bookId: savedBookId,
                        bookTitle: savedTitle,
                        startTime: savedStartTime,
                        endTime: now,
                        durationSeconds,
                        startWordIndex: savedStartIndex,
                        endWordIndex: savedEndIndex,
                        wordsRead: savedWordsRead,
                        type: sessionType,
                    },
                    savedExpectedWords,
                    durationSeconds
                );
            }
        }
    }, [isPlaying, activePlaybackType, currentBookId, storageProvider]);

    // Track words read and multipliers (handles both single-word and line-at-a-time steps)
    useEffect(() => {
        if (isPlaying && !isHoldPaused && !isChapterBreak) {
            // Avoid double-counting the same index when unrelated deps change, while
            // still counting the starting word when playback first begins (ref is null).
            if (lastCountedRsvpIndexRef.current === currentIndex) return;

            const { words } = useReaderStore.getState();
            const { rsvpSettings } = useSettingsStore.getState();
            const prevIndex = lastRsvpIndexRef.current;
            const delta = currentIndex - prevIndex;
            const stepWords = delta > 1 && delta <= 60 ? delta : 1;

            if (delta > 1 && delta <= 60) {
                for (let i = prevIndex; i < currentIndex; i++) {
                    const wText = words[i]?.text || '';
                    const isParagraphEnd = i < words.length - 1
                        && words[i + 1]?.isParagraphStart === true;
                    multipliersSumInSessionRef.current += calculateRsvpMultiplier(wText, rsvpSettings, isParagraphEnd);
                }
            } else {
                const currentWord = words[currentIndex]?.text || '';
                const isParagraphEnd = currentIndex < words.length - 1
                    && words[currentIndex + 1]?.isParagraphStart === true;
                multipliersSumInSessionRef.current += calculateRsvpMultiplier(currentWord, rsvpSettings, isParagraphEnd);
            }

            lastRsvpIndexRef.current = currentIndex;
            lastCountedRsvpIndexRef.current = currentIndex;
            wordsReadInSessionRef.current += stepWords;
            totalWordsInFullSessionRef.current += stepWords;

            // Periodic session save every 60 seconds of active reading
            const now = Date.now();
            if (sessionStartTimeRef.current && now - lastSessionSaveTimeRef.current > 60000 && storageProvider && sessionBookIdRef.current) {
                const durationMs = now - sessionStartTimeRef.current;
                const savedWordsRead = wordsReadInSessionRef.current;
                if (savedWordsRead > 0) {
                    const durationSeconds = Math.round(durationMs / 1000);
                    const savedExpectedWords = multipliersSumInSessionRef.current;
                    const savedBookId = sessionBookIdRef.current;
                    const savedTitle = sessionBookTitleRef.current;
                    const savedStartTime = sessionStartTimeRef.current;
                    const savedStartIndex = sessionStartIndexRef.current || 0;
                    const savedEndIndex = lastRsvpIndexRef.current;
                    const savedType = sessionTypeRef.current;

                    // Reset stats for the next chunk
                    sessionStartTimeRef.current = now;
                    lastSessionSaveTimeRef.current = now;
                    sessionStartIndexRef.current = currentIndex;
                    wordsReadInSessionRef.current = 0;
                    multipliersSumInSessionRef.current = 0;

                    commitSession(
                        storageProvider,
                        {
                            bookId: savedBookId,
                            bookTitle: savedTitle,
                            startTime: savedStartTime,
                            endTime: now,
                            durationSeconds,
                            startWordIndex: savedStartIndex,
                            endWordIndex: savedEndIndex,
                            wordsRead: savedWordsRead,
                            type: savedType,
                        },
                        savedExpectedWords,
                        durationSeconds
                    );
                }
            }
        }
    }, [currentIndex, isPlaying, isHoldPaused, isChapterBreak, storageProvider]);

    // Track Static Page (Paginated / Trace) Session Lifecycle
    useEffect(() => {
        const isPaginatedMode = !isPlaying && !isReadingAloud && !!currentBookId;
        const isPaginatedTrulyActive = isPaginatedMode && isDocumentVisible;
        const modeChanged = paginatedSessionStartTimeRef.current !== null
            && paginatedSessionTypeRef.current !== activeStaticType;

        if ((!isPaginatedTrulyActive || (paginatedBookIdRef.current !== currentBookId) || modeChanged) && paginatedSessionStartTimeRef.current !== null) {
            const loggedType = paginatedSessionTypeRef.current;
            // Pausing or Stopping active segment
            if (loggedType === 'paginated') {
                const segmentDurationMs = Math.max(0, Math.min(Date.now(), lastInteractionTimeRef.current + IDLE_BUFFER_MS) - paginatedSessionStartTimeRef.current);
                paginatedAccumulatedDurationMsRef.current += segmentDurationMs;
            } else {
                // Visibility loss or pause breaks the continuous trace gesture window.
                lastTraceMoveTimeRef.current = null;
            }

            // If mode/book changed, log what we have and reset
            const isFinishingSession = !isPaginatedMode || (paginatedBookIdRef.current !== currentBookId) || modeChanged;
            const totalDurationMs = loggedType === 'trace'
                ? traceActiveDurationMsRef.current
                : paginatedAccumulatedDurationMsRef.current;
            const hasActiveTime = loggedType === 'paginated' || totalDurationMs >= 1000;

            if (isFinishingSession && storageProvider && paginatedBookIdRef.current && paginatedWordsReadRef.current > 0 && hasActiveTime) {
                const wordsRead = paginatedWordsReadRef.current;
                const durationSeconds = Math.round(totalDurationMs / 1000);
                console.log(`[${loggedType === 'trace' ? 'Trace' : 'Paginated'} Session] Finished:
- Duration: ${durationSeconds}s
- Words: ${wordsRead}`);

                const savedBookId = paginatedBookIdRef.current;
                const savedTitle = paginatedBookTitleRef.current;
                const savedStartTime = paginatedWindowStartTimeRef.current ?? (Date.now() - totalDurationMs);
                const savedStartIndex = paginatedSessionStartIndexRef.current || 0;
                const savedEndIndex = lastPaginatedIndexRef.current;

                // Reset stats as the session is officially finished
                paginatedWordsReadRef.current = 0;
                paginatedBookIdRef.current = null;
                paginatedAccumulatedDurationMsRef.current = 0;
                traceActiveDurationMsRef.current = 0;
                lastTraceMoveTimeRef.current = null;
                paginatedWindowStartTimeRef.current = null;

                commitSession(
                    storageProvider,
                    {
                        bookId: savedBookId,
                        bookTitle: savedTitle,
                        // Real start of the reading stretch, not now-minus-duration:
                        // duration excludes idle time, so deriving it would shift the
                        // session later than it happened.
                        startTime: savedStartTime,
                        endTime: Date.now(),
                        durationSeconds,
                        startWordIndex: savedStartIndex,
                        endWordIndex: savedEndIndex,
                        wordsRead,
                        type: loggedType,
                    },
                    wordsRead,
                    durationSeconds
                );
            } else if (isFinishingSession) {
                // Mode/Book changed but not enough words to log, still reset
                paginatedWordsReadRef.current = 0;
                paginatedBookIdRef.current = null;
                paginatedAccumulatedDurationMsRef.current = 0;
                traceActiveDurationMsRef.current = 0;
                lastTraceMoveTimeRef.current = null;
                paginatedWindowStartTimeRef.current = null;
            }

            paginatedSessionStartTimeRef.current = null;
        }

        if (isPaginatedTrulyActive && paginatedSessionStartTimeRef.current === null) {
            const reader = useReaderStore.getState();
            // Starting or Resuming active segment
            paginatedSessionStartTimeRef.current = Date.now();
            paginatedSessionTypeRef.current = activeStaticType;
            lastInteractionTimeRef.current = Date.now();

            // If this is a fresh start (not just a visibility resume), reset stats
            if (paginatedBookIdRef.current !== currentBookId) {
                paginatedWordsReadRef.current = 0;
                paginatedSessionStartIndexRef.current = reader.currentIndex;
                lastPaginatedIndexRef.current = reader.currentIndex;
                paginatedMaxIndexReachedRef.current = reader.currentIndex;
                lastPaginatedSaveTimeRef.current = Date.now();
                paginatedBookIdRef.current = currentBookId;
                paginatedBookTitleRef.current = reader.bookTitle;
                paginatedAccumulatedDurationMsRef.current = 0;
                traceActiveDurationMsRef.current = 0;
                lastTraceMoveTimeRef.current = null;
                paginatedWindowStartTimeRef.current = activeStaticType === 'trace' ? null : Date.now();
            }
        }
    }, [isPlaying, isReadingAloud, activeStaticType, currentBookId, storageProvider, isDocumentVisible]);

    // Track Static Page (Paginated / Trace) Words Read
    useEffect(() => {
        const isPaginatedActive = !isPlaying && !isReadingAloud && !!currentBookId && isDocumentVisible;
        if (!isPaginatedActive) return;

        const now = Date.now();
        const loggedType = paginatedSessionTypeRef.current;
        let didTurnPage = false;

        if (currentIndex !== lastPaginatedIndexRef.current) {
            lastInteractionTimeRef.current = now;

            if (loggedType === 'trace') {
                // Count only active intervals between word/line movements.
                if (paginatedWindowStartTimeRef.current === null) {
                    paginatedWindowStartTimeRef.current = now;
                    lastPaginatedSaveTimeRef.current = now;
                }
                if (lastTraceMoveTimeRef.current !== null) {
                    const gapMs = now - lastTraceMoveTimeRef.current;
                    if (gapMs > 0 && gapMs <= TRACE_ACTIVE_GAP_MS) {
                        traceActiveDurationMsRef.current += gapMs;
                    }
                }
                lastTraceMoveTimeRef.current = now;
            }

            if (currentIndex > paginatedMaxIndexReachedRef.current) {
                const delta = currentIndex - paginatedMaxIndexReachedRef.current;
                // Sanity check: if they jump more than 2000 words (approx 6-7 pages), it's probably a seek, not a page turn
                if (delta < 2000) {
                    paginatedWordsReadRef.current += delta;
                    // In Trace mode, batch writes to ~300 words (~1 page) or 60s
                    // of active movement instead of flushing every few seconds.
                    if (loggedType === 'paginated' || paginatedWordsReadRef.current >= 300) {
                        didTurnPage = true;
                    }
                }
                paginatedMaxIndexReachedRef.current = currentIndex;
            }
        }
        lastPaginatedIndexRef.current = currentIndex;

        // Periodic save for paginated/trace mode OR on page turn
        const shouldPeriodicSave = loggedType === 'trace'
            ? traceActiveDurationMsRef.current >= 60000
            : (now - lastPaginatedSaveTimeRef.current) > 60000;
        if (paginatedSessionStartTimeRef.current && (didTurnPage || shouldPeriodicSave) && storageProvider && paginatedBookIdRef.current) {
            const durationMs = getEffectiveStaticDurationMs(loggedType);
            const wordsRead = paginatedWordsReadRef.current;
            const hasActiveTime = loggedType === 'paginated' || durationMs >= 1000;
            if (wordsRead > 0 && hasActiveTime) {
                const durationSeconds = Math.round(durationMs / 1000);
                console.log(`[${loggedType === 'trace' ? 'Trace' : 'Paginated'} Session] Periodic Form Finished:
- Duration: ${durationSeconds}s
- Words: ${wordsRead}`);

                const savedBookId = paginatedBookIdRef.current;
                const savedTitle = paginatedBookTitleRef.current;
                const savedStartTime = paginatedWindowStartTimeRef.current ?? (Date.now() - durationMs);
                const savedStartIndex = paginatedSessionStartIndexRef.current || 0;
                const savedEndIndex = lastPaginatedIndexRef.current;

                paginatedSessionStartTimeRef.current = now;
                lastPaginatedSaveTimeRef.current = now;
                paginatedSessionStartIndexRef.current = currentIndex;
                paginatedWordsReadRef.current = 0;
                paginatedAccumulatedDurationMsRef.current = 0;
                traceActiveDurationMsRef.current = 0;
                // The next chunk starts where this one ended, keeping the
                // logged stretches contiguous rather than overlapping.
                paginatedWindowStartTimeRef.current = loggedType === 'trace' ? null : now;

                commitSession(
                    storageProvider,
                    {
                        bookId: savedBookId,
                        bookTitle: savedTitle,
                        startTime: savedStartTime,
                        endTime: now,
                        durationSeconds,
                        startWordIndex: savedStartIndex,
                        endWordIndex: savedEndIndex,
                        wordsRead,
                        type: loggedType,
                    },
                    wordsRead,
                    durationSeconds
                );
            }
        }
    }, [currentIndex, isPlaying, isReadingAloud, currentBookId, storageProvider, isDocumentVisible]);

    // Flush any unsaved active or static reading stretch on unmount so short
    // reading stretches aren't dropped on close/navigation.
    const latestStorageRef = useRef(storageProvider);
    useEffect(() => {
        latestStorageRef.current = storageProvider;
    }, [storageProvider]);

    useEffect(() => {
        return () => {
            const sp = latestStorageRef.current;
            if (!sp) return;

            const now = Date.now();
            if (sessionStartTimeRef.current !== null && sessionBookIdRef.current && wordsReadInSessionRef.current > 0) {
                const durationMs = now - sessionStartTimeRef.current;
                if (durationMs > 5000) {
                    const durationSeconds = Math.round(durationMs / 1000);
                    commitSession(
                        sp,
                        {
                            bookId: sessionBookIdRef.current,
                            bookTitle: sessionBookTitleRef.current,
                            startTime: sessionStartTimeRef.current,
                            endTime: now,
                            durationSeconds,
                            startWordIndex: sessionStartIndexRef.current || 0,
                            endWordIndex: lastRsvpIndexRef.current,
                            wordsRead: wordsReadInSessionRef.current,
                            type: sessionTypeRef.current,
                        },
                        multipliersSumInSessionRef.current,
                        durationSeconds
                    );
                }
                sessionStartTimeRef.current = null;
                wordsReadInSessionRef.current = 0;
                multipliersSumInSessionRef.current = 0;
                fullSessionStartTimeRef.current = null;
                totalWordsInFullSessionRef.current = 0;
                sessionBookIdRef.current = null;
                lastCountedRsvpIndexRef.current = null;
            }

            const loggedType = paginatedSessionTypeRef.current;
            const wordsRead = paginatedWordsReadRef.current;
            const savedBookId = paginatedBookIdRef.current;
            if (!savedBookId || wordsRead <= 0) return;

            const totalDurationMs = getEffectiveStaticDurationMs(loggedType);
            const hasActiveTime = loggedType === 'paginated' || totalDurationMs >= 1000;
            if (!hasActiveTime) return;

            const durationSeconds = Math.round(totalDurationMs / 1000);
            const savedTitle = paginatedBookTitleRef.current;
            const savedStartTime = paginatedWindowStartTimeRef.current ?? (now - totalDurationMs);
            const savedStartIndex = paginatedSessionStartIndexRef.current || 0;
            const savedEndIndex = lastPaginatedIndexRef.current;

            paginatedWordsReadRef.current = 0;
            traceActiveDurationMsRef.current = 0;
            paginatedAccumulatedDurationMsRef.current = 0;
            paginatedSessionStartTimeRef.current = null;
            paginatedBookIdRef.current = null;

            commitSession(
                sp,
                {
                    bookId: savedBookId,
                    bookTitle: savedTitle,
                    startTime: savedStartTime,
                    endTime: now,
                    durationSeconds,
                    startWordIndex: savedStartIndex,
                    endWordIndex: savedEndIndex,
                    wordsRead,
                    type: loggedType,
                },
                wordsRead,
                durationSeconds
            );
        };
    }, []);

    return {};
}
