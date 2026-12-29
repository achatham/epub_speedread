/// <reference types="vitest" />
import { defineConfig, configDefaults } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import { execSync } from 'node:child_process'

// https://vite.dev/config/
export default defineConfig(({ command }) => {
  let buildId = 'dev';
  if (command === 'build') {
    let gitCommit = 'unknown';
    try {
      gitCommit = execSync('git rev-parse --short HEAD').toString().trim();
    } catch {
      // Keep 'unknown' when git metadata is unavailable
    }
    buildId = `${gitCommit} · ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  }

  return {
    define: {
      // Dev/test get a stable id so screenshot baselines don't churn
      __BUILD_ID__: JSON.stringify(buildId),
    },
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['favicon.png', 'icon-192.png', 'icon-512.png'],
        manifest: {
          name: 'Speed Reader',
          short_name: 'SpeedReader',
          description: 'Read EPUB books faster with RSVP technology',
          theme_color: '#18181b',
          background_color: '#18181b',
          display: 'standalone',
          orientation: 'any',
          scope: '/',
          start_url: '/',
          icons: [
            {
              src: 'icon-192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any maskable'
            },
            {
              src: 'icon-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any maskable'
            }
          ]
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,webp,woff,woff2}'],
          globIgnores: ['docs/**'],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-stylesheets',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365
              }
            }
          },
          {
            urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-webfonts',
              expiration: {
                maxEntries: 20,
                maxAgeSeconds: 60 * 60 * 24 * 365
              }
            }
          }
        ]
      }
    })
  ],
  test: {
    environment: 'jsdom',
    // vitest's jsdom env doesn't expose a working localStorage/sessionStorage,
    // so a polyfill is installed in the setup file.
    setupFiles: ['./src/test/setup.ts'],
      // tests/ is Playwright; functions/lib is the compiled Cloud Functions
      // output, whose sources are already covered by functions/src.
      exclude: [...configDefaults.exclude, 'tests/**', 'functions/lib/**'],
    },
  };
});
