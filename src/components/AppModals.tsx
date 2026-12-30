import { lazy, Suspense } from 'react';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useUIStore } from '../stores/useUIStore';
import { useLibraryStore } from '../stores/useLibraryStore';
import { useReaderStore } from '../stores/useReaderStore';

// Lazy-load secondary modals so their JS (including charting libraries in StatsView)
// is excluded from the initial startup bundle and parsed only when first opened.
const SettingsModal = lazy(() => import('./SettingsModal').then(m => ({ default: m.SettingsModal })));
const OnboardingModal = lazy(() => import('./OnboardingModal').then(m => ({ default: m.OnboardingModal })));
const AiView = lazy(() => import('./AiView').then(m => ({ default: m.AiView })));
const StatsView = lazy(() => import('./StatsView').then(m => ({ default: m.StatsView })));
const BookSettingsModal = lazy(() => import('./BookSettingsModal').then(m => ({ default: m.BookSettingsModal })));

interface AppModalsProps {
    user: any;
    handleSignIn: () => void;
    handleSignOut: () => void;
    storageProvider: any;
    handleAskAi: (qOverride?: string) => void;
    isAiLoading: boolean;
    isIllustrationLoading: boolean;
    handleGenerateIllustration: (description?: string) => void;
    isSuggesting: boolean;
    handleSuggestIllustrations: () => void;
    handleGenerateMainCharacters: () => void;
    isFindingCharacters: boolean;
    handleGenerateMultipleIllustrations: () => void;
    handleRetryPendingIllustration: (id: string) => void;
    handleUpdateBookFinishedDate: (updates: { id: string, date: number }[]) => Promise<void>;
    handleUpdateBookTitle: (bookId: string, title: string) => Promise<void>;
    handleRecomputeRealEnd: () => Promise<void>;
    isRecomputingEnd: boolean;
    onClearFutureSessions: () => Promise<void>;
    onClearRecentSessions: () => Promise<void>;
}

function SettingsModalContainer({
    user,
    handleSignIn,
    handleSignOut,
    storageProvider,
}: Pick<AppModalsProps, 'user' | 'handleSignIn' | 'handleSignOut' | 'storageProvider'>) {
    const settings = useSettingsStore();
    const setIsSettingsOpen = useUIStore(s => s.setIsSettingsOpen);
    const setIsLogsOpen = useUIStore(s => s.setIsLogsOpen);
    const setIsRecordingsOpen = useUIStore(s => s.setIsRecordingsOpen);

    return (
        <SettingsModal
            isOpen={true}
            onClose={() => setIsSettingsOpen(false)}
            apiKey={settings.geminiApiKey}
            setApiKey={settings.setGeminiApiKey}
            syncApiKey={settings.syncApiKey}
            setSyncApiKey={settings.setSyncApiKey}
            ttsSpeed={settings.ttsSpeed}
            setTtsSpeed={settings.setTtsSpeed}
            autoLandscape={settings.autoLandscape}
            setAutoLandscape={settings.setAutoLandscape}
            apiSyncToken={settings.apiSyncToken}
            setApiSyncToken={(token) => {
                settings.setApiSyncToken(token);
                storageProvider?.updateSettings({ apiSyncToken: token }).catch(console.error);
            }}
            fontFamily={settings.fontFamily}
            setFontFamily={settings.setFontFamily}
            rsvpSettings={settings.rsvpSettings}
            setRsvpSettings={settings.setRsvpSettings}
            user={user}
            onSignIn={handleSignIn}
            onSignOut={handleSignOut}
            onSave={() => setIsSettingsOpen(false)}
            onViewLogs={() => { setIsLogsOpen(true); setIsSettingsOpen(false); }}
            onOpenRecordings={() => { setIsRecordingsOpen(true); setIsSettingsOpen(false); }}
        />
    );
}

