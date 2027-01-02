import ePub from 'epubjs';
import { extractWordsFromDoc, extractWordsFromText, type ResolvedImage, type WordData } from './text-processing';
import { parseCss, resolveDocumentStyles, type CssRule } from './epub-css';
import { getGeminiApiKey, findRealEndOfBook } from './gemini';
import { type BookRecord, type FirestoreStorage } from './storage';

export interface ProcessedBook {
  title: string;
  words: WordData[];
  sections: { label: string; startIndex: number }[];
  wordIndex: number;
  wpm: number;
  realEndIndex: number | null;
  realEndQuote?: string;
}

export const findQuoteIndex = (quote: string, currentWords: WordData[]): number | null => {
  const quoteWords = quote.split(/\s+/).filter(w => w.length > 0).map(w => w.toLowerCase().replace(/[^\w]/g, ''));
  if (quoteWords.length > 0) {
    for (let i = currentWords.length - quoteWords.length; i >= 0; i--) {
      let match = true;
      for (let j = 0; j < quoteWords.length; j++) {
        const wordText = currentWords[i + j].text.toLowerCase().replace(/[^\w]/g, '');
        if (wordText !== quoteWords[j]) {
          match = false;
          break;
        }
      }
      if (match) {
        return i + quoteWords.length;
      }
    }
  }
  return null;
};

export async function analyzeRealEndOfBook(
  bookId: string,
  chapters: string[],
  allWords: WordData[],
  storageProvider: FirestoreStorage
): Promise<number | null> {
  const apiKey = getGeminiApiKey();
  if (!apiKey || chapters.length === 0) return null;

  const quote = await findRealEndOfBook(chapters, allWords.map(w => w.text).join(' '));
  if (quote) {
    await storageProvider.updateBookRealEndQuote(bookId, quote);
    const idx = findQuoteIndex(quote, allWords);
    if (idx !== null) {
      await storageProvider.updateBookRealEndIndex(bookId, idx);
      return idx;
    }
  }
  return null;
}

const IDB_IMG_PREFIX = 'idb-img:';

function restoreEmbeddedImages(
  words: WordData[],
  embeddedImages?: Record<string, Blob>
): WordData[] {
  if (!embeddedImages) return words;
  const urlByKey = new Map<string, string>();
  for (const [key, blob] of Object.entries(embeddedImages)) {
    urlByKey.set(key, URL.createObjectURL(blob));
  }
  return words.map(w => {
    if (w.isImage && typeof w.imageSrc === 'string' && w.imageSrc.startsWith(IDB_IMG_PREFIX)) {
      const restoredUrl = urlByKey.get(w.imageSrc);
      if (restoredUrl) return { ...w, imageSrc: restoredUrl };
    }
    return w;
  });
}

function serializeEmbeddedImages(
  words: WordData[],
  blobByUrl?: Map<string, Blob>
): { words: WordData[]; embeddedImages?: Record<string, Blob>; ok: boolean } {
  let hasBlob = false;
  for (const w of words) {
    if (w.isImage && typeof w.imageSrc === 'string' && w.imageSrc.startsWith('blob:')) {
      hasBlob = true;
      break;
    }
  }
  if (!hasBlob) return { words, ok: true };
  if (!blobByUrl) return { words, ok: false };

  const keyByUrl = new Map<string, string>();
  const embeddedImages: Record<string, Blob> = {};
  let nextIdx = 0;

  const serializedWords = words.map(w => {
    if (w.isImage && typeof w.imageSrc === 'string' && w.imageSrc.startsWith('blob:')) {
      let key = keyByUrl.get(w.imageSrc);
      if (!key) {
        const blob = blobByUrl.get(w.imageSrc);
        if (!blob) {
          throw new Error('missing-blob');
        }
        key = `${IDB_IMG_PREFIX}${nextIdx++}`;
        keyByUrl.set(w.imageSrc, key);
        embeddedImages[key] = blob;
      }
      return { ...w, imageSrc: key };
    }
    return w;
  });

  return { words: serializedWords, embeddedImages, ok: true };
}

function sumBlobBytes(embeddedImages?: Record<string, Blob>): number {
  if (!embeddedImages) return 0;
  let total = 0;
  for (const blob of Object.values(embeddedImages)) {
    total += blob.size || 0;
  }
  return total;
}

