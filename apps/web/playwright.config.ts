import { defineConfig, devices } from '@playwright/test';

const BASE_URL = process.env.WEB_ORIGIN ?? 'http://localhost:3000';
const browserChannel = process.env.CI ? {} : { channel: 'chrome' as const };

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: 'list',
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
  },
  webServer: {
    command: 'pnpm start',
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    env: {
      NEXT_IGNORE_INCORRECT_LOCKFILE: '1',
    },
  },
  projects: [
    {
      name: 'mobile-chromium',
      use: { ...devices['Pixel 7'], ...browserChannel },
    },
    {
      name: 'desktop-chromium',
      use: { ...devices['Desktop Chrome'], ...browserChannel },
    },
  ],
});
