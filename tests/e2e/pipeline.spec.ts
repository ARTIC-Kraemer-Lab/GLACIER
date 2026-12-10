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

  // The first page in a fresh web session can show either the welcome/setup
  // dialog or the storage-locations dialog. Dismiss it before using Settings.
  const continueButton = page.locator('#setup-continue-button');
  if (await continueButton.isVisible().catch(() => false)) {
    await page.fill('#setup-config-folder', collectionsPath);
    await page.fill('#setup-documents-folder', docsPath);
    await continueButton.click({ force: true });
    await expect(page.locator('#setup-continue-button')).toBeHidden({ timeout: TIMEOUT_30s });
  }

  await page.click('#sidebar-settings-button');
  await page.click('#settings-general-panel');
  await page.click('#settings-reopen-setup');
  const dialog = page.getByRole('dialog', { name: /Storage locations|Welcome to GLACIER/ });
  await expect(dialog).toBeVisible({ timeout: TIMEOUT_10s });
  await page.waitForTimeout(500);
  await page.fill('#setup-config-folder', collectionsPath);
  await page.fill('#setup-documents-folder', docsPath);
  await expect(page.locator('#setup-config-folder')).toHaveValue(collectionsPath);
  await page.click('#setup-continue-button');
  await expect(dialog).toBeHidden({ timeout: TIMEOUT_30s });
}

async function openPipeline(page: Page, name: string): Promise<void> {
  await page.click('#sidebar-library-button');
  await page.getByText(name, { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Start pipeline' })).toBeVisible({
    timeout: TIMEOUT_10s
  });
}

test('pipeline auto-executes stages and groups their outputs', async ({ page }, testInfo) => {
  test.skip(
    testInfo.project.name !== 'Web (chromium)' && testInfo.project.name !== 'Electron',
    'Pipeline execution is covered on Chromium and Electron only'
  );
  test.setTimeout(120_000);
  await setupLocalCollections(page);
  await openPipeline(page, 'emit-consume (auto)');

  await page.getByRole('button', { name: 'Start pipeline' }).click();
  await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible({
    timeout: 90_000
  });
  await expect(page.getByText('consume', { exact: true }).first()).toBeVisible();
});

test('pipeline preflight blocks missing required inputs', async ({ page }, testInfo) => {
  test.skip(
    testInfo.project.name !== 'Web (chromium)' && testInfo.project.name !== 'Electron',
    'Pipeline validation is covered on Chromium and Electron only'
  );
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

test('pipeline card exposes missing workflow prerequisites', async ({ page }, testInfo) => {
  test.skip(
    testInfo.project.name !== 'Web (chromium)' && testInfo.project.name !== 'Electron',
    'Pipeline install state is covered on Chromium and Electron only'
  );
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

test('pipeline checkpoint pauses and continues', async ({ page }, testInfo) => {
  test.skip(
    testInfo.project.name !== 'Web (chromium)' && testInfo.project.name !== 'Electron',
    'Checkpoint execution is covered on Chromium and Electron only'
  );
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
