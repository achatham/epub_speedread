import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { db as firestore, storage as firebaseStorage } from './firebase';
import { collection, doc, setDoc, getDocs, deleteDoc, getDoc, updateDoc, runTransaction, writeBatch, query, where, orderBy, getDocFromCache, getDocsFromCache } from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL, getBlob, deleteObject } from 'firebase/storage';
import { buildAggregatedSessions, getAggregationPlan, isImplausiblySlowSession, getSessionWordsRead, mergeSessionIntoAggregates } from './stats';
import type { RemoteProgress } from './progress';

/** Outcome of a progress write: what the server now holds, and whether it took ours. */
export interface ProgressWriteResult extends RemoteProgress {
  /** False when a more recent position from another device was kept instead. */
  accepted: boolean;
  /** True when the server could not be reached, so nothing was written. */
  offline: boolean;
}

export interface RsvpSettings {
  periodMultiplier: number;
  commaMultiplier: number;
  paragraphMultiplier?: number;
  longWordMultiplier: number;
  tooWideMultiplier: number;
  chapterBreakDelay: number;
  orientationDelay: number;
  vanityWpmRatio: number;
  wpmRampDuration: number;
  previewWordCount: number;
}

export type ReadingMode = 'rsvp' | 'spotlight' | 'trace' | 'paginated';

/** Whether Spotlight / Trace highlight and step a single word, a 2–3 word phrase, or a whole line. */
export type PacerUnit = 'word' | 'phrase' | 'line';

/** Whether reading progress is reported as pages covered or minutes spent. */
export type ProgressUnit = 'pages' | 'time';

export interface UserSettings {
  geminiApiKey?: string;
  syncApiKey?: boolean;
  theme?: string;
  fontFamily?: string;
  ttsSpeed?: number;
  autoLandscape?: boolean;
  rsvp?: RsvpSettings;
  onboardingCompleted?: boolean;
  readingMode?: ReadingMode;
  pacerUnit?: PacerUnit;
  progressUnit?: ProgressUnit;
  lastBookId?: string | null;
  lastUpdated: number;
  /** @deprecated Aggregation is now a pure rebuild from the raw session log,
   *  so no watermark is needed. Left on the type to describe existing docs. */
  lastAggregationTime?: number;
  apiSyncToken?: string;
}

export interface BookRecord {
  id: string;
  archived?: boolean;
  meta: {
    title: string;
    addedAt: number;
    totalWords?: number;
    extension?: string;
    dateFinished?: number;
  };
  progress: {
    wordIndex: number;
    lastReadAt: number;
    furthestWordIndex?: number;
    cumulativeWordsRead?: number;
    cumulativeExpectedWords?: number;
    cumulativeDurationSeconds?: number;
  };
  settings: {
    wpm: number;
    vanityWpmRatio?: number;
  };
  analysis: {
    realEndQuote?: string;
    realEndIndex?: number;
  };
  storage: {
    cloudUrl?: string;
    storagePath?: string;
    localFile?: File | Blob; // Not stored in Firestore, attached at runtime
  };
}

export interface IllustrationRecord {
  id: string;
  prompt: string;
  url: string;
  createdAt: number;
  wordIndex: number;
}

export interface RecordingRecord {
  id: string;
  url?: string;
  storagePath?: string;
  mimeType?: string;
  sizeBytes?: number;
  durationMs?: number;
  note?: string;
  createdAt: number;
  telemetryUrl?: string;
  telemetryStoragePath?: string;
  telemetrySummary?: {
    tickCount: number;
    maxDriftMs: number;
    p95DriftMs: number;
    lateTicksOver20ms: number;
    frameCount: number;
    maxFrameMs: number;
    framesOver50ms: number;
    longTaskCount: number;
    maxLongTaskMs: number;
    layoutShiftCount: number;
  };
}

export type SessionType = 'reading' | 'listening' | 'rsvp' | 'paginated' | 'spotlight' | 'trace';

export interface ReadingSession {
  id: string;
  bookId: string;
  bookTitle: string;
  startTime: number;
  endTime: number;
  startWordIndex: number;
  endWordIndex: number;
  wordsRead: number;
  durationSeconds: number;
  type: SessionType;
}

export interface AudioChunk {
  audio: ArrayBuffer;
  startIndex: number;
  wordCount: number;
}

export interface ParsedBookCacheEntry {
  version: number;
  words: any[];
  sections: { label: string; startIndex: number }[];
  embeddedImages?: Record<string, Blob>;
  cachedAt: number;
}

export const PARSED_BOOK_CACHE_VERSION = 2;

export function mimeTypeToVideoExtension(mimeType: string): string {
  const base = mimeType.split(';')[0].trim().toLowerCase();
  if (base === 'video/mp4') return 'mp4';
  if (base === 'video/quicktime') return 'mov';
  if (base === 'video/x-matroska' || base === 'video/mkv') return 'mkv';
  if (base === 'video/ogg') return 'ogv';
  if (base === 'video/avi' || base === 'video/x-msvideo') return 'avi';
  if (base === 'video/3gpp') return '3gp';
  return 'webm';
}

export interface StartupTimingEntry {
  event: string;
  durationMs: number;
  meta?: Record<string, string | number | boolean | undefined>;
}

interface NetworkInformationLike {
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
  saveData?: boolean;
}

function getNetworkInfo(): Record<string, string | number | boolean> | undefined {
  if (typeof navigator === 'undefined') return undefined;
  const conn = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
  if (!conn) return undefined;
  const info: Record<string, string | number | boolean> = {};
  if (typeof conn.effectiveType === 'string') info.effectiveType = conn.effectiveType;
  if (typeof conn.downlink === 'number') info.downlinkMbps = conn.downlink;
  if (typeof conn.rtt === 'number') info.rttMs = conn.rtt;
  if (typeof conn.saveData === 'boolean') info.saveData = conn.saveData;
  return Object.keys(info).length > 0 ? info : undefined;
}

/** Fast UTF-8 byte estimate for small JSON payloads (never throws). */
export function estimateJsonBytes(value: unknown): number {
  try {
    const json = JSON.stringify(value);
    return json ? json.length : 0;
  } catch {
    return 0;
  }
}

// Keep local cache for heavy assets (EPUBs, Audio, and parsed book words)
interface FileCacheDB extends DBSchema {
  files: {
    key: string;
    value: Blob; // Keyed by bookId
  };
  chapterAudio: {
    key: string;
    value: { id: string; chunks: AudioChunk[] };
  };
  parsedBooks: {
    key: string;
    value: ParsedBookCacheEntry; // Keyed by bookId
  };
}