function OnboardingModalContainer({ storageProvider }: Pick<AppModalsProps, 'storageProvider'>) {
    const geminiApiKey = useSettingsStore(s => s.geminiApiKey);
    const setGeminiApiKey = useSettingsStore(s => s.setGeminiApiKey);
    const syncApiKey = useSettingsStore(s => s.syncApiKey);
    const setSyncApiKey = useSettingsStore(s => s.setSyncApiKey);
    const setOnboardingCompleted = useSettingsStore(s => s.setOnboardingCompleted);
    const setIsOnboardingOpen = useUIStore(s => s.setIsOnboardingOpen);

    return (
        <OnboardingModal
            isOpen={true}
            onClose={() => {
                setIsOnboardingOpen(false);
                setOnboardingCompleted(true);
                storageProvider?.updateSettings({ onboardingCompleted: true });
            }}
            apiKey={geminiApiKey}
            setApiKey={(k) => {
                setGeminiApiKey(k);
                if (useSettingsStore.getState().syncApiKey) {
                    storageProvider?.updateSettings({ geminiApiKey: k }).catch(console.error);
                }
            }}
            syncApiKey={syncApiKey}
            setSyncApiKey={setSyncApiKey}
            onComplete={() => {
                setIsOnboardingOpen(false);
                setOnboardingCompleted(true);
                storageProvider?.updateSettings({
                    onboardingCompleted: true,
                    syncApiKey,
                    geminiApiKey: syncApiKey ? geminiApiKey : '',
                });
            }}
        />
    );
}

function AiViewContainer({
    handleAskAi,
    isAiLoading,
    isIllustrationLoading,
    handleGenerateIllustration,
    isSuggesting,
    handleSuggestIllustrations,
    handleGenerateMainCharacters,
    isFindingCharacters,
    handleGenerateMultipleIllustrations,
    handleRetryPendingIllustration,
}: Pick<
    AppModalsProps,
    | 'handleAskAi'
    | 'isAiLoading'
    | 'isIllustrationLoading'
    | 'handleGenerateIllustration'
    | 'isSuggesting'
    | 'handleSuggestIllustrations'
    | 'handleGenerateMainCharacters'
    | 'isFindingCharacters'
    | 'handleGenerateMultipleIllustrations'
    | 'handleRetryPendingIllustration'
>) {
    const ui = useUIStore();
    const ttsSpeed = useSettingsStore(s => s.ttsSpeed);
    const paginatedFontSize = useSettingsStore(s => s.paginatedFontSize);

    return (
        <AiView
            isOpen={true}
            onClose={() => ui.setIsAskAiOpen(false)}
            aiTab={ui.aiTab}
            setAiTab={ui.setAiTab}
            aiExchanges={ui.aiExchanges}
            clearAiExchanges={ui.clearAiExchanges}
            pendingAiQuestion={ui.pendingAiQuestion}
            aiQuestion={ui.aiQuestion}
            setAiQuestion={ui.setAiQuestion}
            aiContextMode={ui.aiContextMode}
            setAiContextMode={ui.setAiContextMode}
            illustrationQuery={ui.illustrationQuery}
            setIllustrationQuery={ui.setIllustrationQuery}
            handleAskAi={handleAskAi}
            isAiLoading={isAiLoading}
            illustrationPrompt={ui.illustrationPrompt}
            setIllustrationPrompt={ui.setIllustrationPrompt}
            illustrationImage={ui.illustrationImage}
            setIllustrationImage={ui.setIllustrationImage}
            isIllustrationLoading={isIllustrationLoading}
            handleGenerateIllustration={handleGenerateIllustration}
            illustrations={ui.illustrations as any}
            illustrationSuggestions={ui.illustrationSuggestions}
            setIllustrationSuggestions={ui.setIllustrationSuggestions}
            selectedSuggestions={ui.selectedSuggestions}
            setSelectedSuggestions={ui.setSelectedSuggestions}
            isSuggesting={isSuggesting}
            handleSuggestIllustrations={handleSuggestIllustrations}
            handleGenerateMainCharacters={handleGenerateMainCharacters}
            isFindingCharacters={isFindingCharacters}
            handleGenerateMultipleIllustrations={handleGenerateMultipleIllustrations}
            pendingIllustrations={ui.pendingIllustrations}
            retryPendingIllustration={handleRetryPendingIllustration}
            dismissPendingIllustration={(id) => ui.setPendingIllustrations(prev => prev.filter(p => p.id !== id))}
            ttsSpeed={ttsSpeed}
            readerFontSize={paginatedFontSize}
        />
    );
}

function StatsViewContainer({
    handleUpdateBookFinishedDate,
}: Pick<AppModalsProps, 'handleUpdateBookFinishedDate'>) {
    const setIsStatsOpen = useUIStore(s => s.setIsStatsOpen);
    const sessions = useLibraryStore(s => s.sessions);
    const library = useLibraryStore(s => s.library);
    const currentBookId = useReaderStore(s => s.currentBookId);
    const theme = useSettingsStore(s => s.theme);

    return (
        <StatsView
            isOpen={true}
            onClose={() => setIsStatsOpen(false)}
            sessions={sessions}
            books={library}
            activeBookId={currentBookId}
            theme={theme}
            onUpdateBookFinishedDate={handleUpdateBookFinishedDate}
        />
    );
}

