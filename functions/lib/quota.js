"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_TITLE_LENGTH = exports.ALLOWED_BOOK_EXTENSIONS = exports.LISTED_ACCOUNT_QUOTAS = exports.LISTED_MAX_BOOK_BYTES = exports.DEFAULT_MAX_BOOK_BYTES = exports.LISTED_QUOTA_BYTES = exports.DEFAULT_QUOTA_BYTES = void 0;
exports.isListedEmail = isListedEmail;
exports.resolveQuotaLimitBytes = resolveQuotaLimitBytes;
exports.resolveMaxBookBytes = resolveMaxBookBytes;
exports.parseUserIdFromStoragePath = parseUserIdFromStoragePath;
exports.tokensEqual = tokensEqual;
exports.validateBookUpload = validateBookUpload;
const crypto = __importStar(require("node:crypto"));
exports.DEFAULT_QUOTA_BYTES = 100 * 1024 * 1024; // 100 MiB
exports.LISTED_QUOTA_BYTES = 1024 * 1024 * 1024; // 1 GiB
exports.DEFAULT_MAX_BOOK_BYTES = 50 * 1024 * 1024; // 50 MiB
exports.LISTED_MAX_BOOK_BYTES = 100 * 1024 * 1024; // 100 MiB
/**
 * Listed accounts that receive higher storage quotas (matched by verified,
 * lowercase email address). Additional accounts can be added here or overridden
 * per-UID via the server-only Firestore doc `users/{uid}/quota/usage` (`limitBytes`).
 */
exports.LISTED_ACCOUNT_QUOTAS = {
    "andrew@andrewchatham.com": exports.LISTED_QUOTA_BYTES,
};
exports.ALLOWED_BOOK_EXTENSIONS = new Set(["epub", "pdf"]);
exports.MAX_TITLE_LENGTH = 300;
function isListedEmail(email, emailVerified) {
    if (!email || !emailVerified)
        return false;
    return Object.prototype.hasOwnProperty.call(exports.LISTED_ACCOUNT_QUOTAS, email.toLowerCase());
}
function resolveQuotaLimitBytes(email, emailVerified, docOverrideBytes) {
    if (typeof docOverrideBytes === "number" && Number.isFinite(docOverrideBytes) && docOverrideBytes > 0) {
        return Math.floor(docOverrideBytes);
    }
    if (email && emailVerified) {
        const listed = exports.LISTED_ACCOUNT_QUOTAS[email.toLowerCase()];
        if (listed)
            return listed;
    }
    return exports.DEFAULT_QUOTA_BYTES;
}
function resolveMaxBookBytes(email, emailVerified, quotaLimitBytes) {
    const baseMax = isListedEmail(email, emailVerified) ? exports.LISTED_MAX_BOOK_BYTES : exports.DEFAULT_MAX_BOOK_BYTES;
    if (typeof quotaLimitBytes === "number" && Number.isFinite(quotaLimitBytes) && quotaLimitBytes > 0) {
        return Math.min(baseMax, quotaLimitBytes);
    }
    return baseMax;
}
function parseUserIdFromStoragePath(objectPath) {
    if (!objectPath)
        return null;
    const match = /^users\/([^/]+)\/.+$/.exec(objectPath);
    return match ? match[1] : null;
}
function tokensEqual(expected, provided) {
    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(provided, "utf8");
    if (a.length !== b.length)
        return false;
    return crypto.timingSafeEqual(a, b);
}
/**
 * Validates extension, size, and magic bytes for books uploaded via `importBook`.
 * EPUB files are ZIP archives (`PK\x03\x04`); PDF files start with `%PDF-`.
 */
function validateBookUpload(extension, body, maxBookBytes) {
    if (!exports.ALLOWED_BOOK_EXTENSIONS.has(extension)) {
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
        const isZip = body.length >= 4 &&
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
    const isPdf = body.length >= 5 &&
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
//# sourceMappingURL=quota.js.map