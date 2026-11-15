import { test, expect, type Page } from '@playwright/test';

// Going back a page has to land exactly one page back — the page that ends
// where the one on screen starts — however the reader got to where they are.
// It used to be worked out from the reading position and an estimate of the
// page grid, so after RSVP (position mid-page) or after anything that dropped
// the page history, "back" moved by some arbitrary fraction of a page.

// Uneven paragraphs and word lengths, so page breaks fall mid-paragraph and
// lines wrap irregularly, as in a real book.
const MOCK_WORDS = (() => {
  const words: { text: string; isParagraphStart: boolean; isSentenceStart: boolean }[] = [];
  let paragraphLeft = 0;
  let paragraph = 0;
  for (let i = 0; i < 6000; i++) {
    const isParagraphStart = paragraphLeft === 0;
    if (isParagraphStart) paragraphLeft = 15 + ((paragraph++ * 37) % 90);
    paragraphLeft--;
    words.push({
      text: 'w'.repeat(1 + ((i * 7) % 9)) + i,
      isParagraphStart,
      isSentenceStart: isParagraphStart || i % 11 === 0,
    });
  }
  return words;
})();

const MOCK_SECTIONS = [
  { label: 'Chapter 1', startIndex: 0 },
  { label: 'Chapter 2', startIndex: 3000 },
];

async function load(page: Page) {
  await page.setViewportSize({ width: 900, height: 800 });
  await page.goto('/');
  await page.waitForFunction(() => typeof (window as any).__loadMockWords === 'function');
  await page.evaluate(({ words, sections }: any) => {
    (window as any).__loadMockWords(words, sections);
  }, { words: MOCK_WORDS, sections: MOCK_SECTIONS });
  await page.locator('[data-testid="paginated-reader"]').waitFor({ state: 'visible' });
}

/** First and last word index on the page, once it has settled. */
async function getRange(page: Page) {
  const readingArea = page.locator('[data-testid="paginated-reading-area"]');
  await expect(readingArea).toHaveAttribute('data-is-measuring', 'false');
  return readingArea.evaluate((el) => {
    const spans = el.querySelectorAll('span[data-word-idx]');
    return {
      start: Number(spans[0].getAttribute('data-word-idx')),
      end: Number(spans[spans.length - 1].getAttribute('data-word-idx')),
    };
  });
}

/** The page is filled to the bottom, with nothing cut off below the text area. */
async function expectFullPage(page: Page) {
  const { overflowing, slackLines } = await page.locator('[data-testid="paginated-reading-area"]').evaluate((el) => {
    const inner = el.querySelector('div')!;
    const limit = inner.getBoundingClientRect().bottom - 64;
    const bottoms = Array.from(el.querySelectorAll('span[data-word-idx]'))
      .map(s => s.getBoundingClientRect().bottom);
    return {
      overflowing: bottoms.filter(b => b > limit + 0.5).length,
      slackLines: (limit - Math.max(...bottoms)) / parseFloat(getComputedStyle(inner).lineHeight),
    };
  });
  expect(overflowing).toBe(0);
  // Room for another line plus a paragraph gap would mean the page came up short.
  expect(slackLines).toBeLessThan(2);
}

const next = (page: Page) => page.locator('button[aria-label="Next page"]').click();
const prev = (page: Page) => page.locator('button[aria-label="Previous page"]').click();

test('back with no page history goes exactly one full page back', async ({ page }) => {
  await load(page);
  for (let i = 0; i < 4; i++) {
    await next(page);
    await getRange(page);
  }
  const forwardPage = await getRange(page);
  const forwardSize = forwardPage.end - forwardPage.start + 1;

  // Resizing re-flows every page, which throws the remembered pages away.
  await page.setViewportSize({ width: 820, height: 760 });
  await expect.poll(async () => (await getRange(page)).end).not.toBe(forwardPage.end);
  let current = await getRange(page);
  expect(current.start).toBe(forwardPage.start);

  for (let i = 0; i < 3; i++) {
    await prev(page);
    await expect.poll(async () => (await getRange(page)).start).toBeLessThan(current.start);
    const back = await getRange(page);

    // Ends right where the page we left starts, and is a whole page of text.
    expect(back.end).toBe(current.start - 1);
    expect(back.end - back.start + 1).toBeGreaterThan(forwardSize * 0.6);
    await expectFullPage(page);
    current = back;
  }

  // Forward again retraces the same pages.
  const backStart = current.start;
  await next(page);
  await expect.poll(async () => (await getRange(page)).start).toBeGreaterThan(backStart);
  expect((await getRange(page)).start).toBe(current.end + 1);
});

test('back after RSVP goes a full page back from the page shown', async ({ page }) => {
  await load(page);
  await next(page);
  const startPage = await getRange(page);

  // Run RSVP well past the end of the page it started on.
  await page.evaluate(() => (window as any).__setWpm?.(6000));
  await page.locator('[data-testid="paginated-reading-area"]').click();
  const rsvpWord = page.locator('[data-testid="rsvp-word"]');
  await expect
    .poll(async () => Number(await rsvpWord.getAttribute('data-word-index')), { timeout: 30000 })
    .toBeGreaterThan(startPage.end + 150);
  await page.keyboard.press('Escape');

  // Paused: the page shows the word we stopped on, with context above it.
  const paused = await getRange(page);
  const stoppedAt = await page.evaluate(() => {
    const el = document.querySelector('span[data-word-idx].underline');
    return Number(el?.getAttribute('data-word-idx'));
  });
  expect(stoppedAt).toBeGreaterThan(paused.start);
  expect(stoppedAt).toBeLessThanOrEqual(paused.end);

  await prev(page);
  await expect.poll(async () => (await getRange(page)).start).toBeLessThan(paused.start);
  const back = await getRange(page);
  expect(back.end).toBe(paused.start - 1);
  expect(back.end - back.start + 1).toBeGreaterThan((startPage.end - startPage.start + 1) * 0.6);
  await expectFullPage(page);

  // And forward returns to the very page we paused on.
  await next(page);
  await expect.poll(async () => (await getRange(page)).start).toBe(paused.start);
});

test('back from the top of a chapter shows the end of the one before', async ({ page }) => {
  await load(page);
  const firstPage = await getRange(page);
  await page.locator('button[title="Open Menu"]').click();
  await page.locator('button:has-text("Table of Contents")').click();
  await page.locator('button:has-text("Chapter 2")').click();
  await expect.poll(async () => (await getRange(page)).start).toBe(3000);

  await prev(page);
  await expect.poll(async () => (await getRange(page)).end).toBe(2999);
  const back = await getRange(page);
  expect(back.end - back.start + 1).toBeGreaterThan((firstPage.end - firstPage.start + 1) * 0.6);
  await expectFullPage(page);
});
