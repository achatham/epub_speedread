import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_BOOK_BYTES,
  DEFAULT_QUOTA_BYTES,
  LISTED_MAX_BOOK_BYTES,
  LISTED_QUOTA_BYTES,
  parseUserIdFromStoragePath,
  resolveMaxBookBytes,
  resolveQuotaLimitBytes,
  tokensEqual,
  validateBookUpload,
} from './quota';

describe('quota resolution', () => {
  it('defaults to 100 MiB for unlisted or unverified accounts', () => {
    expect(resolveQuotaLimitBytes(undefined, false)).toBe(DEFAULT_QUOTA_BYTES);
    expect(resolveQuotaLimitBytes('random@example.com', true)).toBe(DEFAULT_QUOTA_BYTES);
    // Unverified email must NOT receive the listed quota.
    expect(resolveQuotaLimitBytes('andrew@andrewchatham.com', false)).toBe(DEFAULT_QUOTA_BYTES);
  });

  it('grants 1 GiB to listed verified accounts (case-insensitive)', () => {
    expect(resolveQuotaLimitBytes('andrew@andrewchatham.com', true)).toBe(LISTED_QUOTA_BYTES);
    expect(resolveQuotaLimitBytes('ANDREW@ANDREWCHATHAM.COM', true)).toBe(LISTED_QUOTA_BYTES);
  });

  it('prefers an explicit positive Firestore override when present', () => {
    expect(resolveQuotaLimitBytes('random@example.com', true, 500_000_000)).toBe(500_000_000);
    expect(resolveQuotaLimitBytes('random@example.com', true, 0)).toBe(DEFAULT_QUOTA_BYTES);
    expect(resolveQuotaLimitBytes('random@example.com', true, -10)).toBe(DEFAULT_QUOTA_BYTES);
  });

  it('resolves max per-book bytes for standard vs listed accounts', () => {
    expect(resolveMaxBookBytes('random@example.com', true)).toBe(DEFAULT_MAX_BOOK_BYTES);
    expect(resolveMaxBookBytes('andrew@andrewchatham.com', true)).toBe(LISTED_MAX_BOOK_BYTES);
    expect(resolveMaxBookBytes('random@example.com', true, 10_000_000)).toBe(10_000_000);
  });
});

describe('parseUserIdFromStoragePath', () => {
  it('extracts uid from user-scoped storage paths', () => {
    expect(parseUserIdFromStoragePath('users/abc123/books/book-1.epub')).toBe('abc123');
    expect(parseUserIdFromStoragePath('users/abc123/recordings/rec.webm')).toBe('abc123');
  });

  it('returns null for public or malformed paths', () => {
    expect(parseUserIdFromStoragePath('epubs/sample.epub')).toBeNull();
    expect(parseUserIdFromStoragePath('public/banner.png')).toBeNull();
    expect(parseUserIdFromStoragePath('users/abc123')).toBeNull();
    expect(parseUserIdFromStoragePath(undefined)).toBeNull();
  });
});

describe('tokensEqual', () => {
  it('matches identical tokens and rejects mismatched or different-length tokens', () => {
    expect(tokensEqual('u1-secret', 'u1-secret')).toBe(true);
    expect(tokensEqual('u1-secret', 'u1-secreX')).toBe(false);
    expect(tokensEqual('u1-secret', 'u1-short')).toBe(false);
  });
});

describe('validateBookUpload', () => {
  const validEpub = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
  const validPdf = Buffer.from('%PDF-1.7\n...');

  it('accepts valid EPUB and PDF payloads', () => {
    expect(validateBookUpload('epub', validEpub, DEFAULT_MAX_BOOK_BYTES)).toEqual({
      ok: true,
      contentType: 'application/epub+zip',
    });
    expect(validateBookUpload('pdf', validPdf, DEFAULT_MAX_BOOK_BYTES)).toEqual({
      ok: true,
      contentType: 'application/pdf',
    });
  });

  it('rejects unsupported extensions, empty bodies, oversized files, and bad magic bytes', () => {
    expect(validateBookUpload('mp4', validEpub, DEFAULT_MAX_BOOK_BYTES)).toMatchObject({ ok: false, status: 400 });
    expect(validateBookUpload('epub', Buffer.alloc(0), DEFAULT_MAX_BOOK_BYTES)).toMatchObject({ ok: false, status: 400 });
    expect(validateBookUpload('epub', validEpub, 2)).toMatchObject({ ok: false, status: 413 });
    expect(validateBookUpload('epub', Buffer.from('not a zip'), DEFAULT_MAX_BOOK_BYTES)).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(validateBookUpload('pdf', Buffer.from('not a pdf'), DEFAULT_MAX_BOOK_BYTES)).toMatchObject({
      ok: false,
      status: 400,
    });
  });
});
