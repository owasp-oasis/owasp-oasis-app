import { defineConfig, devices } from '@playwright/test';

// The suite runs against one acceptance environment:
//   - ACC_STATE=<path to state.json> (from `npm run acc:up`, either tier), or
//   - nothing: global setup starts a local-tier environment and stops it afterwards.
// Tests share that environment, so they run one at a time and create their own
// uniquely named data instead of resetting the database between files.
export default defineConfig({
  testDir: './tests',
  globalSetup: './tests/support/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never', outputFolder: '../playwright-report' }], ['junit', { outputFile: '../test-results/acceptance-junit.xml' }]]
    : [['list'], ['html', { open: 'never', outputFolder: '../playwright-report' }]],
  outputDir: '../test-results/acceptance',
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
