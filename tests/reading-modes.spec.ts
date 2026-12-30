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

test('Spotlight mode highlights one line at a time by default and supports By Word', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await loadBook(page);
  await page.evaluate(() => (window as any).__setWpm?.(1200));

  // Switch to Spotlight mode in ReaderMenu (defaults to By Line).
  await page.locator('button[title="Open Menu"]').click();
  await page.locator('[data-testid="reading-mode-spotlight"]').click();
  await expect(page.locator('[data-testid="pacer-unit-line"]')).toHaveAttribute('aria-checked', 'true');
  await page.locator('.fixed.inset-0.bg-black\\/20').click({ position: { x: 10, y: 10 } });
  await expect(page.locator('[data-testid="active-mode-badge"]')).toContainText('Spotlight');

  // Tap reading area to start Spotlight playback.
  const area = page.locator('[data-testid="paginated-reading-area"]');
  await area.click();

  // Full-screen RSVP word must NOT appear; full-line highlight band appears and advances by line.
  await expect(page.locator('[data-testid="rsvp-word"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="rsvp-pause"]')).toBeVisible();
  const lineBand = page.locator('[data-testid="active-line-band"]');
  await expect(lineBand).toBeVisible();
  const startLineEnd = Number(await lineBand.getAttribute('data-line-end'));
  expect(startLineEnd).toBeGreaterThan(0);

  await expect.poll(async () => Number(
    await lineBand.getAttribute('data-line-start'),
  )).toBeGreaterThan(startLineEnd);

  // Tapping exits playback back to static page with menu visible.
  await page.locator('.fixed.inset-0.z-40').click();
  await expect(page.locator('button[title="Open Menu"]')).toBeVisible();

  // Switch to By Word and confirm single-word Spotlight advances with the GPU pill (no line band).
  await page.locator('button[title="Open Menu"]').click();
  await page.locator('[data-testid="pacer-unit-word"]').click();
  await page.locator('.fixed.inset-0.bg-black\\/20').click({ position: { x: 10, y: 10 } });
  // Wait past the 400ms post-pause tap cooldown before starting playback again.
  await page.waitForTimeout(450);
  await area.click();
  await expect(page.locator('[data-testid="rsvp-pause"]')).toBeVisible();
  await expect(page.locator('[data-testid="active-line-band"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="active-pacer-pill"]')).toBeVisible();
  await expect(page.locator('[data-active-word="true"]')).toBeVisible();
  await page.locator('.fixed.inset-0.z-40').click();
});