function BookSettingsModalContainer({
    handleUpdateBookTitle,
    handleRecomputeRealEnd,
    isRecomputingEnd,
    onClearFutureSessions,
    onClearRecentSessions,
}: Pick<
    AppModalsProps,
    | 'handleUpdateBookTitle'
    | 'handleRecomputeRealEnd'
    | 'isRecomputingEnd'
    | 'onClearFutureSessions'
    | 'onClearRecentSessions'
>) {
    const setIsBookSettingsOpen = useUIStore(s => s.setIsBookSettingsOpen);
    const currentBookId = useReaderStore(s => s.currentBookId);
    const bookTitle = useReaderStore(s => s.bookTitle);
    const currentIndex = useReaderStore(s => s.currentIndex);

    return (
        <BookSettingsModal
            isOpen={true}
            onClose={() => setIsBookSettingsOpen(false)}
            currentTitle={bookTitle}
            onUpdateTitle={(title) => currentBookId ? handleUpdateBookTitle(currentBookId, title) : Promise.resolve()}
            onRecomputeRealEnd={handleRecomputeRealEnd}
            isProcessing={isRecomputingEnd}
            currentIndex={currentIndex}
            onClearFutureSessions={onClearFutureSessions}
            onClearRecentSessions={onClearRecentSessions}
        />
    );
}

export function AppModals({
    user, handleSignIn, handleSignOut, storageProvider,
    handleAskAi, isAiLoading,
    isIllustrationLoading, handleGenerateIllustration,
    isSuggesting, handleSuggestIllustrations, handleGenerateMainCharacters, isFindingCharacters,
    handleGenerateMultipleIllustrations, handleRetryPendingIllustration,
    handleUpdateBookFinishedDate, handleUpdateBookTitle, handleRecomputeRealEnd, isRecomputingEnd,
    onClearFutureSessions, onClearRecentSessions
}: AppModalsProps) {
    const isSettingsOpen = useUIStore(s => s.isSettingsOpen);
    const isOnboardingOpen = useUIStore(s => s.isOnboardingOpen);
    const isAskAiOpen = useUIStore(s => s.isAskAiOpen);
    const isStatsOpen = useUIStore(s => s.isStatsOpen);
    const isBookSettingsOpen = useUIStore(s => s.isBookSettingsOpen);

    if (!isSettingsOpen && !isOnboardingOpen && !isAskAiOpen && !isStatsOpen && !isBookSettingsOpen) {
        return null;
    }

    return (
        <Suspense fallback={null}>
            {isSettingsOpen && (
                <SettingsModalContainer
                    user={user}
                    handleSignIn={handleSignIn}
                    handleSignOut={handleSignOut}
                    storageProvider={storageProvider}
                />
            )}
            {isOnboardingOpen && (
                <OnboardingModalContainer storageProvider={storageProvider} />
            )}
            {isAskAiOpen && (
                <AiViewContainer
                    handleAskAi={handleAskAi}
                    isAiLoading={isAiLoading}
                    isIllustrationLoading={isIllustrationLoading}
                    handleGenerateIllustration={handleGenerateIllustration}
                    isSuggesting={isSuggesting}
                    handleSuggestIllustrations={handleSuggestIllustrations}
                    handleGenerateMainCharacters={handleGenerateMainCharacters}
                    isFindingCharacters={isFindingCharacters}
                    handleGenerateMultipleIllustrations={handleGenerateMultipleIllustrations}
                    handleRetryPendingIllustration={handleRetryPendingIllustration}
                />
            )}
            {isStatsOpen && (
                <StatsViewContainer handleUpdateBookFinishedDate={handleUpdateBookFinishedDate} />
            )}
            {isBookSettingsOpen && (
                <BookSettingsModalContainer
                    handleUpdateBookTitle={handleUpdateBookTitle}
                    handleRecomputeRealEnd={handleRecomputeRealEnd}
                    isRecomputingEnd={isRecomputingEnd}
                    onClearFutureSessions={onClearFutureSessions}
                    onClearRecentSessions={onClearRecentSessions}
                />
            )}
        </Suspense>
    );
}