export async function processBook(
  bookRecord: BookRecord,
  storageProvider: FirestoreStorage
): Promise<ProcessedBook> {
  const t0 = performance.now();
  const cached = await storageProvider.getParsedBook?.(bookRecord.id);
  if (cached && cached.words.length > 0) {
    const restoredWords = restoreEmbeddedImages(cached.words as WordData[], cached.embeddedImages);
    const durationMs = Math.round(performance.now() - t0);
    const embeddedImageBytes = sumBlobBytes(cached.embeddedImages);
    console.log(`[Startup] processBook cache HIT: ${durationMs}ms (${restoredWords.length} words)`);
    storageProvider.recordStartupTiming?.({
      event: 'processBook',
      durationMs,
      meta: {
        bookId: bookRecord.id,
        bookTitle: bookRecord.meta.title,
        wordCount: restoredWords.length,
        cacheHit: true,
        embeddedImageCount: cached.embeddedImages ? Object.keys(cached.embeddedImages).length : 0,
        embeddedImageBytes,
      },
    });
    return {
      title: bookRecord.meta.title,
      words: restoredWords,
      sections: cached.sections,
      wordIndex: bookRecord.progress.wordIndex || 0,
      wpm: bookRecord.settings.wpm || 300,
      realEndIndex: bookRecord.analysis.realEndIndex || null,
    };
  }

  const extension = bookRecord.meta.extension || 'epub';
  const blobByUrl = extension === 'pdf' ? undefined : new Map<string, Blob>();
  const result = extension === 'pdf'
    ? await processPdf(bookRecord, storageProvider)
    : await processEpub(bookRecord, storageProvider, blobByUrl);

  let serialized: { words: WordData[]; embeddedImages?: Record<string, Blob>; ok: boolean } = {
    words: result.words,
    ok: true,
  };
  try {
    serialized = serializeEmbeddedImages(result.words, blobByUrl);
  } catch {
    serialized = { words: result.words, ok: false };
  }

  const durationMs = Math.round(performance.now() - t0);
  const embeddedImageCount = serialized.embeddedImages ? Object.keys(serialized.embeddedImages).length : 0;
  const embeddedImageBytes = sumBlobBytes(serialized.embeddedImages);
  const fileBytes = bookRecord.storage.localFile?.size ?? 0;
  console.log(
    `[Startup] processBook cache MISS: ${durationMs}ms (${result.words.length} words${!serialized.ok ? ', skip cache: missing image blob' : embeddedImageCount > 0 ? `, caching ${embeddedImageCount} images` : ''})`
  );
  storageProvider.recordStartupTiming?.({
    event: 'processBook',
    durationMs,
    meta: {
      bookId: bookRecord.id,
      bookTitle: bookRecord.meta.title,
      wordCount: result.words.length,
      cacheHit: false,
      embeddedImageCount,
      embeddedImageBytes,
      fileBytes,
      skipCacheReason: serialized.ok ? undefined : 'missing_image_blob',
    },
  });

  if (serialized.ok && result.words.length > 0 && storageProvider.saveParsedBook) {
    void storageProvider.saveParsedBook(
      bookRecord.id,
      serialized.words,
      result.sections,
      serialized.embeddedImages
    );
  }

  return result;
}