test('Trace mode supports tap-to-step by line, calm rail drag, L/R flip, and By Word tracing', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 });
  await loadBook(page);

  // Switch to Trace mode in ReaderMenu (defaults to By Line).
  await page.locator('button[title="Open Menu"]').click();
  await page.locator('[data-testid="reading-mode-trace"]').click();
  await page.locator('.fixed.inset-0.bg-black\\/20').click({ position: { x: 10, y: 10 } });

  await expect(page.locator('[data-testid="active-mode-badge"]')).toContainText('Trace');
  const railContainer = page.locator('[data-testid="trace-thumb-rail-container"]');
  await expect(railContainer).toHaveAttribute('data-rail-side', 'right');
  await expect(railContainer).toHaveAttribute('data-pacer-unit', 'line');

  const lineBand = page.locator('[data-testid="active-line-band"]');
  await expect(lineBand).toBeVisible();
  const initialLineStart = Number(await lineBand.getAttribute('data-line-start'));
  const initialLineEnd = Number(await lineBand.getAttribute('data-line-end'));
  expect(initialLineEnd).toBeGreaterThan(initialLineStart);

  // Flip rail to the left edge and back.
  await page.locator('[data-testid="trace-rail-flip"]').click();
  await expect(railContainer).toHaveAttribute('data-rail-side', 'left');
  await page.locator('[data-testid="trace-rail-flip"]').click();
  await expect(railContainer).toHaveAttribute('data-rail-side', 'right');

  // Tap main rail to advance exactly one full line (no dragging required).
  const rail = page.locator('[data-testid="trace-thumb-rail"]');
  await rail.click();
  const secondLineStart = Number(await lineBand.getAttribute('data-line-start'));
  expect(secondLineStart).toBe(initialLineEnd + 1);

  // Tap step-back button to return to the first line.
  await page.locator('[data-testid="trace-rail-prev"]').click();
  const backToFirst = Number(await lineBand.getAttribute('data-line-start'));
  expect(backToFirst).toBe(initialLineStart);

  // Drag downward on the thumb rail to scrub smoothly across multiple lines.
  const railBox = (await rail.boundingBox())!;
  const cx = railBox.x + railBox.width / 2;
  const startY = railBox.y + 40;
  await page.mouse.move(cx, startY);
  await page.mouse.down();
  await page.mouse.move(cx, startY + 110, { steps: 6 }); // ~3 lines down
  const draggedLineStart = Number(await lineBand.getAttribute('data-line-start'));
  expect(draggedLineStart).toBeGreaterThan(initialLineEnd);
  await page.mouse.up();

  // Switch to Phrase mode (2-3 words at a time) and verify GPU pacer pill + stepping.
  await page.locator('button[title="Open Menu"]').click();
  await page.locator('[data-testid="pacer-unit-phrase"]').click();
  await page.locator('.fixed.inset-0.bg-black\\/20').click({ position: { x: 10, y: 10 } });
  await expect(page.locator('[data-testid="active-line-band"]')).toHaveCount(0);
  await expect(railContainer).toHaveAttribute('data-pacer-unit', 'phrase');

  const pacerPill = page.locator('[data-testid="active-pacer-pill"]');
  await expect(pacerPill).toBeVisible();
  const phraseWords = page.locator('[data-active-phrase="true"]');
  const phraseCount = await phraseWords.count();
  expect(phraseCount).toBeGreaterThanOrEqual(2);
  expect(phraseCount).toBeLessThanOrEqual(3);
  const firstPhraseStart = Number(await phraseWords.first().getAttribute('data-word-idx'));
  await rail.click();
  const nextPhraseStart = Number(await phraseWords.first().getAttribute('data-word-idx'));
  expect(nextPhraseStart).toBe(firstPhraseStart + phraseCount);

  // Switch to Word mode: verify direct text tap highlights exact word AND WPM stays realistic & continuous across reposition.
  await page.locator('button[title="Open Menu"]').click();
  await page.locator('[data-testid="pacer-unit-word"]').click();
  await page.locator('.fixed.inset-0.bg-black\\/20').click({ position: { x: 10, y: 10 } });
  await expect(page.locator('[data-testid="active-line-band"]')).toHaveCount(0);
  await expect(pacerPill).toBeVisible();

  const targetSpan = page.locator('[data-word-idx="30"]');
  const targetBox = (await targetSpan.boundingBox())!;
  await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2);
  await page.mouse.down();
  await page.mouse.up();

  await expect(page.locator('[data-testid="rsvp-word"]')).toHaveCount(0);
  const directIdx = Number(await page.locator('[data-active-word="true"]').getAttribute('data-word-idx'));
  expect(directIdx).toBe(30);
  await expect(pacerPill).toHaveAttribute('data-pill-start', '30');

  // Drag steadily on the rail (~300 wpm = 1 word every 200ms over 1.8s), then lift briefly to reposition.
  await page.mouse.move(cx, startY);
  await page.mouse.down();
  await page.mouse.move(cx, startY + 12); // cross drag threshold
  for (let s = 1; s <= 9; s++) {
    await page.waitForTimeout(200);
    await page.mouse.move(cx, startY + 12 + s * 10);
  }
  await page.mouse.up();
  const status = page.locator('[data-testid="trace-rail-status"]');
  await expect(status).toContainText('wpm');
  const wpmText = (await status.textContent()) ?? '';
  const measuredWpm = Number(wpmText.replace(/\D/g, ''));
  expect(measuredWpm).toBeGreaterThanOrEqual(180);
  expect(measuredWpm).toBeLessThanOrEqual(450);

  // Brief reposition pause (300ms): WPM readout stays visible continuously instead of resetting.
  await page.waitForTimeout(300);
  await expect(status).toContainText('wpm');

  // Must sit in the bottom footer below the reading area so it never overlaps words.
  const readingBox = (await page.locator('[data-reading-mode="trace"]').boundingBox())!;
  const statusBox = (await status.boundingBox())!;
  expect(statusBox.y).toBeGreaterThanOrEqual(readingBox.y + readingBox.height);
});

