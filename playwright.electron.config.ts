import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: './tests/electron', outputDir: './test-results/electron', timeout: 60000, workers: 1, use: { trace: 'retain-on-failure' } });