const DB_NAME = 'epub-rsvp-files';
const FILE_STORE = 'files';
const AUDIO_STORE = 'chapterAudio';
const PARSED_BOOK_STORE = 'parsedBooks';

// Helper for local file caching
class LocalFileCache {
  private dbPromise: Promise<IDBPDatabase<FileCacheDB>>;

  constructor() {
    this.dbPromise = openDB<FileCacheDB>(DB_NAME, 2, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(FILE_STORE)) {
          db.createObjectStore(FILE_STORE);
        }
        if (!db.objectStoreNames.contains(AUDIO_STORE)) {
          db.createObjectStore(AUDIO_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(PARSED_BOOK_STORE)) {
          db.createObjectStore(PARSED_BOOK_STORE);
        }
      },
    });
  }

  async getFile(bookId: string): Promise<Blob | undefined> {
    return (await this.dbPromise).get(FILE_STORE, bookId);
  }

  async saveFile(bookId: string, file: Blob): Promise<void> {
    await (await this.dbPromise).put(FILE_STORE, file, bookId);
  }

  async deleteFile(bookId: string): Promise<void> {
    const db = await this.dbPromise;
    await db.delete(FILE_STORE, bookId);
    await db.delete(PARSED_BOOK_STORE, bookId);
  }

  async getParsedBook(bookId: string): Promise<ParsedBookCacheEntry | undefined> {
    return (await this.dbPromise).get(PARSED_BOOK_STORE, bookId);
  }

  async saveParsedBook(bookId: string, entry: ParsedBookCacheEntry): Promise<void> {
    await (await this.dbPromise).put(PARSED_BOOK_STORE, entry, bookId);
  }
}

const PENDING_SESSIONS_KEY_PREFIX = 'epub-rsvp:pending-sessions:';
const STATS_RECONCILED_AT_KEY_PREFIX = 'epub-rsvp:stats-reconciled-at:';
const DEFAULT_STATS_RECONCILE_INTERVAL_MS = 24 * 60 * 60 * 1000;

// Main Storage Provider (Firestore + Local File Cache)
export class FirestoreStorage {
  private fileCache = new LocalFileCache();
  private userId: string;
  private aggregationInFlight: Promise<ReadingSession[]> | null = null;
  private pendingSessions: ReadingSession[] = [];

  constructor(userId: string) {
    this.userId = userId;
    if (!firestore) throw new Error("Firestore not initialized");
    this.pendingSessions = this.loadPendingSessions();
  }

  private get pendingSessionsKey(): string {
    return `${PENDING_SESSIONS_KEY_PREFIX}${this.userId}`;
  }

  private get statsReconciledAtKey(): string {
    return `${STATS_RECONCILED_AT_KEY_PREFIX}${this.userId}`;
  }

  private loadPendingSessions(): ReadingSession[] {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(this.pendingSessionsKey) : null;
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private savePendingSessions(): void {
    try {
      if (typeof localStorage === 'undefined') return;
      if (this.pendingSessions.length === 0) {
        localStorage.removeItem(this.pendingSessionsKey);
      } else {
        localStorage.setItem(this.pendingSessionsKey, JSON.stringify(this.pendingSessions));
      }
    } catch {
      // Ignore storage quota or privacy-mode errors.
    }
  }

  private getLastStatsReconciledAt(): number {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(this.statsReconciledAtKey) : null;
      return raw ? Number(raw) || 0 : 0;
    } catch {
      return 0;
    }
  }