test('Trace Line mode fits cleanly on a narrow phone screen without clipping header controls', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loadBook(page);

  await page.locator('button[title="Open Menu"]').click();
  await page.locator('[data-testid="reading-mode-trace"]').click();
  await page.locator('.fixed.inset-0.bg-black\\/20').click({ position: { x: 10, y: 10 } });

  // Header controls must remain fully inside the 390px phone viewport.
  const marginInc = page.locator('[data-testid="margin-increase"]');
  const marginBox = (await marginInc.boundingBox())!;
  expect(marginBox.x + marginBox.width).toBeLessThanOrEqual(390);

  // Tapping the phone bezel rail advances one line cleanly.
  const lineBand = page.locator('[data-testid="active-line-band"]');
  await expect(lineBand).toBeVisible();
  const line1End = Number(await lineBand.getAttribute('data-line-end'));
  await page.locator('[data-testid="trace-thumb-rail"]').click();
  const line2Start = Number(await lineBand.getAttribute('data-line-start'));
  expect(line2Start).toBe(line1End + 1);
});

test('StatsView breaks out Spotlight and Trace stats separately by reading mode', async ({ page }) => {
  await loadBook(page);
  const now = Date.now();
  const mockSessions = [
    { id: '1', bookId: 'mock-book-id', bookTitle: 'Mock Book', startTime: now - 300_000, endTime: now - 240_000, type: 'rsvp', durationSeconds: 60, wordsRead: 360, startWordIndex: 0, endWordIndex: 360 },
    { id: '2', bookId: 'mock-book-id', bookTitle: 'Mock Book', startTime: now - 200_000, endTime: now - 140_000, type: 'spotlight', durationSeconds: 60, wordsRead: 300, startWordIndex: 360, endWordIndex: 660 },
    { id: '3', bookId: 'mock-book-id', bookTitle: 'Mock Book', startTime: now - 100_000, endTime: now - 40_000, type: 'trace', durationSeconds: 60, wordsRead: 240, startWordIndex: 660, endWordIndex: 900 },
  ];
  // Wait for initial MOCK_STORAGE load to settle, then populate mock sessions.
  await page.waitForTimeout(100);
  await page.evaluate(({ words, sections, sessions }) => {
    (window as any).__loadMockWords(words, sections, sessions);
  }, { words: MOCK_WORDS.slice(0, 40), sections: MOCK_SECTIONS, sessions: mockSessions });

  await page.locator('button[title="Open Menu"]').click();
  await page.click('button:has-text("Stats")');
  await expect(page.getByRole('heading', { name: 'Reading Stats' })).toBeVisible();

  await page.click('button:has-text("Overall History")');
  await expect(page.locator('[data-testid="stats-mode-breakdown"]')).toBeVisible();
  await expect(page.locator('[data-testid="stats-mode-rsvp"]')).toContainText('360 wpm');
  await expect(page.locator('[data-testid="stats-mode-spotlight"]')).toContainText('300 wpm');
  await expect(page.locator('[data-testid="stats-mode-trace"]')).toContainText('240 wpm');
});

