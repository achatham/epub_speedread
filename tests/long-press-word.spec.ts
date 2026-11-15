import { test, expect, type Page } from '@playwright/test';

// Holding a word on the page picks it as the place RSVP starts from — exactly
// that word, without the rewind-to-sentence-start a normal resume gets.

const MOCK_WORDS = Array.from({ length: 400 }, (_, i) => ({
  text: `word${i}`,
  isParagraphStart: i % 40 === 0,
  isSentenceStart: i % 10 === 0,
}));

async function load(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => typeof (window as any).__loadMockWords === 'function');
  await page.evaluate((words: any[]) => {
    (window as any).__loadMockWords(words, [{ label: 'Chapter One', startIndex: 0 }]);
    // Slow enough that the first RSVP word is still on screen when we look.
    (window as any).__setWpm?.(60);
  }, MOCK_WORDS);
  await expect(page.locator('[data-testid="paginated-reading-area"]')).toHaveAttribute('data-is-measuring', 'false');
}

async function press(page: Page, wordIndex: number, holdMs: number, dy = 0) {
  const box = (await page.locator(`span[data-word-idx="${wordIndex}"]`).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + dy);
  await page.mouse.down();
  await page.waitForTimeout(holdMs);
  await page.mouse.up();
}

test('long-pressing a word makes RSVP start from exactly that word', async ({ page }) => {
  await load(page);

  // Word 37 is mid-sentence, so a rewind would be visible.
  await press(page, 37, 700);

  // Still on the page, with the mark moved to the picked word.
  await expect(page.locator('button[title="Open Menu"]')).toBeVisible();
  await expect(page.locator('span[data-word-idx="37"]')).toHaveClass(/underline/);
  await expect(page.locator('span[data-word-idx="0"]')).not.toHaveClass(/underline/);

  await page.locator('[data-testid="paginated-reading-area"]').click();
  await expect(page.locator('[data-testid="rsvp-word"]')).toHaveAttribute('data-word-index', '37');
});

test('a long press between two lines still picks the nearest word', async ({ page }) => {
  await load(page);
  const box = (await page.locator('span[data-word-idx="37"]').boundingBox())!;

  // Just below the glyphs, in the leading between this line and the next.
  await press(page, 37, 700, box.height / 2 + 2);
  await expect(page.locator('span[data-word-idx="37"]')).toHaveClass(/underline/);
});

test('a long press that turns into a drag picks nothing', async ({ page }) => {
  await load(page);
  const box = (await page.locator('span[data-word-idx="37"]').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2, { steps: 3 });
  await page.waitForTimeout(700);

  // Checked before letting go: the release is an ordinary tap, which plays.
  await expect(page.locator('span[data-word-idx="0"]')).toHaveClass(/underline/);
  await expect(page.locator('span[data-word-idx="37"]')).not.toHaveClass(/underline/);
  await page.mouse.up();
});

test('a quick tap on a word still just starts RSVP, with the usual rewind', async ({ page }) => {
  await load(page);
  await press(page, 37, 50);
  await expect(page.locator('[data-testid="rsvp-word"]')).toHaveAttribute('data-word-index', '0');
});
