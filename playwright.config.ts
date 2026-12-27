import { defineConfig, devices } from '@playwright/test';

const usePreview = process.env.PLAYWRIGHT_USE_PREVIEW === '1';

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.GITHUB_ACTIONS ? 2 : 0,
  workers: process.env.PW_WORKERS
    ? Number(process.env.PW_WORKERS)
    : (usePreview ? '100%' : '75%'),
  reporter: 'line',
  expect: {
    toHaveScreenshot: {
      maxDiffPixelRatio: 0.05,
    },
  },
  snapshotPathTemplate: '{testDir}/{arg}{ext}',
  use: {
    trace: 'on-first-retry',
    baseURL: 'http://localhost:5173',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: usePreview
      ? 'npx vite preview --host 127.0.0.1 --port 5173 --strictPort'
      : 'npm run dev',
    url: 'http://localhost:5173',
    reuseExistingServer: !process.env.CI,
  },
});