test('Center Scroll preceding context stays flush above page text after rotating landscape to portrait', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await loadBook(page);

  await page.locator('button[title="Open Menu"]').click();
  await page.locator('[data-testid="reading-mode-trace"]').click();
  await page.locator('[data-testid="pacer-unit-word"]').click();
  await page.locator('[data-testid="trace-layout-scroll"]').click();
  await page.locator('.fixed.inset-0.bg-black\\/20').click({ position: { x: 10, y: 10 } });

  // Advance to page 2 so center-scroll-before renders preceding chapter context.
  await page.locator('button:has-text("Next")').click();
  const scrollBefore = page.locator('[data-testid="center-scroll-before"]');
  await expect(scrollBefore).toBeVisible();

  // Wait for layout measurement to settle in landscape.
  const readingArea = page.locator('[data-testid="paginated-reading-area"]');
  await expect(readingArea).toHaveAttribute('data-is-measuring', 'false');

  // Rotate to portrait (narrower width makes scrollBefore substantially taller).
  await page.setViewportSize({ width: 800, height: 1280 });
  await expect.poll(async () => Math.round((await readingArea.boundingBox())?.width ?? 0)).toBeLessThanOrEqual(800);
  await expect(readingArea).toHaveAttribute('data-is-measuring', 'false');

  // Measure the bottom of center-scroll-before vs the top of the current page's first word.
  const overlap = await page.evaluate(() => {
    const before = document.querySelector('[data-testid="center-scroll-before"]');
    const beforeWords = before?.querySelectorAll('[data-word-idx]');
    const lastBefore = beforeWords && beforeWords.length > 0 ? beforeWords[beforeWords.length - 1] : null;
    const area = document.querySelector('[data-testid="paginated-reading-area"]');
    const innerFirst = area?.querySelector(':scope > div:not([data-testid]) [data-word-idx]');
    if (!lastBefore || !innerFirst) return null;
    const lastBeforeRect = lastBefore.getBoundingClientRect();
    const innerFirstRect = innerFirst.getBoundingClientRect();
    return {
      lastBeforeBottom: lastBeforeRect.bottom,
      innerFirstTop: innerFirstRect.top,
      delta: lastBeforeRect.bottom - innerFirstRect.top,
    };
  });

  expect(overlap).not.toBeNull();
  // Preceding context must end at or above the first word of the current page (no overlap).
  expect(overlap!.delta).toBeLessThanOrEqual(4);
});

test('Center Scroll phrase mode snaps cleanly to the new page without animating through offset 0', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await loadBook(page);

  await page.locator('button[title="Open Menu"]').click();
  await page.locator('[data-testid="reading-mode-trace"]').click();
  await page.locator('[data-testid="pacer-unit-phrase"]').click();
  await page.locator('[data-testid="trace-layout-scroll"]').click();
  await page.locator('.fixed.inset-0.bg-black\\/20').click({ position: { x: 10, y: 10 } });

  const readingArea = page.locator('[data-testid="paginated-reading-area"]');
  await expect(readingArea).toHaveAttribute('data-is-measuring', 'false');

  // Turn to page 2; the settled inner layer must snap with transition: none
  // and keep the active pill vertically centered in the reading area.
  await page.locator('button:has-text("Next")').click();
  await expect(readingArea).toHaveAttribute('data-is-measuring', 'false');

  const check = await page.evaluate(() => {
    const area = document.querySelector('[data-testid="paginated-reading-area"]');
    const inner = area?.querySelector(':scope > div:not([data-testid])') as HTMLElement | null;
    const pill = document.querySelector('[data-testid="active-pacer-pill"]') as HTMLElement | null;
    if (!area || !inner || !pill) return null;
    const areaRect = area.getBoundingClientRect();
    const pillRect = pill.getBoundingClientRect();
    return {
      innerTransition: inner.style.transition,
      pillCenterOffset: Math.abs((pillRect.top + pillRect.bottom) / 2 - (areaRect.top + areaRect.bottom) / 2),
    };
  });

  expect(check).not.toBeNull();
  expect(check!.innerTransition).toContain('none');
  expect(check!.pillCenterOffset).toBeLessThanOrEqual(8);
});

