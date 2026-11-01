import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests/ui', outputDir: './test-results/browser', fullyParallel: false, timeout: 30000,
  use: { baseURL: 'http://127.0.0.1:5173', viewport: { width: 1440, height: 1000 }, launchOptions: { executablePath: process.env.CHROME_PATH || (process.platform === 'linux' ? '/opt/google/chrome/chrome' : undefined) }, screenshot: 'only-on-failure' },
  webServer: { command: 'npm run dev:web', url: 'http://127.0.0.1:5173', reuseExistingServer: !process.env.CI },
});
