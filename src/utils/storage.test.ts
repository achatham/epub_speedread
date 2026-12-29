import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockGetDocs = vi.fn();
const mockGetDocsFromCache = vi.fn();
const mockRunTransaction = vi.fn();
const mockWriteBatch = vi.fn();
const mockSetDoc = vi.fn();
const mockGetDoc = vi.fn();
const mockUpdateDoc = vi.fn();
const mockDeleteDoc = vi.fn();

let docIdCounter = 0;

vi.mock('idb', () => ({
  openDB: vi.fn().mockResolvedValue({
    get: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  }),
}));

vi.mock('./firebase', () => ({
  db: {},
  storage: null,
}));

vi.mock('firebase/storage', () => ({
  ref: vi.fn(),
  uploadBytes: vi.fn(),
  getDownloadURL: vi.fn(),
  getBlob: vi.fn(),
  deleteObject: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_parent: unknown, name: string) => ({ name })),
  doc: vi.fn((coll: { name?: string }, id?: string) => ({
    id: id ?? `auto-${++docIdCounter}`,
    coll: coll?.name ?? 'root',
  })),
  query: vi.fn((coll: unknown) => coll),
  where: vi.fn(),
  orderBy: vi.fn(),
  setDoc: (...args: unknown[]) => mockSetDoc(...args),
  getDocs: (...args: unknown[]) => mockGetDocs(...args),
  getDocsFromCache: (...args: unknown[]) => mockGetDocsFromCache(...args),
  getDoc: (...args: unknown[]) => mockGetDoc(...args),
  getDocFromCache: vi.fn().mockResolvedValue({ exists: () => false }),
  updateDoc: (...args: unknown[]) => mockUpdateDoc(...args),
  deleteDoc: (...args: unknown[]) => mockDeleteDoc(...args),
  runTransaction: (...args: unknown[]) => mockRunTransaction(...args),
  writeBatch: (...args: unknown[]) => mockWriteBatch(...args),
}));

import { FirestoreStorage, type ReadingSession } from './storage';

function makeSnap(docs: ReadingSession[], fromCache = false) {
  return {
    empty: docs.length === 0,
    metadata: { fromCache },
    docs: docs.map(d => ({ id: d.id, ref: { id: d.id }, data: () => d })),
  };
}

describe('FirestoreStorage session safety', () => {
  const existingAggregate: ReadingSession = {
    id: 'agg-1',
    bookId: 'book-1',
    bookTitle: 'Book One',
    startTime: Date.now() - 86_400_000,
    endTime: Date.now() - 86_400_000 + 60_000,
    durationSeconds: 60,
    startWordIndex: 0,
    endWordIndex: 250,
    wordsRead: 250,
    type: 'rsvp',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    docIdCounter = 0;

    mockSetDoc.mockResolvedValue(undefined);
    mockGetDoc.mockResolvedValue({ exists: () => true, data: () => ({}) });
    mockWriteBatch.mockReturnValue({
      set: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      commit: vi.fn().mockResolvedValue(undefined),
    });
    mockRunTransaction.mockImplementation(async (_db: unknown, fn: (tx: unknown) => Promise<void>) => {
      await fn({
        set: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
      });
    });
  });

  it('treats an empty fromCache snapshot as null in aggregateSessions so existing aggregates are never wiped', async () => {
    const storage = new FirestoreStorage('user-1');

    mockGetDocs.mockImplementation(async (coll: { name: string }) => {
      if (coll.name === 'sessions') {
        return makeSnap([], true);
      }
      if (coll.name === 'aggregatedSessions') {
        return makeSnap([existingAggregate], false);
      }
      return makeSnap([], false);
    });
    mockGetDocsFromCache.mockResolvedValue(makeSnap([], true));

    const result = await storage.aggregateSessions();

    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('agg-1');
    expect(mockWriteBatch).not.toHaveBeenCalled();
  });

  it('prunes matching pending sessions on clearFutureSessions so they do not resurrect', async () => {
    const storage = new FirestoreStorage('user-1');
    const now = Date.now();
    await storage.logReadingSession({
      bookId: 'book-1',
      bookTitle: 'Book One',
      startTime: now - 10_000,
      endTime: now,
      durationSeconds: 10,
      startWordIndex: 100,
      endWordIndex: 200,
      wordsRead: 100,
      type: 'rsvp',
    });

    mockGetDocs.mockResolvedValue(makeSnap([], false));
    mockGetDocsFromCache.mockResolvedValue(makeSnap([], true));

    await storage.clearFutureSessions('book-1', 150);

    expect(storage.hasPendingSessions()).toBe(false);
    expect(await storage.getCachedAggregatedSessions('book-1')).toEqual([]);
    expect(await storage.getAggregatedSessions('book-1')).toEqual([]);
  });

  it('prunes matching pending sessions on deleteRecentSessions so they do not resurrect', async () => {
    const storage = new FirestoreStorage('user-1');
    const now = Date.now();
    await storage.logReadingSession({
      bookId: 'book-1',
      bookTitle: 'Book One',
      startTime: now - 5_000,
      endTime: now,
      durationSeconds: 5,
      startWordIndex: 0,
      endWordIndex: 50,
      wordsRead: 50,
      type: 'rsvp',
    });

    mockGetDocs.mockResolvedValue(makeSnap([], false));
    mockGetDocsFromCache.mockResolvedValue(makeSnap([], true));

    await storage.deleteRecentSessions('book-1', 1);

    expect(storage.hasPendingSessions()).toBe(false);
    expect(await storage.getCachedAggregatedSessions('book-1')).toEqual([]);
    expect(await storage.getAggregatedSessions('book-1')).toEqual([]);
  });

  it('prunes implausible pending sessions even when Firestore returns zero implausible docs', async () => {
    const storage = new FirestoreStorage('user-1');
    const now = Date.now();
    // 10 words over 3600s is implausibly slow
    await storage.logReadingSession({
      bookId: 'book-1',
      bookTitle: 'Book One',
      startTime: now - 3_600_000,
      endTime: now,
      durationSeconds: 3600,
      startWordIndex: 0,
      endWordIndex: 10,
      wordsRead: 10,
      type: 'paginated',
    });

    mockGetDocs.mockResolvedValue(makeSnap([], false));
    mockGetDocsFromCache.mockResolvedValue(makeSnap([], true));

    const deleted = await storage.pruneImplausibleSessions([]);

    expect(deleted).toBe(0);
    expect(storage.hasPendingSessions()).toBe(false);
    expect(await storage.getCachedAggregatedSessions('book-1')).toEqual([]);
    expect(await storage.getAggregatedSessions('book-1')).toEqual([]);
  });
});
