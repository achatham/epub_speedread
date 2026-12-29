import React, { useCallback } from 'react';
import { LibraryView } from './LibraryView';
import { PaginatedReaderView } from './PaginatedReaderView';
import { AudioBookPlayer } from '../utils/AudioBookPlayer';
import { useReaderStore } from '../stores/useReaderStore';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useLibraryStore } from '../stores/useLibraryStore';
import { mergeSessionIntoAggregates } from '../utils/stats';
import { findChapterBounds } from '../utils/navigation';

interface AuthenticatedAppProps {
    handleSelectBook: (id: string) => void;
    handleDeleteBook: (e: React.MouseEvent, id: string) => void;
    handleToggleArchive: (id: string, archived: boolean) => void;
    handleFileUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
    fileInputRef: React.RefObject<HTMLInputElement | null>;
    onFileInputClick: (e: React.MouseEvent<HTMLInputElement>) => void;
    handleLoadDemoBook: () => void;
    setShowAbout: (show: boolean) => void;
    storageProvider: any;
    handleCloseBook: () => void;
    navigate: (type: any) => void;
    audioPlayerRef: React.MutableRefObject<AudioBookPlayer | null>;
    handleSetIsPlaying: (playing: boolean) => void;
}

export function AuthenticatedApp({
    handleSelectBook, handleDeleteBook, handleToggleArchive, handleFileUpload, fileInputRef,
    onFileInputClick, handleLoadDemoBook, setShowAbout, storageProvider, handleCloseBook, navigate, audioPlayerRef, handleSetIsPlaying
}: AuthenticatedAppProps) {
    const currentBookId = useReaderStore(state => state.currentBookId);
    const upcomingChapterTitle = useReaderStore(state => {
        if (!state.isChapterBreak) return '';
        return findChapterBounds(state.sections, state.words.length, state.currentIndex).label;
    });

    const sharedReadChapter = useCallback(async () => {
        if (audioPlayerRef.current?.isActive) {
            audioPlayerRef.current.stop();
            return;
        }

        const reader = useReaderStore.getState();
        const settings = useSettingsStore.getState();
        const bookId = reader.currentBookId;
        if (!bookId) return;

        const chapter = findChapterBounds(reader.sections, reader.words.length, reader.currentIndex);
        const cWords = reader.words.slice(chapter.start, chapter.end);
        if (cWords.length === 0) return;

        reader.setIsPlaying(false);

        audioPlayerRef.current?.playChapter(
            bookId,
            chapter.index,
            cWords,
            chapter.start,
            reader.currentIndex,
            settings.ttsSpeed,
            {
                onProgress: (idx) => useReaderStore.getState().setCurrentIndex(idx),
                onStateChange: (state) => {
                    const store = useReaderStore.getState();
                    store.setIsSynthesizing(state.isSynthesizing);
                    store.setIsReadingAloud(state.isPlaying);
                },
                onSessionFinished: (stats) => {
                    if (storageProvider && bookId) {
                        const wordsRead = Math.max(0, stats.endWordIndex - stats.startWordIndex);
                        const effectiveWpm = stats.durationSeconds > 0 ? Math.round((wordsRead / stats.durationSeconds) * 60) : 0;

                        console.log(`[Listening Session] Finished:
- Duration: ${stats.durationSeconds}s
- Words: ${wordsRead}
- Desired WPM: ${settings.wpm}
- Effective WPM: ${effectiveWpm}`);

                        const listeningSession = {
                            bookId,
                            bookTitle: reader.bookTitle,
                            startTime: stats.startTime,
                            endTime: stats.endTime,
                            startWordIndex: stats.startWordIndex,
                            endWordIndex: stats.endWordIndex,
                            wordsRead,
                            durationSeconds: stats.durationSeconds,
                            type: 'listening' as const
                        };
                        useLibraryStore.getState().setSessions(prev => mergeSessionIntoAggregates(prev, listeningSession));
                        storageProvider.logReadingSession(listeningSession).catch(console.error);
                    }
                },
                onError: (msg) => alert(msg)
            }
        );
    }, [audioPlayerRef, storageProvider]);

    if (!currentBookId) {
        return (
            <LibraryView
                onSelectBook={handleSelectBook}
                onDeleteBook={handleDeleteBook}
                onToggleArchive={handleToggleArchive}
                onFileUpload={handleFileUpload}
                fileInputRef={fileInputRef}
                onFileInputClick={onFileInputClick}
                onLoadDemoBook={handleLoadDemoBook}
                onAboutClick={() => setShowAbout(true)}
            />
        );
    }

    return (
        <PaginatedReaderView
            onCloseBook={handleCloseBook}
            navigate={navigate}
            onReadChapter={sharedReadChapter}
            upcomingChapterTitle={upcomingChapterTitle}
            handleSetIsPlaying={handleSetIsPlaying}
        />
    );
}
