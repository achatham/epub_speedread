import { test, expect } from '@playwright/test';

// A tab left open all day used to keep the position it fell asleep on and
// write it back over reading done elsewhere. Waking now asks the server first,
// and only the more recent reading wins.

const MOCK_WORDS = Array.from({ length: 2000 }, (_, i) => ({
  text: `word${i}`,
  isParagraphStart: i % 20 === 0,
  isSentenceStart: i % 5 === 0,
}));

const BOOK_ID = 'mock-book-id';
const AN_HOUR = 3600_000;

test('progress sync persists as you read, ignores stale remote positions, and catches up to newer ones on wake', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => typeof (window as any).__loadMockWords === 'function');
  await page.evaluate((words: any[]) => {
    (window as any).__loadMockWords(words, [{ label: 'Chapter One', startIndex: 0 }]);
  }, MOCK_WORDS);

  const readingArea = page.locator('[data-testid="paginated-reading-area"]');
  await expect(readingArea).toHaveAttribute('data-is-measuring', 'false');
  expect(await readingArea.innerText()).toContain('word0');

  // 1. Turning a page records progress locally right away.
  await page.locator('button', { hasText: 'Next' }).click();
  await expect(readingArea).toHaveAttribute('data-is-measuring', 'false');
  const currentPageText = await readingArea.innerText();
  expect(currentPageText).not.toContain('word0 ');

  const saved = await page.evaluate(bookId => {
    const raw = localStorage.getItem('reading-progress-v1');
    return raw ? JSON.parse(raw)[bookId] : null;
  }, BOOK_ID);
  expect(saved).not.toBeNull();
  expect(saved.wordIndex).toBeGreaterThan(0);
  expect(saved.reachedAt).toBeGreaterThan(0);

  // 2. Waking does not rewind to an older position from another device.
  await page.evaluate(({ bookId, reachedAt }) => {
    (window as any).MOCK_STORAGE._setProgress(bookId, { wordIndex: 5, reachedAt });
    document.dispatchEvent(new Event('visibilitychange'));
  }, { bookId: BOOK_ID, reachedAt: Date.now() - AN_HOUR });
  await page.waitForTimeout(150);
  expect(await readingArea.innerText()).toBe(currentPageText);

  // 3. Waking catches up to a position read more recently elsewhere.
  await page.evaluate(({ bookId, reachedAt }) => {
    (window as any).MOCK_STORAGE._setProgress(bookId, { wordIndex: 1200, reachedAt });
    document.dispatchEvent(new Event('visibilitychange'));
  }, { bookId: BOOK_ID, reachedAt: Date.now() + 1000 });
  await expect.poll(() => readingArea.innerText()).toContain('word1200');
});