export async function processPdf(
  bookRecord: BookRecord,
  storageProvider: FirestoreStorage
): Promise<ProcessedBook> {
  const pdfjs = await import('pdfjs-dist');
  // Setup PDF.js worker
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url
  ).toString();

  let file = bookRecord.storage.localFile;
  if (!file) {
    const fullBook = await storageProvider.getBook(bookRecord.id);
    if (!fullBook?.storage.localFile) throw new Error("File missing");
    file = fullBook.storage.localFile;
  }

  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjs.getDocument({ data: arrayBuffer });
  const pdf = await loadingTask.promise;

  const bookTitle = bookRecord.meta.title;
  let allWords: WordData[] = [];
  const loadedSections: { label: string; startIndex: number }[] = [];

  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const textContent = await page.getTextContent();
    const pageText = textContent.items
      .map((item: any) => item.str)
      .join(' ');

    const pageWords = extractWordsFromText(pageText);
    if (pageWords.length > 0) {
      loadedSections.push({ label: `Page ${i}`, startIndex: allWords.length });
      allWords = [...allWords, ...pageWords];
    }
  }

  const result: ProcessedBook = {
    title: bookTitle,
    words: allWords,
    sections: loadedSections,
    wordIndex: bookRecord.progress.wordIndex || 0,
    wpm: bookRecord.settings.wpm || 300,
    realEndIndex: bookRecord.analysis.realEndIndex || null
  };

  // Handle Total Words without blocking book open on Firestore writes
  if (bookRecord.meta.totalWords === undefined) {
    void storageProvider.updateBookTotalWords(bookRecord.id, allWords.length)
      .catch(err => console.warn('[Pdf] Failed to update totalWords:', err));
  }

  return result;
}