  private markStatsReconciled(): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(this.statsReconciledAtKey, String(Date.now()));
      }
    } catch {
      // Ignore storage quota or privacy-mode errors.
    }
  }

  hasPendingSessions(): boolean {
    return this.pendingSessions.length > 0;
  }

  shouldReconcileStats(maxAgeMs: number = DEFAULT_STATS_RECONCILE_INTERVAL_MS): boolean {
    if (this.pendingSessions.length > 0) return true;
    const last = this.getLastStatsReconciledAt();
    return last === 0 || Date.now() - last > maxAgeMs;
  }

  private get userDocRef() {
    return doc(firestore!, 'users', this.userId);
  }

  private get booksCollection() {
    return collection(this.userDocRef, 'books');
  }

  private get sessionsCollection() {
    return collection(this.userDocRef, 'sessions');
  }

  private get recordingsCollection() {
    return collection(this.userDocRef, 'recordings');
  }

  private get aggregatedSessionsCollection() {
    return collection(this.userDocRef, 'aggregatedSessions');
  }

  private get debugTimingsCollection() {
    return collection(this.userDocRef, 'debugTimings');
  }

  async getSettings(): Promise<UserSettings | null> {
    try {
      console.log("[Storage] Fetching settings...");
      const snap = await getDoc(this.userDocRef);
      console.log(`[Storage] Settings found: ${snap.exists()}. From cache: ${snap.metadata.fromCache}`);
      if (snap.exists()) {
        return snap.data() as UserSettings;
      }
    } catch (e) {
      console.warn("[Storage] Fetch settings failed, trying cache...", e);
      try {
        const snap = await getDocFromCache(this.userDocRef);
        if (snap.exists()) {
          return snap.data() as UserSettings;
        }
      } catch (cacheErr) {
        console.error("[Storage] Cache settings fetch also failed", cacheErr);
      }
    }
    return null;
  }

  async updateSettings(settings: Partial<UserSettings>): Promise<void> {
    try {
      const cleaned = Object.fromEntries(
        Object.entries(settings).filter(([, v]) => v !== undefined)
      );
      await setDoc(this.userDocRef, { ...cleaned, lastUpdated: Date.now() }, { merge: true });
    } catch (e) {
      console.error("Firestore settings sync failed", e);
    }
  }

  async addBook(file: File, title: string): Promise<string> {
    const id = crypto.randomUUID();
    const now = Date.now();
    const extension = file.name.split('.').pop()?.toLowerCase() || 'epub';

    // 1. Upload to Firebase Storage
    if (firebaseStorage) {
        const storagePath = `users/${this.userId}/books/${id}.${extension}`;
        const storageRef = ref(firebaseStorage, storagePath);
        try {
          await uploadBytes(storageRef, file);
        } catch (err: any) {
          if (err?.code === 'storage/unauthorized') {
            throw new Error(
              'Upload blocked: file may exceed the size limit (50 MB) or your storage quota (100 MB default). Delete unused books to free space.'
            );
          }
          throw err;
        }

        // 2. Create Firestore Metadata
        const bookMeta: BookRecord = {
            id,
            meta: { title, addedAt: now, extension },
            progress: { wordIndex: 0, lastReadAt: now },
            settings: {
              wpm: 300
            },
            analysis: {},
            storage: { storagePath }
        };
        // Remove localFile before sending to Firestore
        delete (bookMeta.storage as any).localFile;
        await setDoc(doc(this.booksCollection, id), bookMeta);
    }

    // 3. Cache file locally for immediate use
    await this.fileCache.saveFile(id, file);
    return id;
  }

  private async hydrateAndSortBooks(docs: { data: () => unknown }[]): Promise<BookRecord[]> {
    const books = docs.map(d => d.data() as BookRecord);
    await Promise.all(
      books.map(async book => {
        const cached = await this.fileCache.getFile(book.id);
        if (cached) {
          book.storage.localFile = cached;
        }
      })
    );
    // Order books by most recent activity (reading or upload)
    return books.sort((a, b) => (b.progress?.lastReadAt || 0) - (a.progress?.lastReadAt || 0));
  }

  async getCachedBooks(): Promise<BookRecord[]> {
    try {
      const snapshot = await getDocsFromCache(this.booksCollection);
      if (snapshot.empty) return [];
      return this.hydrateAndSortBooks(snapshot.docs);
    } catch {
      return [];
    }
  }

  async getAllBooks(): Promise<BookRecord[]> {
    let snapshot;
    try {
      console.log("[Storage] Fetching books...");
      snapshot = await getDocs(this.booksCollection);
      console.log(`[Storage] Found ${snapshot.docs.length} books. From cache: ${snapshot.metadata.fromCache}`);
    } catch (e) {
      console.warn("[Storage] Fetch books failed, trying cache...", e);
      try {
        snapshot = await getDocsFromCache(this.booksCollection);
        console.log(`[Storage] Found ${snapshot.docs.length} books in cache.`);
      } catch (cacheErr) {
        console.error("[Storage] Cache books fetch also failed", cacheErr);
        return [];
      }
    }

    return this.hydrateAndSortBooks(snapshot.docs);
  }

  /**
   * Rebuilds the per-day aggregates from the raw session log and returns them.
   *
   * Returning the freshly computed sessions (rather than making callers re-read
   * the collection) keeps the stats screen correct offline: the raw sessions
   * are served from the local Firestore cache and the aggregates are derived in
   * memory, so nothing on this path needs a round trip to succeed.
   */
  async aggregateSessions(preloadedRawSessions?: ReadingSession[]): Promise<ReadingSession[]> {
    // Aggregation is triggered from several places that can fire in the same
    // burst on load. Without this guard each run read the collection before any
    // of the others had written, and they all wrote separate documents.
    if (!this.aggregationInFlight) {
      this.aggregationInFlight = this.runAggregation(preloadedRawSessions)
        .finally(() => { this.aggregationInFlight = null; });
    }
    return this.aggregationInFlight;
  }

  private async runAggregation(preloadedRawSessions?: ReadingSession[]): Promise<ReadingSession[]> {
    if (!firestore) return [];
    try {
      const [fetched, existingAggregated] = await Promise.all([
        preloadedRawSessions !== undefined
          ? Promise.resolve(preloadedRawSessions)
          : this.readCollectionCached(this.sessionsCollection),
        this.readAggregatedDocsRaw(),
      ]);

      // A failed read must never be mistaken for "the user has no history" —
      // acting on it would delete every aggregate.
      if (fetched === null) return this.foldPendingSessions(existingAggregated);

      const fetchedIds = new Set(fetched.map(s => s.id));
      const nextPending = this.pendingSessions.filter(s => !fetchedIds.has(s.id));
      if (nextPending.length !== this.pendingSessions.length) {
        this.pendingSessions = nextPending;
        this.savePendingSessions();
      }
      const rawSessions = [...fetched, ...this.pendingSessions];

      const { deleteIds, upsertSessions, sessions } = getAggregationPlan(existingAggregated, rawSessions);

      if (deleteIds.length > 0 || upsertSessions.length > 0) {
        console.log(`[Storage] Aggregation: ${rawSessions.length} raw sessions -> ${sessions.length} daily aggregates (${upsertSessions.length} written, ${deleteIds.length} stale removed).`);
        this.writeAggregates(deleteIds, upsertSessions);
      }

      this.markStatsReconciled();
      return sessions;
    } catch (e) {
      console.error("Aggregation failed", e);
      return this.getAggregatedSessions();
    }
  }

  /**
   * Persists the aggregation plan. Uses batched writes rather than a
   * transaction: a transaction needs a server round trip and so fails while
   * offline, whereas a batch is applied to the local cache immediately and
   * flushed on reconnect. The commit is intentionally not awaited for the same
   * reason — offline it only settles once the network returns.
   */
  private writeAggregates(deleteIds: string[], upsertSessions: ReadingSession[]): void {
    if (!firestore) return;
    const MAX_BATCH_OPS = 450; // Firestore's hard limit is 500.
    const ops: (() => void)[] = [];
    let batch = writeBatch(firestore);

    const flush = () => {
      const pending = batch;
      batch = writeBatch(firestore!);
      pending.commit().catch(e => console.error("Aggregation write failed", e));
    };

    for (const id of deleteIds) {
      ops.push(() => batch.delete(doc(this.aggregatedSessionsCollection, id)));
    }
    for (const s of upsertSessions) {
      ops.push(() => batch.set(doc(this.aggregatedSessionsCollection, s.id), s));
    }

    ops.forEach((op, i) => {
      op();
      if ((i + 1) % MAX_BATCH_OPS === 0) flush();
    });
    if (ops.length % MAX_BATCH_OPS !== 0) flush();
  }

  async getBook(id: string): Promise<BookRecord | undefined> {
    try {
      // 1. Get Metadata
      const snap = await getDoc(doc(this.booksCollection, id));
      if (!snap.exists()) return undefined;
      const book = snap.data() as BookRecord;

      // 2. Get File (Cache -> Cloud)
      let file = await this.fileCache.getFile(id);
      if (!file && (book.storage.storagePath || book.storage.cloudUrl)) {
          const tDownload = performance.now();
          const extension = book.meta.extension || 'epub';
          const mimeType = extension === 'pdf' ? 'application/pdf' : 'application/epub+zip';
          const storagePath = book.storage.storagePath || `users/${this.userId}/books/${id}.${extension}`;
          console.log(`[Storage] Downloading ${book.meta.title} from cloud... (path=${storagePath}, hasCloudUrl=${Boolean(book.storage.cloudUrl)})`);
          let blob: Blob | undefined;
          let lastErr: Error | undefined;
          if (firebaseStorage) {
            const storageRef = ref(firebaseStorage, storagePath);
            try {
              blob = await new Promise<Blob>((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error(`getBlob timed out after 15s for ${storagePath}`)), 15_000);
                getBlob(storageRef).then(
                  b => { clearTimeout(timer); resolve(b); },
                  (e: unknown) => {
                    clearTimeout(timer);
                    reject(e instanceof Error ? e : new Error(String(e)));
                  }
                );
              });
              console.log(`[Storage] getBlob succeeded for ${book.meta.title} (${blob.size} bytes) in ${Math.round(performance.now() - tDownload)}ms`);
            } catch (err) {
              lastErr = err instanceof Error ? err : new Error(String(err));
              console.warn(`[Storage] getBlob failed for ${storagePath} after ${Math.round(performance.now() - tDownload)}ms:`, err);
            }
          }
          if (!blob && book.storage.cloudUrl) {
            try {
              console.log(`[Storage] Trying cloudUrl fallback for ${book.meta.title}...`);
              const response = await fetch(book.storage.cloudUrl);
              if (!response.ok) {
                throw new Error(`Failed to download book: HTTP ${response.status}`);
              }
              blob = await response.blob();
              console.log(`[Storage] cloudUrl download succeeded (${blob.size} bytes) in ${Math.round(performance.now() - tDownload)}ms`);
            } catch (err) {
              lastErr = err instanceof Error ? err : new Error(String(err));
              console.warn(`[Storage] cloudUrl download failed for ${book.meta.title}:`, err);
            }
          }
          if (!blob && firebaseStorage) {
            try {
              console.log(`[Storage] Trying getDownloadURL fallback for ${storagePath}...`);
              const url = await getDownloadURL(ref(firebaseStorage, storagePath));
              const controller = new AbortController();
              const timer = setTimeout(() => controller.abort(), 20_000);
              try {
                const response = await fetch(url, { signal: controller.signal });
                if (!response.ok) {
                  throw new Error(`Failed to download book via URL: HTTP ${response.status}`);
                }
                blob = await response.blob();
                console.log(`[Storage] getDownloadURL download succeeded (${blob.size} bytes) in ${Math.round(performance.now() - tDownload)}ms`);
              } finally {
                clearTimeout(timer);
              }
            } catch (err) {
              lastErr = err instanceof Error ? err : new Error(String(err));
              console.warn(`[Storage] getDownloadURL fallback failed for ${storagePath}:`, err);
            }
          }
          if (!blob && lastErr) {
            throw lastErr;
          }
          if (blob) {
            file = new File([blob], `${book.meta.title}.${extension}`, { type: mimeType });
            await this.fileCache.saveFile(id, file);
            console.log(`[Storage] Cached ${book.meta.title} (${file.size} bytes) locally`);
          }
      }
      book.storage.localFile = file;
      return book;
    } catch (e) {
      console.error("Firestore getBook failed", e);
      return undefined;
    }
  }

  async deleteBook(id: string): Promise<void> {
    try {
      const snap = await getDoc(doc(this.booksCollection, id));
      const extension = snap.exists() ? (snap.data() as BookRecord).meta.extension || 'epub' : 'epub';

      await deleteDoc(doc(this.booksCollection, id));
      await this.fileCache.deleteFile(id);
      if (firebaseStorage) {
          await deleteObject(ref(firebaseStorage, `users/${this.userId}/books/${id}.${extension}`));
      }
    } catch (e) {
      console.error("Delete failed", e);
    }
  }

  /**
   * A book's per-book reading settings as the server holds them now. The
   * library list is loaded once at startup and can be hours stale, so opening
   * a book asks again rather than trusting it. Null when unreachable.
   */
  async getBookSettings(id: string): Promise<BookRecord['settings'] | null> {
    try {
      const snap = await getDoc(doc(this.booksCollection, id));
      if (!snap.exists()) return null;
      return (snap.data() as BookRecord).settings ?? null;
    } catch (e) {
      console.warn("[Storage] Could not read book settings", e);
      return null;
    }
  }

  /** What the server holds for a book after (or instead of) our write. */
  async getBookProgress(id: string): Promise<RemoteProgress | null> {
    try {
      const snap = await getDoc(doc(this.booksCollection, id));
      if (!snap.exists()) return null;
      const progress = (snap.data() as BookRecord).progress;
      return {
        wordIndex: progress?.wordIndex || 0,
        reachedAt: progress?.lastReadAt || 0,
        furthestWordIndex: Math.max(progress?.furthestWordIndex || 0, progress?.wordIndex || 0),
        fromCache: snap.metadata?.fromCache === true,
      };
    } catch (e) {
      console.warn("[Storage] Could not read saved position", e);
      return null;
    }
  }

  /**
   * Saves a reading position, keeping the most recent reading rather than the
   * most recent write.
   *
   * `reachedAt` is when the reader was at `index`. A device that has been
   * asleep carries an old one, so its write no longer drags the position back
   * to where it fell asleep — it only contributes its furthest mark, and the
   * caller is told the server's position so it can catch up.
   */
  async updateBookProgress(id: string, index: number, reachedAt: number = Date.now()): Promise<ProgressWriteResult> {
    const currentBookRef = doc(this.booksCollection, id);
    let snap;
    try {
      snap = await getDoc(currentBookRef);
    } catch (e) {
      console.warn("[Storage] Could not read progress before writing", e);
      return { wordIndex: index, reachedAt, furthestWordIndex: index, accepted: false, offline: true };
    }

    const stored = snap.exists() ? (snap.data() as BookRecord).progress : undefined;
    const furthest = Math.max(index, stored?.furthestWordIndex || 0, stored?.wordIndex || 0);

    // Offline, this snapshot is only what the cache last saw, so it cannot
    // settle a conflict. Queueing a write here is exactly how a sleeping tab
    // used to win against a device that had read further: leave it to the
    // caller's local record and reconcile once the server answers.
    if (snap.metadata?.fromCache === true) {
      return { wordIndex: index, reachedAt, furthestWordIndex: furthest, accepted: false, offline: true };
    }

    const storedReachedAt = stored?.lastReadAt || 0;
    const isStale = !!stored && storedReachedAt > reachedAt && stored.wordIndex !== index;

    try {
      await updateDoc(currentBookRef, isStale
        ? { 'progress.furthestWordIndex': furthest }
        : {
          'progress.wordIndex': index,
          'progress.lastReadAt': reachedAt,
          'progress.furthestWordIndex': furthest
        });
    } catch (e) {
      console.error("Failed to update progress", e);
      return { wordIndex: index, reachedAt, furthestWordIndex: furthest, accepted: false, offline: true };
    }

    if (isStale) {
      console.log(`[Storage] Kept the newer saved position ${stored!.wordIndex} over this device's older ${index}.`);
      return {
        wordIndex: stored!.wordIndex,
        reachedAt: storedReachedAt,
        furthestWordIndex: furthest,
        accepted: false,
        offline: false
      };
    }
    return { wordIndex: index, reachedAt, furthestWordIndex: furthest, accepted: true, offline: false };
  }

  async updateBookWpm(id: string, wpm: number): Promise<void> {
    await updateDoc(doc(this.booksCollection, id), { 'settings.wpm': wpm });
  }

  async updateBookStats(id: string, stats: Partial<BookRecord['progress'] & { vanityWpmRatio?: number; wpm?: number }>): Promise<void> {
    const updates: any = {};
    if (stats.cumulativeWordsRead !== undefined) updates['progress.cumulativeWordsRead'] = stats.cumulativeWordsRead;
    if (stats.cumulativeExpectedWords !== undefined) updates['progress.cumulativeExpectedWords'] = stats.cumulativeExpectedWords;
    if (stats.cumulativeDurationSeconds !== undefined) updates['progress.cumulativeDurationSeconds'] = stats.cumulativeDurationSeconds;
    if (stats.vanityWpmRatio !== undefined) updates['settings.vanityWpmRatio'] = stats.vanityWpmRatio;
    if (stats.wpm !== undefined) updates['settings.wpm'] = stats.wpm;

    if (Object.keys(updates).length > 0) {
      await updateDoc(doc(this.booksCollection, id), updates);
    }
  }

  async updateBookRealEndQuote(id: string, quote: string): Promise<void> {
    await updateDoc(doc(this.booksCollection, id), { 'analysis.realEndQuote': quote });
  }

  async updateBookRealEndIndex(id: string, index: number): Promise<void> {
    await updateDoc(doc(this.booksCollection, id), { 'analysis.realEndIndex': index });
  }

  async updateBookTotalWords(id: string, totalWords: number): Promise<void> {
    await updateDoc(doc(this.booksCollection, id), { 'meta.totalWords': totalWords });
  }

  async updateBookFinishedDate(id: string, date: number): Promise<void> {
    await updateDoc(doc(this.booksCollection, id), { 'meta.dateFinished': date });
  }

  async updateBookArchived(id: string, archived: boolean): Promise<void> {
    await updateDoc(doc(this.booksCollection, id), { archived });
  }

  async updateBookTitle(id: string, title: string): Promise<void> {
    await updateDoc(doc(this.booksCollection, id), { 'meta.title': title });
  }

  async addIllustration(bookId: string, prompt: string, base64: string, wordIndex: number): Promise<IllustrationRecord> {
    const id = crypto.randomUUID();
    const now = Date.now();

    let url = "";
    if (firebaseStorage) {
        const storageRef = ref(firebaseStorage, `users/${this.userId}/books/${bookId}/illustrations/${id}.png`);
        const response = await fetch(`data:image/png;base64,${base64}`);
        const blob = await response.blob();
        await uploadBytes(storageRef, blob);
        url = await getDownloadURL(storageRef);
    }

    const illustration: IllustrationRecord = {
        id,
        prompt: prompt.length > 2000 ? prompt.slice(0, 2000) : prompt,
        url,
        createdAt: now,
        wordIndex
    };

    const illustrationsColl = collection(this.booksCollection, bookId, 'illustrations');
    await setDoc(doc(illustrationsColl, id), illustration);

    return illustration;
  }

  async getIllustrations(bookId: string): Promise<IllustrationRecord[]> {
    const illustrationsColl = collection(this.booksCollection, bookId, 'illustrations');
    const q = query(illustrationsColl, orderBy('createdAt', 'desc'));
    const snapshot = await getDocs(q);
    return snapshot.docs.map(d => d.data() as IllustrationRecord);
  }

  async uploadRecording(
    blob: Blob,
    options: {
      mimeType?: string;
      durationMs?: number;
      note?: string;
      telemetry?: {
        summary: RecordingRecord['telemetrySummary'];
        [key: string]: unknown;
      };
    } = {}
  ): Promise<RecordingRecord> {
    if (!firebaseStorage) {
      throw new Error('Firebase Storage not initialized');
    }

    const id = crypto.randomUUID();
    const createdAt = Date.now();
    const mimeType = options.mimeType || blob.type || 'video/webm';
    const ext = mimeTypeToVideoExtension(mimeType);
    const storagePath = `users/${this.userId}/recordings/${id}.${ext}`;
    const storageRef = ref(firebaseStorage, storagePath);

    await uploadBytes(storageRef, blob, { contentType: mimeType });
    const url = await getDownloadURL(storageRef);

    let telemetryUrl: string | undefined;
    let telemetryStoragePath: string | undefined;
    if (options.telemetry) {
      telemetryStoragePath = `users/${this.userId}/recordings/${id}-telemetry.json`;
      const telemetryRef = ref(firebaseStorage, telemetryStoragePath);
      const telemetryBlob = new Blob([JSON.stringify(options.telemetry, null, 2)], { type: 'application/json' });
      await uploadBytes(telemetryRef, telemetryBlob, { contentType: 'application/json' });
      telemetryUrl = await getDownloadURL(telemetryRef);
    }

    const record: RecordingRecord = {
      id,
      url,
      storagePath,
      mimeType,
      sizeBytes: blob.size,
      createdAt,
      ...(options.durationMs !== undefined ? { durationMs: options.durationMs } : {}),
      ...(options.note?.trim() ? { note: options.note.trim() } : {}),
      ...(telemetryUrl ? { telemetryUrl } : {}),
      ...(telemetryStoragePath ? { telemetryStoragePath } : {}),
      ...(options.telemetry?.summary ? { telemetrySummary: options.telemetry.summary } : {}),
    };

    await setDoc(doc(this.recordingsCollection, id), record);
    return record;
  }

  async uploadTelemetry(
    telemetry: {
      durationMs?: number;
      summary: RecordingRecord['telemetrySummary'];
      [key: string]: unknown;
    },
    options: { note?: string } = {}
  ): Promise<RecordingRecord> {
    if (!firebaseStorage) {
      throw new Error('Firebase Storage not initialized');
    }

    const id = crypto.randomUUID();
    const createdAt = Date.now();
    const telemetryStoragePath = `users/${this.userId}/recordings/${id}-telemetry.json`;
    const telemetryRef = ref(firebaseStorage, telemetryStoragePath);
    const telemetryBlob = new Blob([JSON.stringify(telemetry, null, 2)], { type: 'application/json' });

    await uploadBytes(telemetryRef, telemetryBlob, { contentType: 'application/json' });
    const telemetryUrl = await getDownloadURL(telemetryRef);

    const record: RecordingRecord = {
      id,
      sizeBytes: telemetryBlob.size,
      createdAt,
      telemetryUrl,
      telemetryStoragePath,
      ...(telemetry.durationMs !== undefined ? { durationMs: telemetry.durationMs } : {}),
      ...(options.note?.trim() ? { note: options.note.trim() } : {}),
      ...(telemetry.summary ? { telemetrySummary: telemetry.summary } : {}),
    };

    await setDoc(doc(this.recordingsCollection, id), record);
    return record;
  }

  async getRecordings(): Promise<RecordingRecord[]> {
    const q = query(this.recordingsCollection, orderBy('createdAt', 'desc'));
    const snapshot = await getDocs(q);
    return snapshot.docs.map(d => d.data() as RecordingRecord);
  }

  async deleteRecording(id: string, storagePath?: string, telemetryStoragePath?: string): Promise<void> {
    await deleteDoc(doc(this.recordingsCollection, id));
    if (firebaseStorage && storagePath) {
      try {
        await deleteObject(ref(firebaseStorage, storagePath));
      } catch (e) {
        console.warn('Failed to delete recording file from storage', e);
      }
    }
    if (firebaseStorage && telemetryStoragePath) {
      try {
        await deleteObject(ref(firebaseStorage, telemetryStoragePath));
      } catch (e) {
        console.warn('Failed to delete recording telemetry from storage', e);
      }
    }
  }

  async logReadingSession(sessionData: Omit<ReadingSession, 'id'>): Promise<void> {
    const sessionRef = doc(this.sessionsCollection);
    const session: ReadingSession = { ...sessionData, id: sessionRef.id };

    // Held so the next aggregation reflects this session even though the write
    // below has not been acknowledged yet. Offline that acknowledgement only
    // arrives on reconnect, and awaiting it used to stall the stats refresh
    // that callers chain onto this promise.
    this.pendingSessions.push(session);
    this.savePendingSessions();

    setDoc(sessionRef, session).catch(e => console.error("Failed to persist reading session", e));
  }

  /**
   * Reads a collection, falling back to the offline cache.
   *
   * getDocs() normally resolves from the local cache on its own when the device
   * is offline, but on a connection that is reachable-yet-dead (captive portal,
   * dropped tunnel) it can sit waiting for a server that never answers. The
   * timeout means the stats screen renders from cache instead of hanging.
   */
  private async readCollectionCached(coll: ReturnType<typeof collection>): Promise<ReadingSession[] | null> {
    const SERVER_READ_TIMEOUT_MS = 4000;
    const toSessions = (snap: Awaited<ReturnType<typeof getDocs>>) =>
      snap.docs.map(d => d.data() as ReadingSession);

    const server = getDocs(coll);
    // Swallow the rejection here so the losing side of the race below can never
    // surface as an unhandled rejection. Treat an empty snapshot served from an
    // offline/cold cache as unknown (null), never as an authoritative empty log.
    const serverResult = server.then(
      snap => (snap.empty && snap.metadata?.fromCache ? null : toSessions(snap)),
      () => null
    );

    const timedOut = Symbol('timeout');
    let timerId: ReturnType<typeof setTimeout>;
    const timer = new Promise<typeof timedOut>(resolve => {
      timerId = setTimeout(() => resolve(timedOut), SERVER_READ_TIMEOUT_MS);
    });

    const first = await Promise.race([serverResult, timer]).finally(() => clearTimeout(timerId));
    if (first !== timedOut && first !== null) return first;

    try {
      const cached = toSessions(await getDocsFromCache(coll));
      if (cached.length > 0) return cached;
      if (first === timedOut) {
        // Nothing cached yet, so the slow server read is the only hope.
        return await serverResult;
      }
      return null;
    } catch (cacheErr) {
      if (first === timedOut) {
        // Nothing cached yet, so the slow server read is the only hope.
        return await serverResult;
      }
      console.error("[Storage] Collection read failed online and from cache", cacheErr);
      return null;
    }
  }

  /**
   * The full raw session log. This is the source of truth for all reading
   * stats; the aggregated collection is only a derived cache of it.
   */
  async getRawSessions(): Promise<ReadingSession[]> {
    return (await this.readCollectionCached(this.sessionsCollection)) ?? [];
  }

  private foldPendingSessions(base: ReadingSession[]): ReadingSession[] {
    let result = base;
    for (const pending of this.pendingSessions) {
      result = mergeSessionIntoAggregates(result, pending);
    }
    return result;
  }

  private async readAggregatedDocsRaw(): Promise<ReadingSession[]> {
    return (await this.readCollectionCached(this.aggregatedSessionsCollection)) ?? [];
  }

  /**
   * Fast offline/cache-first read of aggregated daily stats with any local
   * un-reconciled reading sessions folded on top. Safe in airplane mode.
   */
  async getCachedAggregatedSessions(bookId?: string): Promise<ReadingSession[]> {
    let base: ReadingSession[] = [];
    try {
      const snap = await getDocsFromCache(this.aggregatedSessionsCollection);
      base = snap.docs.map(d => d.data() as ReadingSession);
    } catch {
      base = [];
    }
    let sessions = this.foldPendingSessions(base);
    if (bookId) {
      sessions = sessions.filter(s => s.bookId === bookId);
    }
    return sessions.sort((a, b) => b.startTime - a.startTime);
  }

  async getAggregatedSessions(bookId?: string): Promise<ReadingSession[]> {
    let sessions = this.foldPendingSessions(await this.readAggregatedDocsRaw());
    if (bookId) {
      sessions = sessions.filter(s => s.bookId === bookId);
    }
    return sessions.sort((a, b) => b.startTime - a.startTime);
  }

  async getSessions(bookId?: string): Promise<ReadingSession[]> {
    return this.getAggregatedSessions(bookId);
  }

  async clearFutureSessions(bookId: string, currentIndex: number): Promise<void> {
    if (!firestore) return;

    // 1. Find ALL raw sessions for this book
    const allSessionsQ = query(
      this.sessionsCollection,
      where('bookId', '==', bookId)
    );
    const allSessionsSnap = await getDocs(allSessionsQ);
    const allRawSessions = allSessionsSnap.docs.map(d => d.data() as ReadingSession);

    const remainingRawSessions = allRawSessions.filter(s => s.endWordIndex <= currentIndex);
    const sessionsToDeleteRefs = allSessionsSnap.docs
      .filter(d => (d.data() as ReadingSession).endWordIndex > currentIndex)
      .map(d => d.ref);

    // 2. Find ALL aggregated sessions for this book
    const aggQ = query(
      this.aggregatedSessionsCollection,
      where('bookId', '==', bookId)
    );
    const aggSnap = await getDocs(aggQ);

    // 3. Calculate new cumulative stats from remaining raw sessions
    let newCumulativeWords = 0;
    let newCumulativeDuration = 0;
    for (const s of remainingRawSessions) {
      newCumulativeWords += (s.wordsRead || Math.max(0, s.endWordIndex - s.startWordIndex));
      newCumulativeDuration += s.durationSeconds;
    }
    // Reset calibration by setting expected equal to actual words
    const newCumulativeExpected = newCumulativeWords;

    // 4. Aggregate remaining sessions locally
    const createSessions = buildAggregatedSessions(remainingRawSessions);
    const survivingAggIds = new Set(createSessions.map(s => s.id));

    // 5. Run transaction to apply all changes atomically
    await runTransaction(firestore, async (transaction) => {
      // Delete raw sessions
      for (const ref of sessionsToDeleteRefs) {
        transaction.delete(ref);
      }
      // Delete aggregates that the surviving sessions no longer produce. Ids
      // are derived from the session key, so anything still in the new set is
      // overwritten below rather than deleted and re-created.
      for (const d of aggSnap.docs.filter(d => !survivingAggIds.has(d.id))) {
        transaction.delete(d.ref);
      }
      // Set NEW aggregated sessions
      for (const s of createSessions) {
        transaction.set(doc(this.aggregatedSessionsCollection, s.id), s);
      }

      // Update book's furthestWordIndex and reset cumulative stats
      const bookRef = doc(this.booksCollection, bookId);
      transaction.update(bookRef, {
        'progress.furthestWordIndex': currentIndex,
        'progress.cumulativeWordsRead': newCumulativeWords,
        'progress.cumulativeExpectedWords': newCumulativeExpected,
        'progress.cumulativeDurationSeconds': newCumulativeDuration
      });

      // Note: We do NOT reset the global lastAggregationTime here.
      // The targeted re-aggregation above handles the consistency for this book.
    });

    const nextPending = this.pendingSessions.filter(
      s => !(s.bookId === bookId && s.endWordIndex > currentIndex)
    );
    if (nextPending.length !== this.pendingSessions.length) {
      this.pendingSessions = nextPending;
      this.savePendingSessions();
    }
  }

  async deleteRecentSessions(bookId: string, hours: number = 1): Promise<void> {
    if (!firestore) return;

    const cutoffTime = Date.now() - (hours * 60 * 60 * 1000);
    
    // 1. Find recent raw sessions for this book
    const rawSessionsQ = query(
      this.sessionsCollection,
      where('bookId', '==', bookId)
    );
    const rawSessionsSnap = await getDocs(rawSessionsQ);

    // 2. Find recent aggregated sessions for this book
    const aggQ = query(
      this.aggregatedSessionsCollection,
      where('bookId', '==', bookId)
    );
    const aggSnap = await getDocs(aggQ);

    const rawToDelete = rawSessionsSnap.docs.filter(d => (d.data() as ReadingSession).startTime >= cutoffTime);
    const aggToDelete = aggSnap.docs.filter(d => (d.data() as ReadingSession).startTime >= cutoffTime);

    // 3. Delete them atomically
    await runTransaction(firestore, async (transaction) => {
      for (const d of rawToDelete) {
        transaction.delete(d.ref);
      }
      for (const d of aggToDelete) {
        transaction.delete(d.ref);
      }
    });

    const nextPending = this.pendingSessions.filter(
      s => !(s.bookId === bookId && s.startTime >= cutoffTime)
    );
    if (nextPending.length !== this.pendingSessions.length) {
      this.pendingSessions = nextPending;
      this.savePendingSessions();
    }
    
    // Note: We avoid eagerly recalculating cumulative progress attributes here 
    // to strictly preserve the visual progress index during debug purges.
  }

  /**
   * Deletes raw reading sessions whose effective speed is physically
   * implausible (e.g. an old entry showing a single page "read" over many
   * hours, caused by historical timing bugs) and recomputes the affected books'
   * cumulative stats from what survives.
   *
   * The aggregated collection is not touched here: it is rebuilt from the raw
   * log by aggregateSessions(), which runs straight after this on load, so any
   * implausible aggregate disappears on its own.
   *
   * Returns the number of session documents removed.
   */
  async pruneImplausibleSessions(preloadedRawSessions?: ReadingSession[]): Promise<number> {
    if (!firestore) return 0;

    try {
      const rawSessions = preloadedRawSessions ?? await this.getRawSessions();
      const implausible = rawSessions.filter(isImplausiblySlowSession);
      const implausibleIds = new Set(implausible.map(s => s.id));

      const nextPending = this.pendingSessions.filter(
        s => !implausibleIds.has(s.id) && !isImplausiblySlowSession(s)
      );
      if (nextPending.length !== this.pendingSessions.length) {
        this.pendingSessions = nextPending;
        this.savePendingSessions();
      }

      if (implausible.length === 0) return 0;

      const affectedBookIds = new Set(implausible.map(s => s.bookId));
      let deletedCount = 0;

      // Rebuild each affected book independently to keep the batches small.
      for (const bookId of affectedBookIds) {
        const bookSessions = rawSessions.filter(s => s.bookId === bookId);
        const toDelete = bookSessions.filter(s => implausibleIds.has(s.id));
        const remaining = bookSessions.filter(s => !implausibleIds.has(s.id));

        // Recompute cumulative stats from the surviving raw sessions.
        let cumulativeWords = 0;
        let cumulativeDuration = 0;
        for (const s of remaining) {
          cumulativeWords += getSessionWordsRead(s);
          cumulativeDuration += s.durationSeconds;
        }

        // A batch rather than a transaction so this stays usable offline; the
        // book document is read up front instead of inside a transaction.
        const bookRef = doc(this.booksCollection, bookId);
        const bookSnap = await getDoc(bookRef);
        const batch = writeBatch(firestore);
        for (const s of toDelete) batch.delete(doc(this.sessionsCollection, s.id));
        if (bookSnap.exists()) {
          batch.update(bookRef, {
            'progress.cumulativeWordsRead': cumulativeWords,
            'progress.cumulativeExpectedWords': cumulativeWords,
            'progress.cumulativeDurationSeconds': cumulativeDuration,
          });
        }
        // Not awaited: offline a commit only settles once the network returns,
        // and this runs on the app's load path.
        batch.commit().catch(e => console.error("Prune write failed", e));

        deletedCount += toDelete.length;
      }

      console.log(`[Storage] Pruned implausibly slow sessions across ${affectedBookIds.size} book(s); removed ${deletedCount} session doc(s).`);
      return deletedCount;
    } catch (e) {
      console.error("Failed to prune implausible sessions", e);
      return 0;
    }
  }

  /**
   * Reconciles aggregatedSessions against the raw session log in a single pass
   * (one raw collection read instead of two). Intended to run only on demand
   * when stats are opened and dirty/stale, never on cold app startup.
   */
  async reconcileSessions(): Promise<ReadingSession[]> {
    if (!firestore) return [];
    const t0 = performance.now();
    const fetched = await this.readCollectionCached(this.sessionsCollection);
    if (fetched === null) {
      return this.getCachedAggregatedSessions();
    }
    const rawBytes = estimateJsonBytes(fetched);
    const implausibleIds = new Set(
      fetched.filter(isImplausiblySlowSession).map(s => s.id)
    );
    if (implausibleIds.size > 0) {
      await this.pruneImplausibleSessions(fetched);
    }
    const surviving = implausibleIds.size > 0
      ? fetched.filter(s => !implausibleIds.has(s.id))
      : fetched;
    const aggregates = await this.aggregateSessions(surviving);
    this.recordStartupTiming({
      event: 'reconcileSessionsRaw',
      durationMs: Math.round(performance.now() - t0),
      meta: {
        rawCount: fetched.length,
        rawBytes,
        pruned: implausibleIds.size,
        aggregates: aggregates.length,
      },
    });
    return aggregates;
  }

  async getParsedBook(bookId: string): Promise<ParsedBookCacheEntry | undefined> {
    try {
      const entry = await this.fileCache.getParsedBook(bookId);
      if (!entry || entry.version !== PARSED_BOOK_CACHE_VERSION) return undefined;
      return entry;
    } catch (e) {
      console.warn('[Storage] Failed to read parsed book cache:', e);
      return undefined;
    }
  }

  async saveParsedBook(
    bookId: string,
    words: any[],
    sections: { label: string; startIndex: number }[],
    embeddedImages?: Record<string, Blob>
  ): Promise<void> {
    try {
      await this.fileCache.saveParsedBook(bookId, {
        version: PARSED_BOOK_CACHE_VERSION,
        words,
        sections,
        ...(embeddedImages ? { embeddedImages } : {}),
        cachedAt: Date.now(),
      });
    } catch (e) {
      console.warn('[Storage] Failed to save parsed book cache:', e);
    }
  }

  /**
   * Fire-and-forget upload of lightweight startup/load timing telemetry under
   * `users/{uid}/debugTimings` so mobile timings can be inspected without screenshots.
   * Never throws or blocks the caller.
   */
  recordStartupTiming(entry: StartupTimingEntry): void {
    if (!firestore) return;
    try {
      const cleanMeta: Record<string, string | number | boolean> = {};
      if (entry.meta) {
        for (const [k, v] of Object.entries(entry.meta)) {
          if (v !== undefined) {
            cleanMeta[k] = v;
          }
        }
      }

      const network = getNetworkInfo();
      const payload = {
        event: entry.event,
        durationMs: Math.round(entry.durationMs),
        timestamp: Date.now(),
        buildId: typeof __BUILD_ID__ !== 'undefined' ? __BUILD_ID__ : 'dev',
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 120) : 'unknown',
        ...(network ? { network } : {}),
        meta: cleanMeta,
      };

      void setDoc(doc(this.debugTimingsCollection), payload).catch(() => {
        // Telemetry upload must never interfere with reading or offline use.
      });
    } catch {
      // Swallow synchronous errors (e.g. uninitialized mock state).
    }
  }

  /**
   * Uploads buffered console logs to `users/{uid}/debugTimings` (already allowed
   * by firestore.rules) so users on mobile/tablet can share logs without screenshots.
   */
  async uploadDebugLogs(
    logsText: string,
    meta?: { logCount?: number; origin?: string }
  ): Promise<string> {
    if (!firestore) {
      throw new Error('Cloud storage is not initialized');
    }
    const MAX_LOG_CHARS = 400_000;
    const truncated = logsText.length > MAX_LOG_CHARS;
    const safeText = truncated ? logsText.slice(-MAX_LOG_CHARS) : logsText;
    const network = getNetworkInfo();
    const docRef = doc(this.debugTimingsCollection);
    const payload = {
      event: 'debugLogs',
      durationMs: 0,
      timestamp: Date.now(),
      buildId: typeof __BUILD_ID__ !== 'undefined' ? __BUILD_ID__ : 'dev',
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 120) : 'unknown',
      ...(network ? { network } : {}),
      meta: {
        logCount: meta?.logCount ?? 0,
        origin: (meta?.origin ?? (typeof window !== 'undefined' ? window.location.origin : 'unknown')).slice(0, 200),
        truncated,
        logs: safeText,
      },
    };
    await setDoc(docRef, payload);
    return docRef.id;
  }
}
