import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { test, expect } from './fixtures';
import { Page } from '@playwright/test';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TIMEOUT_10s = 10_000;
const TIMEOUT_30s = 30_000;

async function setupLocalCollections(page: Page, opts: { includeWorkflows?: boolean } = {}): Promise<void> {
  const base = path.resolve(path.join(__dirname, '..', 'test-data'));
  const collectionsPath = path.resolve(
    path.join(os.tmpdir(), `GLACIER-pipeline-config-${Date.now()}`)
  );
  fs.mkdirSync(collectionsPath, { recursive: true });
  fs.cpSync(path.join(base, 'catalogues'), path.join(collectionsPath, 'catalogues'), {
    recursive: true
  });
  if (opts.includeWorkflows !== false) {
    fs.cpSync(path.join(base, 'workflows'), path.join(collectionsPath, 'workflows'), {
      recursive: true
    });
  }
  const docsPath = path.resolve(path.join(os.tmpdir(), `GLACIER-pipeline-docs-${Date.now()}`));
  fs.mkdirSync(docsPath, { recursive: true });

  // Configure the library directly instead of driving the storage-locations
  // dialog. The dialog is timing-sensitive on slow CI runners and can overlap
  // the first Settings click.
  await page.evaluate(
    async ({ configPath, documentsPath }) => {
      const api = (window as any).electronAPI;
      if (api) {
        await api.setConfigPath(configPath);
        await api.setDocumentsPath(documentsPath);
        await api.init();
        return;
      }
      const post = async (url: string, body: unknown) => {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
        return response.json();
      };
      await post('/api/set-config-path', { path: configPath });
      await post('/api/set-documents-path', { path: documentsPath });
      await post('/api/init', {});
    },
    { configPath: collectionsPath, documentsPath: docsPath }
  );
  await page.reload();
  await expect(page.locator('#sidebar-library-button')).toBeVisible({ timeout: TIMEOUT_30s });
}

async function openPipeline(page: Page, name: string): Promise<void> {
  await page.click('#sidebar-library-button');
  await page.getByText(name, { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Start pipeline' })).toBeVisible({
    timeout: TIMEOUT_10s
  });
}

test('pipeline auto-executes stages and groups their outputs', async ({ page }) => {
  test.setTimeout(120_000);
  await setupLocalCollections(page);
  await openPipeline(page, 'emit-consume (auto)');

  await page.getByRole('button', { name: 'Start pipeline' }).click();
  await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible({
    timeout: 90_000
  });
  await expect(page.getByText('consume', { exact: true }).first()).toBeVisible();
});

test('pipeline preflight blocks missing required inputs', async ({ page }) => {
  await setupLocalCollections(page);
  await openPipeline(page, 'required input');

  await expect(page.getByText(/parameter issue.*block the pipeline/i)).toBeVisible({
    timeout: TIMEOUT_10s
  });
  await page.getByRole('button', { name: 'Start pipeline' }).click();
  await expect(page.getByText('Fix the highlighted stage parameters')).toBeVisible({
    timeout: TIMEOUT_10s
  });
  await expect(page.getByRole('button', { name: 'Start pipeline' })).toBeVisible();
});

test('pipeline card exposes missing workflow prerequisites', async ({ page }) => {
  await setupLocalCollections(page, { includeWorkflows: false });
  await page.click('#sidebar-library-button');

  await expect(page.getByText(/workflow\(s\) not installed/).first()).toBeVisible({
    timeout: TIMEOUT_10s
  });
  const install = page
    .locator('[id^="card-pipeline-"]')
    .getByRole('button', { name: /Install/ })
    .first();
  await expect(install).toBeVisible();

  await page.getByText('emit-consume (auto)', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Start pipeline' })).toHaveCount(0);
  await expect(install).toBeVisible();
});

test('pipeline checkpoint pauses and continues', async ({ page }) => {
  test.setTimeout(120_000);
  await setupLocalCollections(page);
  await openPipeline(page, 'emit-consume (checkpoint)');

  await page.getByRole('button', { name: 'Start pipeline' }).click();
  await expect(page.getByText(/Continue pipeline/i)).toBeVisible({ timeout: 90_000 });
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible({
    timeout: 90_000
  });
});