/** Joins an href against the directory of the document that referenced it. */
function resolveHref(base: string, href: string): string {
  if (/^[a-z][a-z\d+.-]*:/i.test(href)) return href;
  const trimmed = href.split('#')[0].split('?')[0];
  if (trimmed.startsWith('/')) return trimmed.slice(1);
  const dir = base.includes('/') ? base.slice(0, base.lastIndexOf('/') + 1) : '';
  const out: string[] = [];
  for (const part of (dir + trimmed).split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

/**
 * Reads a zip entry, trying each candidate path. Spine hrefs are sometimes
 * relative to the package document and sometimes to the zip root, so a
 * stylesheet's path has to be tried against both — and Archive.getText drops
 * the first character of whatever it's given, hence the leading slash.
 */
async function readArchiveText(book: any, paths: string[]): Promise<string | null> {
  for (const path of paths) {
    if (!path) continue;
    try {
      const text = (await book.archive?.getText('/' + path))
        ?? (await book.archive?.getText(path));
      if (text) return text;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

async function readArchiveBlob(book: any, paths: string[]): Promise<Blob | null> {
  for (const path of paths) {
    if (!path) continue;
    try {
      const blob = (await book.archive?.getBlob('/' + path))
        ?? (await book.archive?.getBlob(path));
      if (blob) return blob;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

async function getBlobImageDimensions(blob: Blob): Promise<{ width?: number; height?: number }> {
  if (typeof createImageBitmap !== 'function') return {};
  try {
    const bitmap = await createImageBitmap(blob);
    const dims = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return dims;
  } catch {
    return {};
  }
}

async function loadChapterImages(
  book: any,
  itemBases: string[],
  doc: Document,
  cache: Map<string, ResolvedImage | null>,
  blobByUrl?: Map<string, Blob>
): Promise<Map<string, ResolvedImage>> {
  const result = new Map<string, ResolvedImage>();
  const rawSrcs = new Set<string>();

  for (const img of Array.from(doc.getElementsByTagName('img'))) {
    const src = img.getAttribute('src')?.trim();
    if (src) rawSrcs.add(src);
  }
  for (const img of Array.from(doc.getElementsByTagName('image'))) {
    const src = (
      img.getAttribute('href') ||
      img.getAttribute('xlink:href') ||
      img.getAttributeNS('http://www.w3.org/1999/xlink', 'href')
    )?.trim();
    if (src) rawSrcs.add(src);
  }

  for (const rawSrc of rawSrcs) {
    if (/^(data:|blob:|https?:)/i.test(rawSrc)) {
      result.set(rawSrc, { src: rawSrc });
      continue;
    }

    const candidates = itemBases.map(base => resolveHref(base, rawSrc));
    const key = candidates[0] || rawSrc;
    let cached = cache.get(key);
    if (cached === undefined) {
      const blob = await readArchiveBlob(book, candidates);
      if (blob) {
        const url = URL.createObjectURL(blob);
        blobByUrl?.set(url, blob);
        const dims = await getBlobImageDimensions(blob);
        cached = { src: url, ...dims };
      } else {
        console.warn(`[Epub] Could not read image ${key}`);
        cached = null;
      }
      cache.set(key, cached);
    }
    if (cached) {
      result.set(rawSrc, cached);
    }
  }

  return result;
}

/**
 * Reads the stylesheets a chapter links to, plus any inline <style>. Books use
 * CSS classes for meaningful typography — emphasis, a second speaker's font,
 * first-line paragraph indents — none of which survive as tags.
 */
async function loadChapterCss(
  book: any,
  itemBases: string[],
  doc: Document,
  cache: Map<string, CssRule[]>
): Promise<CssRule[]> {
  const rules: CssRule[] = [];

  for (const link of Array.from(doc.getElementsByTagName('link'))) {
    const rel = (link.getAttribute('rel') || '').toLowerCase();
    const type = (link.getAttribute('type') || '').toLowerCase();
    const href = link.getAttribute('href');
    if (!href || (!rel.split(/\s+/).includes('stylesheet') && type !== 'text/css')) continue;

    const candidates = itemBases.map(base => resolveHref(base, href));
    const key = candidates[0];
    let cached = cache.get(key);
    if (!cached) {
      const text = await readArchiveText(book, candidates);
      if (!text) console.warn(`[Epub] Could not read stylesheet ${key}`);
      cached = text ? parseCss([text]) : [];
      cache.set(key, cached);
    }
    rules.push(...cached);
  }

  const inline = Array.from(doc.getElementsByTagName('style'))
    .map(el => el.textContent || '')
    .filter(Boolean);
  if (inline.length > 0) rules.push(...parseCss(inline));

  return rules;
}

export async function processEpub(
  bookRecord: BookRecord,
  storageProvider: FirestoreStorage,
  blobByUrl?: Map<string, Blob>
): Promise<ProcessedBook> {
  let file = bookRecord.storage.localFile;
  if (!file) {
    const fullBook = await storageProvider.getBook(bookRecord.id);
    if (!fullBook?.storage.localFile) throw new Error("File missing");
    file = fullBook.storage.localFile;
  }

  const arrayBuffer = await file.arrayBuffer();
  const book = ePub(arrayBuffer);
  await book.ready;
  const metadata = await book.loaded.metadata;
  const bookTitle = metadata.title || bookRecord.meta.title;

  await book.loaded.navigation;
  const allWords: WordData[] = [];
  const spine = book.spine as any;
  const hrefToStartIndex: Record<string, number> = {};
  // Every chapter of a book usually links the same stylesheet.
  const cssCache = new Map<string, CssRule[]>();
  const imageCache = new Map<string, ResolvedImage | null>();

  for (let i = 0; i < (spine.length || 0); i++) {
    const item = spine.get(i);
    if (item) {
      const cleanHref = item.href.split('#')[0];
      if (!(cleanHref in hrefToStartIndex)) hrefToStartIndex[cleanHref] = allWords.length;
      let contentsStr: string | null = null;
      let doc: Document | null = null;

      try {
        if ((book as any).archive) {
           contentsStr = await (book as any).archive.getText(item.href);
        }
      } catch {
        console.warn(`[Epub] archive.getText failed for ${item.href}`);
      }

      let contents: any = null;
      if (!contentsStr) {
        contents = await book.load(item.href);
        if (typeof contents === 'string') {
          contentsStr = contents;
        } else if (contents instanceof ArrayBuffer || contents instanceof Uint8Array) {
          contentsStr = new TextDecoder('utf-8').decode(contents);
        } else if (typeof Blob !== 'undefined' && contents instanceof Blob) {
          contentsStr = await contents.text();
        } else if (contents instanceof Document) {
          // Check if document body was swallowed by a self-closing script (DOMParser 'text/html' bug)
          if (!contents.body || contents.body.childNodes.length === 0) {
            const scripts = contents.getElementsByTagName('script');
            for (const script of Array.from(scripts)) {
              const scriptText = script.textContent || '';
              if (scriptText.includes('<body') || scriptText.includes('<div')) {
                contentsStr = scriptText;
                break;
              }
            }
          }
          if (!contentsStr) doc = contents;
        }
      }

      if (contentsStr) {
        // Fix self-closing script tags which break text/html fallback by swallowing the body
        const fixedStr = contentsStr.replace(/(<script\b[^>]*)\/>/gi, '$1></script>');
        
        doc = new DOMParser().parseFromString(fixedStr, 'application/xhtml+xml');
        // Fallback to HTML parsing if XML parsing failed, returned parsererror, or resulted in 0 words
        const xmlParserError = doc ? doc.getElementsByTagName('parsererror').length > 0 : false;
        const xmlWordsLength = doc && !xmlParserError ? extractWordsFromDoc(doc).length : 0;
        
        if (!doc || xmlParserError || xmlWordsLength === 0) {
          console.warn(`[Epub] Falling back to text/html for ${item.href}. XML error: ${xmlParserError}, XML words: ${xmlWordsLength}`);
          doc = new DOMParser().parseFromString(fixedStr, 'text/html');
        }
      }

      if (doc) {
        let styles;
        let images;
        const bases = [item.canonical, item.href].filter(Boolean) as string[];
        try {
          const rules = await loadChapterCss(book, bases, doc, cssCache);
          if (rules.length > 0) styles = resolveDocumentStyles(doc, rules);
        } catch (e) {
          console.warn(`[Epub] Stylesheet handling failed for ${item.href}`, e);
        }
        try {
          images = await loadChapterImages(book, bases, doc, imageCache, blobByUrl);
        } catch (e) {
          console.warn(`[Epub] Image loading failed for ${item.href}`, e);
        }
        const sectionWords = extractWordsFromDoc(doc, { styles, images });
        for (const word of sectionWords) {
          allWords.push(word);
        }
      } else {
        console.warn(`[Epub] No doc created for ${item.href}. Type of contents: ${typeof contents}`);
      }
    }
  }

  const loadedSections: { label: string; startIndex: number }[] = [];
  const toc = book.navigation.toc;

  // Helper to match TOC hrefs to our spine start indices
  const getStartIndexForHref = (href: string) => {
    if (!href) return undefined;
    const cleanHref = href.split('#')[0];
    if (hrefToStartIndex[cleanHref] !== undefined) return hrefToStartIndex[cleanHref];
    
    const filename = cleanHref.split('/').pop();
    if (filename) {
      const spineMatch = Object.keys(hrefToStartIndex).find(k => k.split('/').pop() === filename);
      if (spineMatch) return hrefToStartIndex[spineMatch];
    }
    return undefined;
  };

  const flattenToc = (items: any[]) => {
    items.forEach(item => {
      const startIndex = getStartIndexForHref(item.href);
      if (startIndex !== undefined) loadedSections.push({ label: item.label.trim(), startIndex });
      if (item.subitems?.length > 0) flattenToc(item.subitems);
    });
  };

  if (toc?.length > 0) {
    flattenToc(toc);
  }

  // Fallback to spine items
  if (loadedSections.length === 0) {
    for (let i = 0; i < (spine.length || 0); i++) {
      const item = spine.get(i);
      if (item) {
        const cleanHref = item.href.split('#')[0];
        const startIndex = hrefToStartIndex[cleanHref];
        if (startIndex !== undefined) {
          loadedSections.push({ label: `Section ${i + 1}`, startIndex });
        }
      }
    }
  }

  if (loadedSections.length === 0) loadedSections.push({ label: 'Start', startIndex: 0 });

  const result: ProcessedBook = {
    title: bookTitle,
    words: allWords,
    sections: loadedSections,
    wordIndex: bookRecord.progress.wordIndex || 0,
    wpm: bookRecord.settings.wpm || 300,
    realEndIndex: null
  };

  // Handle Total Words without blocking book open on Firestore writes
  if (bookRecord.meta.totalWords === undefined) {
    void storageProvider.updateBookTotalWords(bookRecord.id, allWords.length)
      .catch(err => console.warn('[Epub] Failed to update totalWords:', err));
  }

  // Handle Real End Index
  if (bookRecord.analysis.realEndIndex !== undefined) {
    result.realEndIndex = bookRecord.analysis.realEndIndex;
  } else if (bookRecord.analysis.realEndQuote) {
    const idx = findQuoteIndex(bookRecord.analysis.realEndQuote, allWords);
    if (idx !== null) {
      result.realEndIndex = idx;
      void storageProvider.updateBookRealEndIndex(bookRecord.id, idx)
        .catch(err => console.warn('[Epub] Failed to update realEndIndex:', err));
    }
  }

  return result;
}
