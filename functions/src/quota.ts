import * as crypto from "node:crypto";

export const DEFAULT_QUOTA_BYTES = 100 * 1024 * 1024; // 100 MiB
export const LISTED_QUOTA_BYTES = 1024 * 1024 * 1024; // 1 GiB

export const DEFAULT_MAX_BOOK_BYTES = 50 * 1024 * 1024; // 50 MiB
export const LISTED_MAX_BOOK_BYTES = 100 * 1024 * 1024; // 100 MiB

/**
 * Listed accounts that receive higher storage quotas (matched by verified,
 * lowercase email address). Additional accounts can be added here or overridden
 * per-UID via the server-only Firestore doc `users/{uid}/quota/usage` (`limitBytes`).
 */
export const LISTED_ACCOUNT_QUOTAS: Record<string, number> = {
  "andrew@andrewchatham.com": LISTED_QUOTA_BYTES,
};

export const ALLOWED_BOOK_EXTENSIONS = new Set(["epub", "pdf"]);
export const MAX_TITLE_LENGTH = 300;

export function isListedEmail(email: string | undefined, emailVerified: boolean | undefined): boolean {
  if (!email || !emailVerified) return false;
  return Object.prototype.hasOwnProperty.call(LISTED_ACCOUNT_QUOTAS, email.toLowerCase());
}

export function resolveQuotaLimitBytes(
  email: string | undefined,
  emailVerified: boolean | undefined,
  docOverrideBytes?: unknown,
): number {
  if (typeof docOverrideBytes === "number" && Number.isFinite(docOverrideBytes) && docOverrideBytes > 0) {
    return Math.floor(docOverrideBytes);
  }
  if (email && emailVerified) {
    const listed = LISTED_ACCOUNT_QUOTAS[email.toLowerCase()];
    if (listed) return listed;
  }
  return DEFAULT_QUOTA_BYTES;
}

export function resolveMaxBookBytes(
  email: string | undefined,
  emailVerified: boolean | undefined,
  quotaLimitBytes?: number,
): number {
  const baseMax = isListedEmail(email, emailVerified) ? LISTED_MAX_BOOK_BYTES : DEFAULT_MAX_BOOK_BYTES;
  if (typeof quotaLimitBytes === "number" && Number.isFinite(quotaLimitBytes) && quotaLimitBytes > 0) {
    return Math.min(baseMax, quotaLimitBytes);
  }
  return baseMax;
}

export function parseUserIdFromStoragePath(objectPath: string | undefined): string | null {
  if (!objectPath) return null;
  const match = /^users\/([^/]+)\/.+$/.exec(objectPath);
  return match ? match[1] : null;
}

export function tokensEqual(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export interface BookValidationResult {
  ok: true;
  contentType: string;
}

export interface BookValidationError {
  ok: false;
  status: number;
  error: string;
}

/**
 * Validates extension, size, and magic bytes for books uploaded via `importBook`.
 * EPUB files are ZIP archives (`PK\x03\x04`); PDF files start with `%PDF-`.
 */
export function validateBookUpload(
  extension: string,
  body: Buffer | Uint8Array | undefined,
  maxBookBytes: number,
): BookValidationResult | BookValidationError {
  if (!ALLOWED_BOOK_EXTENSIONS.has(extension)) {
    return { ok: false, status: 400, error: "Unsupported file extension (allowed: epub, pdf)" };
  }
  if (!body || body.length === 0) {
    return { ok: false, status: 400, error: "Empty file body" };
  }
  if (body.length > maxBookBytes) {
    return {
      ok: false,
      status: 413,
      error: `File exceeds maximum allowed size (${Math.round(maxBookBytes / (1024 * 1024))} MiB)`,
    };
  }

  if (extension === "epub") {
    const isZip =
      body.length >= 4 &&
      body[0] === 0x50 &&
      body[1] === 0x4b &&
      (body[2] === 0x03 || body[2] === 0x05 || body[2] === 0x07) &&
      (body[3] === 0x04 || body[3] === 0x06 || body[3] === 0x08);
    if (!isZip) {
      return { ok: false, status: 400, error: "Invalid EPUB file (expected ZIP header)" };
    }
    return { ok: true, contentType: "application/epub+zip" };
  }

  // extension === "pdf"
  const isPdf =
    body.length >= 5 &&
    body[0] === 0x25 && // %
    body[1] === 0x50 && // P
    body[2] === 0x44 && // D
    body[3] === 0x46 && // F
    body[4] === 0x2d; // -
  if (!isPdf) {
    return { ok: false, status: 400, error: "Invalid PDF file (expected %PDF- header)" };
  }
  return { ok: true, contentType: "application/pdf" };
}
