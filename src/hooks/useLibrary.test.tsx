import { renderHook, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useLibrary } from './useLibrary';
import { useLibraryStore } from '../stores/useLibraryStore';
import type { BookRecord, FirestoreStorage } from '../utils/storage';

vi.mock('../utils/firebase', () => ({
    storage: null,
}));

function makeBook(id: string, title = 'Test Book'): BookRecord {
    return {
        id,
        meta: { title, addedAt: 1000, extension: 'epub', totalWords: 1000 },
        progress: { wordIndex: 0, lastReadAt: 1000 },
        settings: { wpm: 300 },
        analysis: { realEndIndex: 1000 },
        storage: {},
    } as BookRecord;
}

describe('useLibrary loading lifecycle', () => {
    beforeEach(() => {
        useLibraryStore.setState({
            library: [],
            sessions: [],
            isLoadingLibrary: true,
        });
    });

    it('keeps isLoadingLibrary true while loading books after storageProvider becomes available', async () => {
        let resolveBooks!: (books: BookRecord[]) => void;
        const booksPromise = new Promise<BookRecord[]>((resolve) => {
            resolveBooks = resolve;
        });

        const getAllBooks = vi.fn(() => booksPromise);
        const provider = {
            getAllBooks,
            pruneImplausibleSessions: vi.fn().mockResolvedValue(0),
            aggregateSessions: vi.fn().mockResolvedValue([]),
        } as unknown as FirestoreStorage;

        const handleSelectBook = vi.fn();

        const { rerender } = renderHook(
            ({ storageProvider, isSettingsLoading, lastBookId }) =>
                useLibrary(storageProvider, null, handleSelectBook, isSettingsLoading, lastBookId),
            {
                initialProps: {
                    storageProvider: null as FirestoreStorage | null,
                    isSettingsLoading: true,
                    lastBookId: undefined as string | null | undefined,
                },
            }
        );

        // Before auth resolves, no provider is available.
        expect(useLibraryStore.getState().isLoadingLibrary).toBe(false);

        // Auth resolves and provides a storageProvider.
        rerender({
            storageProvider: provider,
            isSettingsLoading: true,
            lastBookId: undefined,
        });

        // Must immediately switch back to loading before books resolve.
        expect(useLibraryStore.getState().isLoadingLibrary).toBe(true);

        // Settings finish loading while library is still pending.
        rerender({
            storageProvider: provider,
            isSettingsLoading: false,
            lastBookId: null,
        });

        // Must NOT flash empty library state or refetch redundantly.
        expect(useLibraryStore.getState().isLoadingLibrary).toBe(true);
        expect(getAllBooks).toHaveBeenCalledTimes(1);

        // Now books finish loading.
        await act(async () => {
            resolveBooks([makeBook('book-1', 'Dune')]);
        });

        await waitFor(() => {
            expect(useLibraryStore.getState().isLoadingLibrary).toBe(false);
        });
        expect(useLibraryStore.getState().library).toHaveLength(1);
        expect(useLibraryStore.getState().library[0].id).toBe('book-1');
    });

    it('auto-opens lastBookId once both settings and library finish loading', async () => {
        const getAllBooks = vi.fn().mockResolvedValue([makeBook('book-1'), makeBook('book-2')]);
        const provider = {
            getAllBooks,
            pruneImplausibleSessions: vi.fn().mockResolvedValue(0),
            aggregateSessions: vi.fn().mockResolvedValue([]),
        } as unknown as FirestoreStorage;

        const handleSelectBook = vi.fn();

        const { rerender } = renderHook(
            ({ isSettingsLoading, lastBookId }) =>
                useLibrary(provider, null, handleSelectBook, isSettingsLoading, lastBookId),
            {
                initialProps: {
                    isSettingsLoading: true,
                    lastBookId: undefined as string | null | undefined,
                },
            }
        );

        await waitFor(() => {
            expect(useLibraryStore.getState().isLoadingLibrary).toBe(false);
        });
        expect(handleSelectBook).not.toHaveBeenCalled();

        rerender({
            isSettingsLoading: false,
            lastBookId: 'book-2',
        });

        await waitFor(() => {
            expect(handleSelectBook).toHaveBeenCalledWith('book-2');
        });
        expect(getAllBooks).toHaveBeenCalledTimes(1);
    });

    it('ignores stale load results when storageProvider changes', async () => {
        let resolveFirst!: (books: BookRecord[]) => void;
        const firstPromise = new Promise<BookRecord[]>((resolve) => {
            resolveFirst = resolve;
        });

        const firstProvider = {
            getAllBooks: vi.fn(() => firstPromise),
            pruneImplausibleSessions: vi.fn().mockResolvedValue(0),
            aggregateSessions: vi.fn().mockResolvedValue([]),
        } as unknown as FirestoreStorage;

        const secondProvider = {
            getAllBooks: vi.fn().mockResolvedValue([makeBook('new-book', 'New Book')]),
            pruneImplausibleSessions: vi.fn().mockResolvedValue(0),
            aggregateSessions: vi.fn().mockResolvedValue([]),
        } as unknown as FirestoreStorage;

        const { rerender } = renderHook(
            ({ storageProvider }) =>
                useLibrary(storageProvider, null, vi.fn(), false, null),
            { initialProps: { storageProvider: firstProvider } }
        );

        rerender({ storageProvider: secondProvider });

        await waitFor(() => {
            expect(useLibraryStore.getState().library.map((b) => b.id)).toEqual(['new-book']);
            expect(useLibraryStore.getState().isLoadingLibrary).toBe(false);
        });

        await act(async () => {
            resolveFirst([makeBook('stale-book', 'Stale Book')]);
        });

        expect(useLibraryStore.getState().library.map((b) => b.id)).toEqual(['new-book']);
    });

    it('loads cached and fresh aggregatedSessions on startup without scanning raw sessions', async () => {
        let resolveServerAgg!: (sessions: any[]) => void;
        const serverAggPromise = new Promise<any[]>((resolve) => {
            resolveServerAgg = resolve;
        });

        const pruneImplausibleSessions = vi.fn().mockResolvedValue(0);
        const aggregateSessions = vi.fn().mockResolvedValue([]);
        const recordStartupTiming = vi.fn();
        const provider = {
            getAllBooks: vi.fn().mockResolvedValue([makeBook('book-1', 'Fast Book')]),
            getCachedAggregatedSessions: vi.fn().mockResolvedValue([{ id: 'cached-s1' }]),
            getAggregatedSessions: vi.fn(() => serverAggPromise),
            pruneImplausibleSessions,
            aggregateSessions,
            recordStartupTiming,
        } as unknown as FirestoreStorage;

        renderHook(() => useLibrary(provider, null, vi.fn(), false, null, 0));

        // UI is unblocked as soon as books resolve, and cached aggregates populate immediately.
        await waitFor(() => {
            expect(useLibraryStore.getState().isLoadingLibrary).toBe(false);
            expect(useLibraryStore.getState().library.map((b) => b.id)).toEqual(['book-1']);
            expect(useLibraryStore.getState().sessions).toHaveLength(1);
        });
        expect(recordStartupTiming).toHaveBeenCalledWith(
            expect.objectContaining({
                event: 'getAllBooks',
                meta: expect.objectContaining({ bookCount: 1, source: 'server' }),
            })
        );
        expect(recordStartupTiming).toHaveBeenCalledWith(
            expect.objectContaining({
                event: 'loadAggregatedSessions',
                meta: expect.objectContaining({ aggregates: 1, source: 'cache' }),
            })
        );

        // Fresh aggregates replace cached ones without touching raw sessions.
        await act(async () => {
            resolveServerAgg([{ id: 'fresh-s1' }, { id: 'fresh-s2' }]);
        });
        await waitFor(() => {
            expect(useLibraryStore.getState().sessions).toHaveLength(2);
        });
        expect(pruneImplausibleSessions).not.toHaveBeenCalled();
        expect(aggregateSessions).not.toHaveBeenCalled();
        expect(recordStartupTiming).toHaveBeenCalledWith(
            expect.objectContaining({
                event: 'loadAggregatedSessions',
                meta: expect.objectContaining({ aggregates: 2, source: 'server' }),
            })
        );
    });

    it('renders cached books immediately and refreshes from server in background', async () => {
        let resolveServer!: (books: BookRecord[]) => void;
        const serverPromise = new Promise<BookRecord[]>((resolve) => {
            resolveServer = resolve;
        });

        const recordStartupTiming = vi.fn();
        const provider = {
            getCachedBooks: vi.fn().mockResolvedValue([makeBook('cached-book', 'Cached Title')]),
            getAllBooks: vi.fn(() => serverPromise),
            pruneImplausibleSessions: vi.fn().mockResolvedValue(0),
            aggregateSessions: vi.fn().mockResolvedValue([]),
            recordStartupTiming,
        } as unknown as FirestoreStorage;

        renderHook(() => useLibrary(provider, null, vi.fn(), false, null, 0));

        await waitFor(() => {
            expect(useLibraryStore.getState().isLoadingLibrary).toBe(false);
            expect(useLibraryStore.getState().library.map((b) => b.meta.title)).toEqual(['Cached Title']);
        });
        expect(recordStartupTiming).toHaveBeenCalledWith(
            expect.objectContaining({
                event: 'getAllBooks',
                meta: expect.objectContaining({ bookCount: 1, source: 'cache' }),
            })
        );

        await act(async () => {
            resolveServer([makeBook('cached-book', 'Fresh Title')]);
        });
        await waitFor(() => {
            expect(useLibraryStore.getState().library.map((b) => b.meta.title)).toEqual(['Fresh Title']);
        });
        expect(recordStartupTiming).toHaveBeenCalledWith(
            expect.objectContaining({
                event: 'getAllBooks',
                meta: expect.objectContaining({ bookCount: 1, source: 'server' }),
            })
        );
    });

    it('reconcileSessionsIfNeeded only scans raw sessions when stats are dirty/stale', async () => {
        const reconcileSessions = vi.fn().mockResolvedValue([{ id: 'reconciled-1' }]);
        const shouldReconcileStats = vi.fn().mockReturnValue(false);
        const provider = {
            getAllBooks: vi.fn().mockResolvedValue([]),
            shouldReconcileStats,
            reconcileSessions,
        } as unknown as FirestoreStorage;

        const { result } = renderHook(() => useLibrary(provider, null, vi.fn(), false, null, 0));

        await act(async () => {
            await result.current.reconcileSessionsIfNeeded();
        });
        expect(reconcileSessions).not.toHaveBeenCalled();

        shouldReconcileStats.mockReturnValue(true);
        await act(async () => {
            await result.current.reconcileSessionsIfNeeded();
        });
        expect(reconcileSessions).toHaveBeenCalledTimes(1);
        expect(useLibraryStore.getState().sessions).toEqual([{ id: 'reconciled-1' }]);
    });
});
