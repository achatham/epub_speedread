import { test, expect } from '@playwright/test';

const MOCK_WORDS = Array.from({ length: 400 }, (_, i) => ({
  text: i % 8 === 7 ? `word${i}.` : `word${i}`,
  isParagraphStart: i % 24 === 0,
  isSentenceStart: i % 8 === 0,
}));

const MOCK_SECTIONS = [
  { label: 'Chapter One', startIndex: 0 },
];

async function loadBook(page: any) {
  await page.goto('/');
  await page.waitForFunction(() => typeof (window as any).__loadMockWords === 'function');
  await page.evaluate(
    ({ words, sections }: any) => (window as any).__loadMockWords(words, sections),
    { words: MOCK_WORDS, sections: MOCK_SECTIONS },
  );
  await expect(page.locator('[data-testid="paginated-reading-area"]')).toBeVisible();
}

test('RSVP hold-to-peek context and paused sentence rewind work without exiting RSVP', async ({ page }) => {
  await loadBook(page);
  await page.evaluate(() => (window as any).__setWpm?.(800));

  const area = page.locator('[data-testid="paginated-reading-area"]');
  await area.click();

  const rsvpWord = page.locator('[data-testid="rsvp-word"]');
  await expect(rsvpWord).toBeVisible();
  // Let it advance into at least the second sentence.
  await expect.poll(async () => Number(await rsvpWord.getAttribute('data-word-index'))).toBeGreaterThanOrEqual(10);

  // Pause in place via the visible pause target; context peek and rewind appear.
  const pauseTarget = page.locator('[data-testid="rsvp-pause"]');
  await pauseTarget.click();
  await expect(pauseTarget).toHaveAttribute('data-paused', 'true');

  const peek = page.locator('[data-testid="rsvp-peek-context"]');
  await expect(peek).toBeVisible();

  const pausedIdx = Number(await rsvpWord.getAttribute('data-word-index'));
  const rewindBtn = page.locator('[data-testid="rsvp-rewind-sentence"]');
  await expect(rewindBtn).toBeVisible();
  await rewindBtn.click();

  const rewoundIdx = Number(await rsvpWord.getAttribute('data-word-index'));
  expect(rewoundIdx).toBeLessThan(pausedIdx);
  // Still inside RSVP, paused in place.
  await expect(rsvpWord).toBeVisible();
  await expect(pauseTarget).toHaveAttribute('data-paused', 'true');
});

test('Spotlight mode paces directly on the visible page and auto-turns pages', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await loadBook(page);
  await page.evaluate(() => (window as any).__setWpm?.(1200));

  // Switch to Spotlight mode in ReaderMenu.
  await page.locator('button[title="Open Menu"]').click();
  await page.locator('[data-testid="reading-mode-spotlight"]').click();
  await page.keyboard.press('Escape');
  // Close menu backdrop if still open.
  const closeMenuBtn = page.locator('button[title="Open Menu"]');
  if (!(await closeMenuBtn.isVisible())) {
    await page.locator('.fixed.inset-0.bg-black\\/20').click({ position: { x: 10, y: 10 } });
  }
  await expect(page.locator('[data-testid="active-mode-badge"]')).toHaveText('Spotlight');

  // Tap reading area to start Spotlight playback.
  const area = page.locator('[data-testid="paginated-reading-area"]');
  await area.click();

  // Full-screen RSVP word must NOT appear; the page text stays visible and paces.
  await expect(page.locator('[data-testid="rsvp-word"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="rsvp-pause"]')).toBeVisible();

  const activeWord = page.locator('[data-active-word="true"]');
  await expect(activeWord).toBeVisible();
  const startIdx = Number(await activeWord.getAttribute('data-word-idx'));

  await expect.poll(async () => Number(
    await page.locator('[data-active-word="true"]').getAttribute('data-word-idx'),
  )).toBeGreaterThan(startIdx + 5);

  // Tapping exits playback back to static page with menu visible.
  await page.locator('.fixed.inset-0.z-40').click();
  await expect(page.locator('button[title="Open Menu"]')).toBeVisible();
});

test('Trace mode supports ergonomic tablet thumb rail, L/R flip, and direct text tracing', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 });
  await loadBook(page);

  // Switch to Trace mode in ReaderMenu.
  await page.locator('button[title="Open Menu"]').click();
  await page.locator('[data-testid="reading-mode-trace"]').click();
  await page.locator('.fixed.inset-0.bg-black\\/20').click({ position: { x: 10, y: 10 } });

  await expect(page.locator('[data-testid="active-mode-badge"]')).toHaveText('Trace');
  const railContainer = page.locator('[data-testid="trace-thumb-rail-container"]');
  await expect(railContainer).toHaveAttribute('data-rail-side', 'right');

  // Flip rail to the left edge for left-handed reading.
  await page.locator('[data-testid="trace-rail-flip"]').click();
  await expect(railContainer).toHaveAttribute('data-rail-side', 'left');
  await page.locator('[data-testid="trace-rail-flip"]').click();
  await expect(railContainer).toHaveAttribute('data-rail-side', 'right');

  // Drag downward on the thumb rail to advance words smoothly, then drag up to backtrack.
  const rail = page.locator('[data-testid="trace-thumb-rail"]');
  const railBox = (await rail.boundingBox())!;
  const cx = railBox.x + railBox.width / 2;
  const startY = railBox.y + 60;

  await page.mouse.move(cx, startY);
  await page.mouse.down();
  await page.mouse.move(cx, startY + 90, { steps: 6 }); // ~15 words forward
  const advancedIdx = Number(await page.locator('[data-active-word="true"]').getAttribute('data-word-idx'));
  expect(advancedIdx).toBeGreaterThanOrEqual(10);

  await page.mouse.move(cx, startY + 30, { steps: 4 }); // backtrack ~10 words
  const backtrackedIdx = Number(await page.locator('[data-active-word="true"]').getAttribute('data-word-idx'));
  expect(backtrackedIdx).toBeLessThan(advancedIdx);
  await page.mouse.up();

  // Direct text tracing: dragging directly onto a specific word highlights it without launching RSVP.
  const targetSpan = page.locator('[data-word-idx="30"]');
  const targetBox = (await targetSpan.boundingBox())!;
  await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2);
  await page.mouse.down();
  await page.mouse.up();

  await expect(page.locator('[data-testid="rsvp-word"]')).toHaveCount(0);
  const directIdx = Number(await page.locator('[data-active-word="true"]').getAttribute('data-word-idx'));
  expect(directIdx).toBe(30);
});
