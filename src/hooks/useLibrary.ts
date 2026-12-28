import { useEffect, useCallback, useRef } from 'react';
import type { FirestoreStorage } from '../utils/storage';
import { ref, getBytes } from 'firebase/storage';
import { storage } from '../utils/firebase';
import { useLibraryStore } from '../stores/useLibraryStore';
import { forgetLocalProgress } from '../utils/progress';

export function useLibrary(
    storageProvider: FirestoreStorage | null,
    currentBookId: string | null,
    handleSelectBook: (id: string) => void,
    isSettingsLoading: boolean,
    lastBookId: string | null | undefined,
    sessionMaintenanceDelayMs: number = 3000
) {
    const library = useLibraryStore((state) => state.library);
    const isLoadingLibrary = useLibraryStore((state) => state.isLoadingLibrary);
    const setLibrary = useLibraryStore((state) => state.setLibrary);
    const setSessions = useLibraryStore((state) => state.setSessions);
    const setIsLoadingLibrary = useLibraryStore((state) => state.setIsLoadingLibrary);
    const hasAutoOpenedRef = useRef(false);

    // Initial Data Load — re-runs only when the storage provider changes so
    // settings/lastBookId updates don't trigger redundant fetches or loading flashes.
    useEffect(() => {
        if (!storageProvider) {
            setIsLoadingLibrary(false);
            return;
        }

        let cancelled = false;
        let maintenanceTimer: number | undefined;
        setIsLoadingLibrary(true);

        const loadLibrary = async () => {
            const t0 = performance.now();
            try {
                // Only block startup on the book list — session pruning and
                // aggregation scan every historical reading session and are
                // only needed for the Stats modal, never for opening a book.
                let showedCachedBooks = false;
                if (storageProvider.getCachedBooks) {
                    const cachedBooks = await storageProvider.getCachedBooks();
                    if (!cancelled && cachedBooks.length > 0) {
                        showedCachedBooks = true;
                        const cacheMs = Math.round(performance.now() - t0);
                        console.log(`[Startup] getAllBooks (cache): ${cacheMs}ms (${cachedBooks.length} books)`);
                        storageProvider.recordStartupTiming?.({
                            event: 'getAllBooks',
                            durationMs: cacheMs,
                            meta: { bookCount: cachedBooks.length, source: 'cache' },
                        });
                        setLibrary(cachedBooks);
                        setIsLoadingLibrary(false);
                    }
                }

                const fetchFreshBooks = async () => {
                    const tFresh = performance.now();
                    try {
                        const books = await storageProvider.getAllBooks();
                        const freshMs = Math.round(performance.now() - tFresh);
                        console.log(`[Startup] getAllBooks (server): ${freshMs}ms (${books.length} books)`);
                        storageProvider.recordStartupTiming?.({
                            event: 'getAllBooks',
                            durationMs: freshMs,
                            meta: { bookCount: books.length, source: 'server' },
                        });
                        if (!cancelled) {
                            setLibrary(books);
                            setIsLoadingLibrary(false);
                        }
                    } catch (err) {
                        console.error('Failed to refresh library from server', err);
                        if (!cancelled && !showedCachedBooks) {
                            setIsLoadingLibrary(false);
                        }
                    }
                };

                if (showedCachedBooks) {
                    void fetchFreshBooks();
                } else {
                    await fetchFreshBooks();
                }

                // Defer heavy 7k+ session maintenance briefly so it doesn't
                // contend with opening the user's book over mobile LTE/VPN.
                const runMaintenance = async () => {
                    if (cancelled) return;
                    const tSessions = performance.now();
                    try {
                        await storageProvider.pruneImplausibleSessions();
                        if (cancelled) return;
                        const history = await storageProvider.aggregateSessions();
                        if (!cancelled) {
                            setSessions(history);
                        }
                        const maintenanceMs = Math.round(performance.now() - tSessions);
                        console.log(`[Startup] background sessions maintenance: ${maintenanceMs}ms (${history.length} aggregates)`);
                        storageProvider.recordStartupTiming?.({
                            event: 'backgroundSessionsMaintenance',
                            durationMs: maintenanceMs,
                            meta: { aggregates: history.length },
                        });
                    } catch (err) {
                        console.error('Failed to maintain reading history', err);
                    }
                };

                if (sessionMaintenanceDelayMs <= 0) {
                    void runMaintenance();
                } else {
                    maintenanceTimer = window.setTimeout(() => {
                        void runMaintenance();
                    }, sessionMaintenanceDelayMs);
                }
            } catch (err) {
                console.error('Failed to load library/history', err);
                if (!cancelled) {
                    setIsLoadingLibrary(false);
                }
            }
        };

        loadLibrary();

        return () => {
            cancelled = true;
            if (maintenanceTimer !== undefined) {
                window.clearTimeout(maintenanceTimer);
            }
        };
    }, [storageProvider, setLibrary, setSessions, setIsLoadingLibrary, sessionMaintenanceDelayMs]);

    // Auto-open logic, only once per app session after both settings and library finish loading
    useEffect(() => {
        if (!storageProvider || isSettingsLoading || isLoadingLibrary || library.length === 0 || currentBookId || hasAutoOpenedRef.current) {
            return;
        }

        hasAutoOpenedRef.current = true;
        if (lastBookId === null) {
            // User closed on library page, do nothing
        } else if (typeof lastBookId === 'string') {
            // Try to open the specific book they had open
            const target = library.find(b => b.id === lastBookId);
            if (target) {
                handleSelectBook(target.id);
            }
        } else if (lastBookId === undefined) {
            // Legacy behavior: open most recent
            handleSelectBook(library[0].id);
        }
    }, [storageProvider, isSettingsLoading, isLoadingLibrary, library, currentBookId, lastBookId, handleSelectBook]);

    const handleUpdateBookTitle = useCallback(async (id: string, newTitle: string) => {
        if (!storageProvider) return;
        try {
            await storageProvider.updateBookTitle(id, newTitle);
            setLibrary(await storageProvider.getAllBooks());
        } catch (err) {
            console.error("Failed to update book title:", err);
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageProvider]);

    const handleUpdateBookFinishedDate = useCallback(async (updates: { id: string, date: number }[]) => {
        if (!storageProvider) return;
        try {
            for (const update of updates) {
                await storageProvider.updateBookFinishedDate(update.id, update.date);
            }
            setLibrary(await storageProvider.getAllBooks());
        } catch (err) {
            console.error("Failed to update book finished date:", err);
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageProvider]);

    const handleFileUpload = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
        if (!storageProvider) return;
        const file = e.target.files?.[0];
        if (!file) return;
        setIsLoadingLibrary(true);
        try {
            const title = file.name.replace(/\.(epub|pdf)$/i, '');
            const id = await storageProvider.addBook(file, title);
            setLibrary(await storageProvider.getAllBooks());
            handleSelectBook(id);
        } catch (e) {
            console.error(e);
        } finally {
            setIsLoadingLibrary(false);
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageProvider, handleSelectBook]);

    const handleLoadDemoBook = useCallback(async () => {
        if (!storageProvider || !storage) return;
        setIsLoadingLibrary(true);
        try {
            const demoRef = ref(storage, 'epubs/Frankenstein.epub');
            const bytes = await getBytes(demoRef);
            const blob = new Blob([bytes], { type: 'application/epub+zip' });
            const file = new File([blob], 'Frankenstein.epub', { type: 'application/epub+zip' });
            const id = await storageProvider.addBook(file, 'Frankenstein');
            setLibrary(await storageProvider.getAllBooks());
            handleSelectBook(id);
        } catch (e) {
            console.error("Failed to load demo book", e);
            alert("Failed to load the demo book. Please try again or upload your own.");
        } finally {
            setIsLoadingLibrary(false);
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageProvider, handleSelectBook]);

    const handleDeleteBook = useCallback(async (e: React.MouseEvent, id: string) => {
        e.stopPropagation();
        if (!storageProvider) return;
        if (confirm('Delete this book?')) {
            await storageProvider.deleteBook(id);
            forgetLocalProgress(id);
            setLibrary(await storageProvider.getAllBooks());
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageProvider]);

    const handleToggleArchive = useCallback(async (id: string, archived: boolean) => {
        if (!storageProvider) return;
        await storageProvider.updateBookArchived(id, archived);
        setLibrary(await storageProvider.getAllBooks());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageProvider]);

    const refreshSessions = useCallback(async () => {
        if (storageProvider) {
            setSessions(await storageProvider.aggregateSessions());
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageProvider]);

    return {
        handleUpdateBookTitle,
        handleUpdateBookFinishedDate,
        handleFileUpload,
        handleLoadDemoBook,
        handleDeleteBook,
        handleToggleArchive,
        refreshSessions
    };
}