test('Center Scroll mode does not vibrate when crossing internal page boundaries', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 640 });
  await loadBook(page);

  await page.evaluate(() => {
    const calls: number[] = [];
    (window as any).__vibrateCalls = calls;
    Object.defineProperty(navigator, 'vibrate', {
      configurable: true,
      writable: true,
      value: (pattern: number | number[]) => {
        calls.push(typeof pattern === 'number' ? pattern : pattern[0] ?? 0);
        return true;
      },
    });
  });

  // Trace + Phrase + Center Scroll mode.
  await page.locator('button[title="Open Menu"]').click();
  await page.locator('[data-testid="reading-mode-trace"]').click();
  await page.locator('[data-testid="pacer-unit-phrase"]').click();
  await page.locator('[data-testid="trace-layout-scroll"]').click();
  await page.locator('.fixed.inset-0.bg-black\\/20').click({ position: { x: 10, y: 10 } });

  const readingArea = page.locator('[data-testid="paginated-reading-area"]');
  await expect(readingArea).toHaveAttribute('data-is-measuring', 'false');

  // Scrub downward on the thumb rail past the end of page 1 to trigger an internal page turn.
  const rail = page.locator('[data-testid="trace-thumb-rail"]');
  const railBox = (await rail.boundingBox())!;
  const cx = railBox.x + railBox.width / 2;
  const startY = railBox.y + 20;
  await page.mouse.move(cx, startY);
  await page.mouse.down();
  await page.mouse.move(cx, startY + 2500, { steps: 25 });
  await page.mouse.up();

  // Confirm we actually crossed into page 2 (center-scroll-before renders preceding context).
  await expect(page.locator('[data-testid="center-scroll-before"]')).toBeVisible();
  const scrollVibrations = await page.evaluate(() => (window as any).__vibrateCalls as number[]);
  expect(scrollVibrations).toEqual([]);

  // Switch to paginated Page layout and verify page-turn vibration still fires there.
  await page.locator('button[title="Open Menu"]').click();
  await page.locator('[data-testid="trace-layout-page"]').click();
  await page.locator('.fixed.inset-0.bg-black\\/20').click({ position: { x: 10, y: 10 } });
  await expect(readingArea).toHaveAttribute('data-is-measuring', 'false');

  await page.mouse.move(cx, startY);
  await page.mouse.down();
  await page.mouse.move(cx, startY + 2500, { steps: 25 });
  await page.mouse.up();

  const pageVibrations = await page.evaluate(() => (window as any).__vibrateCalls as number[]);
  expect(pageVibrations).toContain(12);
});

test('Spotlight mode supports Center Scroll layout and side pause button', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await loadBook(page);
  await page.evaluate(() => (window as any).__setWpm?.(600));

  // Switch to Spotlight + Center Scroll in ReaderMenu.
  await page.locator('button[title="Open Menu"]').click();
  await page.locator('[data-testid="reading-mode-spotlight"]').click();
  const scrollToggle = page.locator('[data-testid="trace-layout-scroll"]');
  await expect(scrollToggle).toBeVisible();
  await scrollToggle.click();
  await expect(scrollToggle).toHaveAttribute('aria-checked', 'true');
  await page.locator('.fixed.inset-0.bg-black\\/20').click({ position: { x: 10, y: 10 } });

  const readingArea = page.locator('[data-testid="paginated-reading-area"]');
  await expect(readingArea).toHaveAttribute('data-reading-mode', 'spotlight');
  await expect(readingArea).toHaveAttribute('data-trace-layout', 'scroll');

  // Start Spotlight playback.
  await readingArea.click();
  const lineBand = page.locator('[data-testid="active-line-band"]');
  await expect(lineBand).toBeVisible();

  // Trailing chapter context renders in Center Scroll during playback.
  await expect(page.locator('[data-testid="center-scroll-after"]')).toBeVisible();

  // Active line band stays vertically centered in the reading area.
  await expect.poll(async () => {
    const areaBox = await readingArea.boundingBox();
    const bandBox = await lineBand.boundingBox();
    if (!areaBox || !bandBox) return Infinity;
    return Math.abs((bandBox.y + bandBox.height / 2) - (areaBox.y + areaBox.height / 2));
  }).toBeLessThanOrEqual(8);

  // Side pause button is visible on the right edge and toggles pause in place.
  const pauseBtn = page.locator('[data-testid="rsvp-pause"]');
  const sidePauseBtn = page.locator('[data-testid="rsvp-pause-side"]');
  await expect(pauseBtn).toBeVisible();
  await expect(sidePauseBtn).toBeVisible();
  const sideBox = (await sidePauseBtn.boundingBox())!;
  expect(sideBox.x + sideBox.width).toBeGreaterThan(768 - 40);

  await sidePauseBtn.click();
  await expect(sidePauseBtn).toHaveAttribute('data-paused', 'true');
  await expect(pauseBtn).toHaveAttribute('data-paused', 'true');
  await expect(sidePauseBtn).toHaveAttribute('data-pause-pending', 'false');

  await sidePauseBtn.click();
  await expect(sidePauseBtn).toHaveAttribute('data-paused', 'false');
});


