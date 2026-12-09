import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import cssEscape from 'css.escape';
import { test, expect } from './fixtures';
import { Page } from '@playwright/test';
import { fileURLToPath } from 'url';

/*
 * Insert 'await page.pause();' to debug tests in playwright inspector
 */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TIMEOUT_10s = 10_000;
const TIMEOUT_30s = 30_000;
const TIMEOUT_60s = 60_000;
const isCI = !!process.env.CI;
const TIMEOUT_WORKFLOW = isCI ? 60_000 : TIMEOUT_30s;
const TIMEOUT_WORKFLOW_TEST = 90_000;
const TIMEOUT_CANCEL_TEST = isCI ? 180_000 : 120_000;

async function waitForLogLine(page: Page, text: string | RegExp, timeout = 60000) {
  await page.waitForEvent('console', {
    predicate: (msg) =>
      text instanceof RegExp ? text.test(msg.text()) : msg.text().includes(text),
    timeout
  });
}

function toPosixPath(value: string): string {
  return value
    .replace(/^\\\\\?\\/, '')
    .replace(/\\/g, '/')
    .replace(/^([A-Za-z]):\//, (_, drive: string) => `/mnt/${drive.toLowerCase()}/`);
}

function dockerCli(args: string[]): string {
  if (process.platform === 'win32') {
    const command = ['docker', ...args].map((arg) => `'${arg.replace(/'/g, `'\\''`)}'`).join(' ');
    return execFileSync('wsl.exe', ['-d', 'glacier', '-u', 'root', '--', 'bash', '-lc', command], {
      encoding: 'utf8'
    });
  }
  return execFileSync('docker', args, { encoding: 'utf8' });
}

function dockerAvailable(): boolean {
  try {
    dockerCli(['info']);
    return true;
  } catch {
    return false;
  }
}

function containersForWorkdir(workdir: string): any[] {
  let ids: string[] = [];
  try {
    ids = dockerCli(['ps', '-aq', '--no-trunc']).trim().split('\n').filter(Boolean);
  } catch {
    return [];
  }
  if (ids.length === 0) return [];
  const infos: any[] = [];
  for (const id of ids) {
    try {
      infos.push(...JSON.parse(dockerCli(['inspect', id])));
    } catch {
      // The container can disappear between `docker ps` and `docker inspect`.
    }
  }
  let resolved = workdir;
  try {
    resolved = fs.realpathSync(workdir);
  } catch {
    /* not created yet */
  }
  const base = (process.platform === 'win32' ? toPosixPath(resolved) : path.resolve(resolved))
    .replace(/\/+$/, '')
    .toLowerCase();
  return infos.filter((info: any) => {
    const source = String(info?.Config?.WorkingDir ?? '')
      .replace(/\/+$/, '')
      .toLowerCase();
    return source === base || source.startsWith(`${base}/`);
  });
}

function activeContainersForWorkdir(workdir: string): any[] {
  return containersForWorkdir(workdir).filter((info: any) => info?.State?.Running === true);
}

function processesForInstance(instancePath: string): string[] {
  const output =
    process.platform === 'win32'
      ? execFileSync('wsl.exe', ['-d', 'glacier', '--', 'ps', '-eo', 'pid=,pgid=,stat=,args='], {
          encoding: 'utf8'
        })
      : execFileSync('ps', ['-axo', 'pid=,pgid=,stat=,command='], { encoding: 'utf8' });

  let resolved = instancePath;
  try {
    resolved = fs.realpathSync(instancePath);
  } catch {
    /* no instance folder */
  }
  const bases =
    process.platform === 'win32'
      ? [toPosixPath(resolved), toPosixPath(instancePath), path.resolve(instancePath)]
      : [resolved, path.resolve(instancePath)];
  const referencesBase = (command: string, base: string): boolean => {
    const normalised = command.replace(/\\/g, '/');
    const needle = base.replace(/\\/g, '/');
    let index = normalised.indexOf(needle);
    while (index !== -1) {
      const next = normalised[index + needle.length];
      if (next === undefined || next === '/' || next === ' ' || next === '"' || next === "'") {
        return true;
      }
      index = normalised.indexOf(needle, index + 1);
    }
    return false;
  };
  return output.split('\n').filter((line) => {
    const match = line.match(/^\s*\d+\s+\d+\s+(\S+)\s*(.*)$/);
    if (!match || match[1].startsWith('Z')) return false;
    return bases.some((base) => referencesBase(match[2], base));
  });
}

/** Point GLACIER at the local test collections and a fresh documents folder. */
async function setupLocalCollections(
  page: Page
): Promise<{ collectionsPath: string; docsPath: string }> {
  const collectionsPath = path.resolve(path.join(__dirname, '..', 'test-data'));
  await page.click('#sidebar-settings-button');
  await page.click('#settings-general-panel');
  const docsPath = path.resolve(path.join(os.tmpdir(), 'GLACIER-docs-' + Date.now().toString()));
  fs.mkdirSync(docsPath, { recursive: true });
  await page.click('#settings-reopen-setup');
  // Let the dialog mount and its state settle before typing into the controlled
  // inputs, otherwise a pending re-render can overwrite the entered paths.
  const dialog = page.getByRole('dialog', { name: 'Storage locations' });
  await expect(dialog).toBeVisible({ timeout: TIMEOUT_10s });
  await page.waitForTimeout(500);
  await page.fill('#setup-config-folder', `${collectionsPath}`);
  await page.fill('#setup-documents-folder', `${docsPath}`);
  await expect(page.locator('#setup-config-folder')).toHaveValue(collectionsPath);
  await expect(page.locator('#setup-documents-folder')).toHaveValue(docsPath);
  await page.click('#setup-continue-button');
  await expect(dialog).toBeHidden({ timeout: TIMEOUT_30s });
  return { collectionsPath, docsPath };
}

test('show title', async ({ page }) => {
  await expect(page).toHaveTitle(/GLACIER/i);
});

test('storage location changes can be cancelled with a local-folder warning', async ({
  page
}, testInfo) => {
  test.skip(
    testInfo.project.name !== 'Web (chromium)',
    'The storage-location dialog is shared; one browser engine is sufficient'
  );

  await page.click('#sidebar-settings-button');
  await page.click('#settings-general-panel');
  await expect(page.locator('#settings-config-folder')).not.toHaveValue('');
  await expect(page.locator('#settings-data-folder')).not.toHaveValue('');
  const configBefore = await page.locator('#settings-config-folder').inputValue();
  const dataBefore = await page.locator('#settings-data-folder').inputValue();

  await page.click('#settings-reopen-setup');
  const dialog = page.getByRole('dialog', { name: 'Storage locations' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Data folder')).toBeVisible();
  await expect(dialog.getByText(/Avoid cloud-synced folders/)).toBeVisible();

  await page.fill('#setup-documents-folder', '/tmp/not-applied');
  await page.click('#setup-cancel-button');

  await expect(dialog).toBeHidden();
  await expect(page.locator('#settings-config-folder')).toHaveValue(configBefore);
  await expect(page.locator('#settings-data-folder')).toHaveValue(dataBefore);
});

test('French UI smoke test', async ({ page }, testInfo) => {
  test.skip(
    testInfo.project.name !== 'Web (chromium)',
    'The renderer translation layer is shared; one browser engine is sufficient'
  );

  await page.click('#sidebar-settings-button');
  await page.click('#settings-language-panel');
  await page.click('#settings-language-select');
  await page.locator('[role="listbox"]').waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('[role="option"]').filter({ hasText: 'Français' }).click({ force: true });

  await expect(page.locator('#sidebar-library-button')).toContainText('Bibliothèque');
  await expect(page.locator('#sidebar-settings-button')).toContainText('Paramètres');

  await page.reload();
  await expect(page.locator('#sidebar-library-button')).toContainText('Bibliothèque');
  await expect(page.locator('#sidebar-settings-button')).toContainText('Paramètres');
});

test('clone a repository', async ({ page }) => {
  // === Setup temporary library path ==================================================

  // Navigate to Settings page
  await page.click('#sidebar-settings-button');

  // Set library path to a temporary folder
  await page.click('#settings-general-panel');
  const glacier_path = path.resolve(path.join(os.tmpdir(), 'GLACIER-' + Date.now().toString()));
  fs.rmSync(glacier_path, { recursive: true, force: true });
  expect(fs.existsSync(glacier_path)).toBe(false);
  const library_path = path.resolve(path.join(glacier_path, 'library'));
  fs.mkdirSync(library_path, { recursive: true }); // rebuild
  const docs_path = path.resolve(path.join(glacier_path, 'docs'));
  fs.mkdirSync(docs_path, { recursive: true });

  // Open the path setup dialog
  await page.click('#settings-reopen-setup');
  await page.fill('#setup-config-folder', `${library_path}`);
  await page.fill('#setup-documents-folder', `${docs_path}`);
  await page.click('#setup-continue-button');

  // Navigate to Library tab (permissions switches were moved here)
  await page.click('#settings-library-panel');

  // Ensure repositories and catalogues can be modified in settings
  await page.check('#settings-permit-add-catalogues');
  await page.check('#settings-permit-catalogue-modifications');
  await page.check('#settings-permit-add-repos');

  // Use English language for this test
  await page.click('#settings-language-panel');
  await page.click('#settings-language-select');
  await page.locator('[role="listbox"]').waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('[role="option"]').filter({ hasText: 'English' }).click({ force: true });

  // === Clone a repository ============================================================

  // Navigate to Library page
  await page.click('#sidebar-library-button');

  // Wait for the library UI to be interactive rather than asserting exact empty-state text
  const actionsButton = page.locator('#library-actions-menu-button');
  await expect(actionsButton).toBeVisible({ timeout: TIMEOUT_30s });
  await expect(actionsButton).toBeEnabled({ timeout: TIMEOUT_30s });

  // Add repository
  const repo_owner = 'jsbrittain';
  const repo_name = 'workflow-runner-test-nextflow';

  await actionsButton.click();
  await expect(page.locator('#library-actions-menu-add-repo')).toBeVisible({
    timeout: TIMEOUT_10s
  });
  await page.click('#library-actions-menu-add-repo');
  // Fill in repo details
  await page.fill('#query-add-workflow-repo-url', `${repo_owner}/${repo_name}`);
  await page.fill('#query-add-workflow-repo-version', 'main');
  await page.fill('#query-add-workflow-description', 'Test workflow added by the E2E suite');
  await page.click('#query-add-workflow-dialog-okay-button');
  // Wait for workflow to be added
  await expect(page.getByText('User collection')).toBeVisible({ timeout: TIMEOUT_10s });
  await expect(page.getByText(repo_name)).toBeVisible({ timeout: TIMEOUT_10s });
  await expect(page.getByText('Test workflow added by the E2E suite')).toBeVisible({
    timeout: TIMEOUT_10s
  });
  // Click Install (clone the repository)
  await page.click(`#install-${cssEscape(repo_name)}`);

  // Confirm the installation dialog (security check)
  const installDialog = page.getByRole('dialog', { name: 'Confirm Workflow Installation' });
  await expect(installDialog).toBeVisible({ timeout: TIMEOUT_10s });
  await installDialog.getByRole('button', { name: 'Install' }).click();

  // Wait for clone to complete before attempting to run
  await waitForLogLine(page, /Cloned/, TIMEOUT_60s);

  // Create an instance of the workflow (redirects to Parameters page)
  await page.click(`#card-${cssEscape(repo_name)}`);
  // 'Launch Workflow' button should now be visible
  await expect(page.getByRole('button', { name: 'Launch Workflow' })).toBeVisible({
    timeout: TIMEOUT_10s
  });
});

test('launch local workflow', async ({ page }) => {
  test.setTimeout(TIMEOUT_WORKFLOW_TEST);
  const local_collections_path = path.resolve(path.join(__dirname, '..', 'test-data'));

  // Navigate to Settings page
  await page.click('#sidebar-settings-button');

  // Get the library path
  await page.click('#settings-general-panel');

  // Open the path setup dialog
  const docs_path = path.resolve(path.join(os.tmpdir(), 'GLACIER-docs-' + Date.now().toString()));
  fs.mkdirSync(docs_path, { recursive: true });
  await page.click('#settings-reopen-setup');
  await page.fill('#setup-config-folder', `${local_collections_path}`);
  await page.fill('#setup-documents-folder', `${docs_path}`);
  await page.click('#setup-continue-button');

  // --- Navigate to Library page
  await page.click('#sidebar-library-button');
  const repo_name = 'sleep';

  // Catalogue descriptions render on the workflow cards (short and long, clamped)
  await expect(page.getByText('Writes results to a custom output directory.')).toBeVisible();
  await expect(page.getByText(/two-line clamping/)).toBeVisible();
  // The version is shown as a tag on the card
  await expect(page.locator('#card-sleep').getByText('main', { exact: true })).toBeVisible();

  // Create an instance of the workflow (redirects to Parameters page)
  await page.click(`#card-${cssEscape(repo_name)}`);

  // Default display is Description, switch to Parameters tab
  await page.click('#parameters-params-tab');

  // Set sleep time parameter
  await page.getByLabel('Sleep Time').fill('5'); // 5 second sleep
  await page.getByLabel('Sleep Time').blur();

  // Launch workflow
  await page.getByRole('button', { name: 'Launch Workflow' }).click();

  // Check that workflow completes (5 second workflow)
  await expect(page.getByText('Completed')).toBeVisible({
    timeout: TIMEOUT_WORKFLOW
  });

  // The launched parameters are reviewable, read-only, from the Monitor page
  await page.click('#monitor-parameters-tab');
  await expect(page.locator('#monitor-parameters-tab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#monitor-parameters-profile')).toContainText('standard');
  const sleepTime = page.getByLabel('Sleep Time');
  await expect(sleepTime).toHaveValue('5');
  await expect(sleepTime).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Launch Workflow' })).toHaveCount(0);

  // The raw parameters are available verbatim
  await page.getByText('Raw JSON').click();
  await expect(page.locator('pre').filter({ hasText: '"sleep_time": 5' })).toBeVisible();
});

test('cancel a running workflow marks it cancelled', async ({ page }, testInfo) => {
  // Cancellation is a process-management behaviour: the browser engine is
  // irrelevant, so Chromium (web/HTTP) and Electron (IPC) cover the transports
  // across the whole OS matrix.
  test.skip(
    testInfo.project.name === 'Web (firefox)' || testInfo.project.name === 'Web (webkit)',
    'Cancellation behaviour is browser-independent'
  );
  test.setTimeout(TIMEOUT_CANCEL_TEST);
  const { collectionsPath, docsPath } = await setupLocalCollections(page);

  // Launch the sleep workflow with a long enough run to cancel it
  await page.click('#sidebar-library-button');
  await page.click(`#card-${cssEscape('sleep')}`);
  await page.click('#parameters-params-tab');
  await page.getByLabel('Sleep Time').fill('60');
  await page.getByLabel('Sleep Time').blur();
  await page.getByRole('button', { name: 'Launch Workflow' }).click();

  const instanceName = await page.getByTestId('instance-name').textContent();
  expect(instanceName).toBeTruthy();
  const instancePath = path.join(docsPath, 'instances', 'glacier', 'sleep@main', instanceName!);

  // The ProcessTracker tree shows SLEEPER once Nextflow has started the pipeline
  await expect(page.getByText('SLEEPER', { exact: true }).first()).toBeVisible({
    timeout: TIMEOUT_60s
  });
  // Confirm the host/WSL process scan used by cancellation can see the run.
  await expect
    .poll(() => processesForInstance(instancePath).length, { timeout: TIMEOUT_60s })
    .toBeGreaterThan(0);

  await page.click('#execution-actions-button');
  await page.click('#execution-cancel');

  // The cancel dialog identifies linked processes before sending any signal.
  const cancelDialog = page.getByRole('dialog');
  await expect(cancelDialog).toBeVisible();
  await expect(cancelDialog.getByText(/Nextflow process \d+/).first()).toBeVisible();
  await expect(cancelDialog.getByTestId('cancel-target-running').first()).toBeVisible();
  await page.click('#cancel-stop-button');

  // Only verified stops are reported as cancelled.
  await expect(
    cancelDialog.getByText('All linked processes and containers have stopped.')
  ).toBeVisible({ timeout: TIMEOUT_60s });
  await expect(cancelDialog.getByTestId('cancel-target-stopped').first()).toBeVisible();
  await page.click('#cancel-close-button');

  // A cancelled run must not be reported as failed
  await expect(page.locator('#workflow-status-chip')).toHaveText('Cancelled', {
    timeout: TIMEOUT_60s
  });
  await expect(page.getByText('Failed', { exact: true })).toHaveCount(0);

  await expect
    .poll(() => processesForInstance(instancePath).length, { timeout: TIMEOUT_60s })
    .toBe(0);

  // The Instances list reports the same status
  await page.click('#sidebar-instances-button');
  await expect(page.getByTestId(`instance-status-${instanceName}`)).toHaveText('Cancelled');

  // And it is persisted, so the status survives an app restart
  await expect
    .poll(
      () => {
        const raw = fs.readFileSync(path.join(collectionsPath, 'instances.json'), 'utf8');
        const db = JSON.parse(raw);
        return db.runs.find((run: any) => run.id === instanceName)?.runs?.at(-1)?.status;
      },
      { timeout: TIMEOUT_30s }
    )
    .toBe('cancelled');
});

test('cancel verifies container cleanup', async ({ page }, testInfo) => {
  test.skip(
    testInfo.project.name !== 'Web (chromium)',
    'The container backend is shared; one transport is sufficient'
  );
  const hasDocker = dockerAvailable();
  test.skip(process.platform === 'darwin' && !hasDocker, 'Docker is not available on macOS CI');
  if (process.platform !== 'darwin') {
    expect(hasDocker, 'Docker must be available for the container tests').toBe(true);
  }
  test.setTimeout(TIMEOUT_CANCEL_TEST);
  const { docsPath } = await setupLocalCollections(page);

  await page.click('#sidebar-library-button');
  await page.click(`#card-${cssEscape('cancel-docker')}`);
  await page.getByRole('button', { name: 'Launch Workflow' }).click();

  const instanceName = await page.getByTestId('instance-name').textContent();
  expect(instanceName).toBeTruthy();
  const workdir = path.join(
    docsPath,
    'instances',
    'glacier',
    'cancel-docker@main',
    instanceName!,
    'work'
  );

  await expect
    .poll(() => activeContainersForWorkdir(workdir).length, { timeout: TIMEOUT_60s })
    .toBeGreaterThan(0);
  await expect
    .poll(() => processesForInstance(path.dirname(workdir)).length, { timeout: TIMEOUT_60s })
    .toBeGreaterThan(0);

  await page.click('#execution-actions-button');
  await page.click('#execution-cancel');

  const cancelDialog = page.getByRole('dialog');
  await expect(cancelDialog.getByText(/Container /)).toBeVisible({ timeout: TIMEOUT_30s });
  await expect(cancelDialog.getByTestId('cancel-target-running').first()).toBeVisible();
  await page.click('#cancel-stop-button');

  await expect(
    cancelDialog.getByText('All linked processes and containers have stopped.')
  ).toBeVisible({ timeout: TIMEOUT_CANCEL_TEST });
  await expect(cancelDialog.getByTestId('cancel-target-stopped').first()).toBeVisible();
  await page.click('#cancel-close-button');

  await expect(page.locator('#workflow-status-chip')).toHaveText('Cancelled', {
    timeout: TIMEOUT_60s
  });
  await expect.poll(() => containersForWorkdir(workdir).length, { timeout: TIMEOUT_60s }).toBe(0);
  await expect
    .poll(() => processesForInstance(path.dirname(workdir)).length, { timeout: TIMEOUT_60s })
    .toBe(0);
});

test('wipe verifies container cleanup before deleting', async ({ page }, testInfo) => {
  test.skip(
    testInfo.project.name !== 'Web (chromium)',
    'The container backend is shared; one transport is sufficient'
  );
  const hasDocker = dockerAvailable();
  test.skip(process.platform === 'darwin' && !hasDocker, 'Docker is not available on macOS CI');
  if (process.platform !== 'darwin') {
    expect(hasDocker, 'Docker must be available for the container tests').toBe(true);
  }
  test.setTimeout(TIMEOUT_CANCEL_TEST);
  const { docsPath } = await setupLocalCollections(page);

  await page.click('#sidebar-library-button');
  await page.click(`#card-${cssEscape('cancel-docker')}`);
  await page.getByRole('button', { name: 'Launch Workflow' }).click();

  const instanceName = await page.getByTestId('instance-name').textContent();
  expect(instanceName).toBeTruthy();
  const workdir = path.join(
    docsPath,
    'instances',
    'glacier',
    'cancel-docker@main',
    instanceName!,
    'work'
  );
  await expect
    .poll(() => activeContainersForWorkdir(workdir).length, { timeout: TIMEOUT_60s })
    .toBeGreaterThan(0);

  await page.click('#sidebar-instances-button');
  await page.getByText(instanceName!, { exact: true }).click();
  await page.getByRole('button', { name: 'Wipe from disk' }).click();
  const wipeDialog = page.getByRole('dialog');
  await expect(wipeDialog).toBeVisible();
  await wipeDialog.getByRole('button', { name: 'Wipe from disk' }).click();

  await expect.poll(() => containersForWorkdir(workdir).length, { timeout: TIMEOUT_60s }).toBe(0);
  await expect
    .poll(() => processesForInstance(path.dirname(workdir)).length, { timeout: TIMEOUT_60s })
    .toBe(0);
  await expect(page.getByTestId(`instance-status-${instanceName}`)).toHaveCount(0);
});

test('log report captures a failed workflow', async ({ page }, testInfo) => {
  // The web build is enough to exercise the HTTP transport; Electron uses the
  // same collector over IPC and the action itself is covered by unit tests.
  test.skip(
    testInfo.project.name !== 'Web (chromium)',
    'The failed-workflow log report is covered once against the HTTP API'
  );
  test.setTimeout(TIMEOUT_WORKFLOW_TEST);
  const { docsPath } = await setupLocalCollections(page);

  await page.click('#sidebar-library-button');
  await page.click(`#card-${cssEscape('exit1')}`);
  await page.getByRole('button', { name: 'Launch Workflow' }).click();

  await expect(page.locator('#workflow-status-chip')).toHaveText('Failed', {
    timeout: TIMEOUT_WORKFLOW
  });

  const listResponse = await page.request.post('/api/list-workflow-instances', { data: {} });
  const listResult = await listResponse.json();
  const instance = listResult.data.find(
    (entry: any) => entry.workflow_version.parent_id === 'glacier/exit1'
  );
  expect(instance).toBeTruthy();

  const destination = path.join(docsPath, 'failed-workflow-logs');
  const appLogs = [
    {
      timestamp: '2026-12-03T20:00:00.000Z',
      level: 'error',
      message: 'Failed to open workflow: simulated E2E error'
    }
  ];
  const reportResponse = await page.request.post('/api/collect-debug-info', {
    data: { instance, destinationPath: destination, appLogs }
  });
  const reportResult = await reportResponse.json();
  expect(reportResult.ok).toBe(true);
  expect(reportResult.data.path).toBe(`${destination}.txt`);

  const report = fs.readFileSync(reportResult.data.path, 'utf8');
  expect(report).toContain('GLACIER log report');
  expect(report).toContain('PRIVACY WARNING');
  expect(report).toContain('Nextflow version:');
  expect(report).toContain('Docker CLI:');
  expect(report).toContain('NEXTFLOW AND APPLICATION LOGS');
  expect(report).toContain('OUTPUT LOGS AND TRACE');
  expect(report).toContain('FAILED WORK-DIRECTORY TASKS');
  expect(report).toContain('APPLICATION EVENT LOG (THIS SESSION)');
  expect(report).toContain('[error] Failed to open workflow: simulated E2E error');
  expect(report).toContain('BACKEND LOG (THIS SESSION)');
  expect(report).toContain('Spawning nextflow');
  expect(report).toContain('exit code: 1');
  expect(report).toContain('This process will exit with code 1');
  expect(report).toContain('nextflow.log');
  expect(report).toContain('END OF REPORT');

  await page.click('#sidebar-settings-button');
  await page.click('#settings-troubleshooting-panel');
  await expect(page.locator('#settings-collect-debug')).toBeVisible();
});

test('parameters are reachable from the tab panel', async ({ page }) => {
  const local_collections_path = path.resolve(path.join(__dirname, '..', 'test-data'));

  // Point GLACIER at the local test collections
  await page.click('#sidebar-settings-button');
  await page.click('#settings-general-panel');
  const docs_path = path.resolve(path.join(os.tmpdir(), 'GLACIER-docs-' + Date.now().toString()));
  fs.mkdirSync(docs_path, { recursive: true });
  await page.click('#settings-reopen-setup');
  await page.fill('#setup-config-folder', `${local_collections_path}`);
  await page.fill('#setup-documents-folder', `${docs_path}`);
  await page.click('#setup-continue-button');

  // Create an instance of the local sleep workflow (redirects to Parameters page)
  await page.click('#sidebar-library-button');
  await page.click(`#card-${cssEscape('sleep')}`);

  // The header should not duplicate the Parameters tab with its own button
  await expect(page.getByRole('button', { name: 'Params', exact: true })).toHaveCount(0);

  // Description is shown first; Load/Save belong to the Parameters tab
  await expect(page.locator('#parameters-info-tab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('button', { name: 'Load', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);

  // Selecting the Parameters tab reveals the form and the Load/Save actions
  await page.click('#parameters-params-tab');
  await expect(page.locator('#parameters-params-tab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByLabel('Sleep Time')).toBeVisible({ timeout: TIMEOUT_10s });
  await expect(page.getByRole('button', { name: 'Load', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Defaults', exact: true })).toBeVisible();

  // Launching with invalid parameters redirects back to the Parameters tab
  await page.getByLabel('Sleep Time').fill('-1'); // below schema minimum
  await page.getByLabel('Sleep Time').blur();
  await page.click('#parameters-info-tab');
  await expect(page.locator('#parameters-info-tab')).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Launch Workflow' }).click();
  await expect(page.locator('#parameters-params-tab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByLabel('Sleep Time')).toHaveValue('-1');
});

test('catalogue configs give each entry its own defaults', async ({ page }) => {
  await setupLocalCollections(page);

  await page.click('#sidebar-library-button');
  await page.click('#card-sleep');
  await page.click('#parameters-params-tab');
  await expect(page.getByLabel('Sleep Time')).toHaveValue('3', { timeout: TIMEOUT_10s });

  // The same workflow from a different catalogue entry has its own config.
  await page.click('#sidebar-library-button');
  await page.click('#card-sleep-short');
  await page.click('#parameters-params-tab');
  await expect(page.getByLabel('Sleep Time')).toHaveValue('1', { timeout: TIMEOUT_10s });
});

test('Defaults resets to catalogue defaults', async ({ page }) => {
  await setupLocalCollections(page);

  await page.click('#sidebar-library-button');
  await page.click('#card-sleep-short');
  await page.click('#parameters-params-tab');

  const sleepTime = page.getByLabel('Sleep Time');
  await expect(sleepTime).toHaveValue('1', { timeout: TIMEOUT_10s });

  await sleepTime.fill('5');
  await sleepTime.blur();

  const defaultsButton = page.getByRole('button', { name: 'Defaults', exact: true });
  await expect(defaultsButton).toBeEnabled();
  await defaultsButton.click();

  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Defaults', exact: true }).click();

  await expect(sleepTime).toHaveValue('1');
  await expect(defaultsButton).toBeDisabled();
});

test('last run parameters are remembered but test launches are not', async ({ page }) => {
  test.setTimeout(TIMEOUT_WORKFLOW_TEST);
  await setupLocalCollections(page);

  // A normal run with a non-default value.
  await page.click('#sidebar-library-button');
  await page.click('#card-sleep-short');
  await page.click('#parameters-params-tab');
  await page.getByLabel('Sleep Time').fill('2');
  await page.getByLabel('Sleep Time').blur();
  await page.getByRole('button', { name: 'Launch Workflow' }).click();
  await expect(page.getByText('Completed')).toBeVisible({ timeout: TIMEOUT_WORKFLOW });

  // Reopening restores the changed value and reports its source.
  await page.click('#sidebar-library-button');
  await page.click('#card-sleep-short');
  await page.click('#parameters-params-tab');
  await expect(page.getByLabel('Sleep Time')).toHaveValue('2', { timeout: TIMEOUT_10s });
  await expect(page.getByText(/restored from the last run/)).toBeVisible();

  // A test launch uses its own data and must not replace the remembered value.
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.getByText('Completed')).toBeVisible({ timeout: TIMEOUT_WORKFLOW });

  await page.click('#sidebar-library-button');
  await page.click('#card-sleep-short');
  await page.click('#parameters-params-tab');
  await expect(page.getByLabel('Sleep Time')).toHaveValue('2', { timeout: TIMEOUT_10s });
  await expect(page.getByText(/restored from the last run/)).toBeVisible();

  // Resetting discards the remembered value.
  await page.getByRole('button', { name: 'Defaults', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Defaults', exact: true }).click();
  await expect(page.getByLabel('Sleep Time')).toHaveValue('1');
});

test('browsing a workflow leaves no empty instance behind', async ({ page }) => {
  const { docsPath } = await setupLocalCollections(page);
  const workflowInstancesDir = path.join(docsPath, 'instances', 'glacier', 'sleep@main');
  const listInstances = () => {
    try {
      return fs
        .readdirSync(workflowInstancesDir)
        .filter((name) => fs.statSync(path.join(workflowInstancesDir, name)).isDirectory());
    } catch {
      return [];
    }
  };
  const readParams = () => {
    try {
      const [name] = listInstances();
      if (!name) return undefined;
      const paramsFile = path.join(workflowInstancesDir, name, 'glacier-params.json');
      if (!fs.existsSync(paramsFile)) return undefined;
      return JSON.parse(fs.readFileSync(paramsFile, 'utf8'));
    } catch {
      return undefined;
    }
  };

  // Opening the workflow shows the Parameters page without writing anything
  await page.click('#sidebar-library-button');
  await page.click(`#card-${cssEscape('sleep')}`);
  await expect(page.getByRole('button', { name: 'Launch Workflow' })).toBeVisible({
    timeout: TIMEOUT_10s
  });
  await page.waitForTimeout(1500);
  expect(listInstances()).toHaveLength(0);

  // Editing a parameter materialises the instance and autosaves the value.
  // Type slowly enough that materialisation happens between keystrokes: it
  // must not remount the page, move focus or switch back to the Description tab.
  await page.click('#parameters-params-tab');
  const sleepTime = page.getByLabel('Sleep Time');
  await sleepTime.fill('');
  await sleepTime.pressSequentially('123', { delay: 600 });

  await expect(page.locator('#parameters-params-tab')).toHaveAttribute('aria-selected', 'true');
  await expect(sleepTime).toBeFocused();
  await expect(sleepTime).toHaveValue('123');

  await expect.poll(() => listInstances().length, { timeout: TIMEOUT_10s }).toBe(1);
  await expect.poll(() => readParams()?.sleep_time, { timeout: TIMEOUT_10s }).toBe(123);

  // An edit made just before navigating away is flushed rather than lost
  await sleepTime.fill('');
  await sleepTime.pressSequentially('456');
  await page.click('#sidebar-library-button');
  await expect.poll(() => readParams()?.sleep_time, { timeout: TIMEOUT_10s }).toBe(456);
  expect(listInstances()).toHaveLength(1);

  // A created but never-launched instance has no launch time
  await page.click('#sidebar-instances-button');
  await page
    .getByTestId(/^instance-status-/)
    .first()
    .click();
  await expect(page.getByTestId('instance-launch-time')).toHaveText('-');
});

test('empty string enum options are labelled in selectors', async ({ page }) => {
  const { docsPath } = await setupLocalCollections(page);

  await page.click('#sidebar-library-button');
  await page.click(`#card-${cssEscape('empty-enum')}`);
  await page.click('#parameters-params-tab');

  // The autosaved parameters file is what gets handed to Nextflow, so the
  // assertions below are on the values, not just the rendered labels.
  const findParamsFile = () => {
    try {
      const instancesDir = path.join(docsPath, 'instances', 'glacier', 'empty-enum@main');
      const [name] = fs
        .readdirSync(instancesDir)
        .filter((entry) => fs.statSync(path.join(instancesDir, entry)).isDirectory());
      if (!name) return undefined;
      const paramsFile = path.join(instancesDir, name, 'glacier-params.json');
      return fs.existsSync(paramsFile) ? paramsFile : undefined;
    } catch {
      return undefined;
    }
  };
  const readParams = () => {
    const paramsFile = findParamsFile();
    return paramsFile ? JSON.parse(fs.readFileSync(paramsFile, 'utf8')) : undefined;
  };

  // Multi-enum arrays (checkbox group): the empty option is labelled and, like
  // any other entry, reads back as checked and stores the empty string. This is
  // clicked before any dropdown so no other control is focused; JsonForms hides
  // a focused control's description, and the reflow from blurring one could
  // otherwise swallow the click.
  const emptyCheckbox = page.getByRole('checkbox', { name: '(empty)' });
  await expect(emptyCheckbox).toBeVisible();
  await emptyCheckbox.check();
  await expect(emptyCheckbox).toBeChecked();
  await expect.poll(() => readParams()?.tools, { timeout: TIMEOUT_10s }).toEqual(['']);

  // String enum (autocomplete): the empty option must render as a readable row
  // rather than a collapsed sliver, and selecting it must leave the field blank
  // instead of showing placeholder text.
  const model = page.getByRole('combobox', { name: 'Model', exact: true });
  await expect(model).toHaveValue('');
  await model.click();
  await expect(model).not.toHaveAttribute('aria-invalid', 'true');
  const emptyOption = page.getByRole('option', { name: '(empty)' }).first();
  await expect(emptyOption).toBeVisible();
  expect((await emptyOption.boundingBox())?.height ?? 0).toBeGreaterThan(20);
  await page.getByRole('option', { name: 'alpha' }).first().click();
  await expect(model).toHaveValue('alpha');

  await model.click();
  await page.getByRole('option', { name: '(empty)' }).first().click();
  await expect(model).toHaveValue('');
  await expect.poll(() => readParams()?.model, { timeout: TIMEOUT_10s }).toBe('');
  await expect
    .poll(
      () => {
        const paramsFile = findParamsFile();
        return paramsFile ? fs.readFileSync(paramsFile, 'utf8') : undefined;
      },
      { timeout: TIMEOUT_10s }
    )
    .toContain('"model": ""');

  // oneOf/const enums get the same treatment
  const oneOfModel = page.getByRole('combobox', { name: 'OneOf model', exact: true });
  await oneOfModel.click();
  await expect(page.getByRole('option', { name: '(empty)' }).first()).toBeVisible();
  await expect(oneOfModel).toHaveValue('');
  await expect(oneOfModel).not.toHaveAttribute('aria-invalid', 'true');
  await page.getByRole('option', { name: '(empty)' }).first().click();
  await expect(oneOfModel).toHaveValue('');
  await expect.poll(() => readParams()?.one_of_model, { timeout: TIMEOUT_10s }).toBe('');

  // Enums without an empty option keep the stock renderer and gain no extra row
  const plain = page.getByRole('combobox', { name: 'Plain choice', exact: true });
  await plain.click();
  await expect(page.getByRole('option', { name: 'alpha' }).first()).toBeVisible();
  await expect(page.getByRole('option', { name: '(empty)' })).toHaveCount(0);
});

test('renders Mermaid diagrams in the workflow description', async ({ page }) => {
  await setupLocalCollections(page);

  await page.click('#sidebar-library-button');
  await page.click(`#card-${cssEscape('sleep')}`);

  // The sleep workflow README contains a Mermaid fence; it must be replaced by
  // the rendered SVG rather than shown as a code block.
  await expect(page.locator('.mermaid svg')).toHaveCount(1, { timeout: TIMEOUT_30s });
  await expect(page.locator('.mermaid-error')).toHaveCount(0);
});

async function runOutdirWorkflow(
  page: Page,
  docsPath: string,
  autoOutdirOn: boolean
): Promise<string> {
  // Set autoOutdir to desired state
  await page.click('#sidebar-settings-button');
  await page.click('#settings-general-panel');
  const checkbox = page.getByLabel('Auto-resolve outdir parameter');
  if (autoOutdirOn) {
    await checkbox.check();
  } else {
    await checkbox.uncheck();
  }

  // Navigate to Library and select outdir workflow
  await page.click('#sidebar-library-button');
  await page.click('#card-outdir');

  // Extract instance name from Parameters page header: "[<name>] <workflow name>"
  const headerText = await page.locator('h6').filter({ hasText: /\[/ }).first().textContent();
  const instanceName = headerText?.match(/\[(.+?)\]/)?.[1];
  if (!instanceName) throw new Error('Could not extract instance name from header');

  // Launch workflow
  await page.getByRole('button', { name: 'Launch Workflow' }).click();

  // Wait for completion
  await expect(page.getByText('Completed')).toBeVisible({ timeout: TIMEOUT_60s });

  return instanceName;
}

test('outdir workflow — autoOutdir OFF', async ({ page }) => {
  test.setTimeout(TIMEOUT_WORKFLOW_TEST);
  const local_collections_path = path.resolve(path.join(__dirname, '..', 'test-data'));
  const docs_path = path.resolve(path.join(os.tmpdir(), 'GLACIER-docs-' + Date.now().toString()));
  fs.mkdirSync(docs_path, { recursive: true });

  // Setup paths
  await page.click('#sidebar-settings-button');
  await page.click('#settings-general-panel');
  await page.click('#settings-reopen-setup');
  await page.fill('#setup-config-folder', `${local_collections_path}`);
  await page.fill('#setup-documents-folder', `${docs_path}`);
  await page.click('#setup-continue-button');

  const instanceName = await runOutdirWorkflow(page, docs_path, false);

  // With autoOutdir OFF, outdir defaults to ./results inside the instance path
  const instancePath = path.join(docs_path, 'instances', 'glacier', 'outdir@main', instanceName);
  expect(fs.existsSync(path.join(instancePath, 'results', 'output.txt'))).toBe(true);
  expect(fs.existsSync(path.join(instancePath, 'results', 'report.html'))).toBe(true);

  // Output directory should not contain these files
  const outputPath = path.join(docs_path, 'output', 'glacier', 'outdir@main', instanceName);
  expect(fs.existsSync(path.join(outputPath, 'output.txt'))).toBe(false);
});

test('outdir workflow — autoOutdir ON', async ({ page }) => {
  test.setTimeout(TIMEOUT_WORKFLOW_TEST);
  const local_collections_path = path.resolve(path.join(__dirname, '..', 'test-data'));
  const docs_path = path.resolve(path.join(os.tmpdir(), 'GLACIER-docs-' + Date.now().toString()));
  fs.mkdirSync(docs_path, { recursive: true });

  // Setup paths
  await page.click('#sidebar-settings-button');
  await page.click('#settings-general-panel');
  await page.click('#settings-reopen-setup');
  await page.fill('#setup-config-folder', `${local_collections_path}`);
  await page.fill('#setup-documents-folder', `${docs_path}`);
  await page.click('#setup-continue-button');

  const instanceName = await runOutdirWorkflow(page, docs_path, true);

  // With autoOutdir ON, files should be in the output directory
  const outputPath = path.join(docs_path, 'output', 'glacier', 'outdir@main', instanceName);
  expect(fs.existsSync(path.join(outputPath, 'output.txt'))).toBe(true);
  expect(fs.existsSync(path.join(outputPath, 'report.html'))).toBe(true);

  // Instance path should not have a results folder (files went to outdir instead)
  const instancePath = path.join(docs_path, 'instances', 'glacier', 'outdir@main', instanceName);
  expect(fs.existsSync(path.join(instancePath, 'results'))).toBe(false);
});

test('help_text is available as a tooltip in editable and read-only forms', async ({ page }) => {
  test.setTimeout(TIMEOUT_WORKFLOW_TEST);
  await setupLocalCollections(page);

  await page.click('#sidebar-library-button');
  await page.click('#card-outdir');
  await page.click('#parameters-params-tab');

  const helpControls = page.getByTestId('help-text-control');
  await expect(helpControls).toHaveCount(3);
  // With showUnfocusedDescription enabled, descriptions stay visible without focus.
  await expect(page.getByText('The output directory for workflow results.')).toBeVisible();
  await expect(page.getByText('A message to include in the output.')).toBeVisible();
  await expect(page.getByText('Print extra progress information.')).toBeVisible();

  await page.getByRole('textbox', { name: 'Output directory' }).hover();
  await expect(page.getByRole('tooltip')).toContainText('per-instance output directory');

  // Boolean controls must not keep their own description tooltip as well.
  await page.mouse.move(10, 10);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Verbose output' }).hover();
  await expect(page.getByRole('tooltip')).toContainText('no-op in the test workflow');
  await expect(page.getByRole('tooltip')).toHaveCount(1);

  // The same tooltip is available once the run is read-only on the Monitor tab.
  await page.mouse.move(0, 0);
  await page.getByRole('button', { name: 'Launch Workflow' }).click();
  await expect(page.getByText('Completed')).toBeVisible({ timeout: TIMEOUT_WORKFLOW });
  await page.click('#monitor-parameters-tab');

  const monitorHelpControls = page.getByTestId('help-text-control');
  await expect(monitorHelpControls).toHaveCount(3);
  await expect(page.getByText('Print extra progress information.')).toBeVisible();
  await expect(page.getByText('Processing mode.')).toBeVisible();

  const colorOf = (locator: any) =>
    locator.evaluate((element: Element) => getComputedStyle(element).color);
  const disabledColors = await Promise.all([
    colorOf(page.locator('.MuiInputLabel-root').filter({ hasText: 'Output directory' }).first()),
    colorOf(page.locator('.MuiInputLabel-root').filter({ hasText: 'Message' }).first()),
    colorOf(page.locator('.MuiFormLabel-root').filter({ hasText: 'Mode' }).first()),
    colorOf(
      page.locator('.MuiFormControlLabel-label').filter({ hasText: 'Verbose output' }).first()
    ),
    colorOf(
      page
        .locator('.MuiFormHelperText-root')
        .filter({ hasText: 'A message to include in the output.' })
        .first()
    ),
    colorOf(
      page.locator('.MuiFormHelperText-root').filter({ hasText: 'Processing mode.' }).first()
    ),
    colorOf(page.getByRole('textbox', { name: 'Output directory' }))
  ]);
  expect(new Set(disabledColors).size).toBe(1);

  await page.getByRole('textbox', { name: 'Message' }).hover();
  await expect(page.getByRole('tooltip')).toContainText('Written to output.txt');
  const tooltipColor = await page
    .getByRole('tooltip')
    .evaluate((element) => getComputedStyle(element).color);
  expect(tooltipColor).not.toBe(disabledColors[0]);
});

test('descriptions can be limited to focused fields', async ({ page }) => {
  test.setTimeout(TIMEOUT_WORKFLOW_TEST);
  await setupLocalCollections(page);

  const openAdvancedSettings = async () => {
    await page.click('#sidebar-settings-button');
    await page.click('#settings-advanced-panel');
  };

  try {
    await openAdvancedSettings();
    await page.getByLabel('Always show parameter descriptions').uncheck();

    await page.click('#sidebar-library-button');
    await page.click('#card-outdir');
    await page.click('#parameters-params-tab');

    const outdirDescription = page.getByText('The output directory for workflow results.');
    await expect(outdirDescription).not.toBeVisible();

    await page.getByRole('textbox', { name: 'Output directory' }).focus();
    await expect(outdirDescription).toBeVisible();

    await page.getByRole('textbox', { name: 'Message' }).focus();
    await expect(outdirDescription).not.toBeVisible();
    await page.getByRole('textbox', { name: 'Message' }).blur();
    await expect(page.getByRole('tooltip')).toHaveCount(0);

    // Boolean descriptions are not focusable, so description and help_text are
    // combined into a single tooltip instead of showing two tooltips.
    await page.locator('input[type="checkbox"]').first().hover();
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toContainText('Print extra progress information.');
    await expect(tooltip).toContainText('no-op in the test workflow');
    await expect(tooltip).toHaveCount(1);
  } finally {
    await openAdvancedSettings();
    await page.getByLabel('Always show parameter descriptions').check();
  }
});

test('resource check — high resources banner', async ({ page }) => {
  const local_collections_path = path.resolve(path.join(__dirname, '..', 'test-data'));
  const docs_path = path.resolve(path.join(os.tmpdir(), 'GLACIER-docs-' + Date.now().toString()));
  fs.mkdirSync(docs_path, { recursive: true });

  await page.click('#sidebar-settings-button');
  await page.click('#settings-general-panel');
  await page.click('#settings-reopen-setup');
  await page.fill('#setup-config-folder', `${local_collections_path}`);
  await page.fill('#setup-documents-folder', `${docs_path}`);
  await page.click('#setup-continue-button');

  await page.click('#sidebar-library-button');
  await page.click('#card-high-resources');
  await page.waitForSelector('text=This workflow recommends at least', { timeout: TIMEOUT_10s });
});

test('resource check — low resources no banner', async ({ page }) => {
  const local_collections_path = path.resolve(path.join(__dirname, '..', 'test-data'));
  const docs_path = path.resolve(path.join(os.tmpdir(), 'GLACIER-docs-' + Date.now().toString()));
  fs.mkdirSync(docs_path, { recursive: true });

  await page.click('#sidebar-settings-button');
  await page.click('#settings-general-panel');
  await page.click('#settings-reopen-setup');
  await page.fill('#setup-config-folder', `${local_collections_path}`);
  await page.fill('#setup-documents-folder', `${docs_path}`);
  await page.click('#setup-continue-button');

  await page.click('#sidebar-library-button');
  await page.click('#card-low-resources');
  await page.waitForTimeout(2000);
  await expect(page.getByText('This workflow recommends at least')).not.toBeVisible();
});
