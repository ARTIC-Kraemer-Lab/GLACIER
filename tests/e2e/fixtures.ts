import { test as base, Page, ElectronApplication, _electron as electron } from '@playwright/test';
import { requireElectronBinary } from './electron-binary';

async function dismissStartupDialog(page: Page) {
  await page.waitForLoadState();
  const dialog = page.getByRole('dialog', { name: 'Welcome to GLACIER' });
  const continueBtn = page.locator('#setup-continue-button');
  if (await continueBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
    await continueBtn.click();
    // Wait until the first-run setup is really gone; it can be slow to close
    // while the backend initialises the selected paths.
    await dialog.waitFor({ state: 'hidden', timeout: 30_000 });
  }
}

type Fixtures = {
  page: Page;
};

export const test = base.extend<Fixtures>({
  page: async ({ browser, page }, use, testInfo) => {
    if (testInfo.project.name.includes('Electron')) {
      // Electron mode
      requireElectronBinary(); // fails with an actionable message if not installed

      const electronApp: ElectronApplication = await electron.launch({
        args: ['.', '--fullscreen', '--no-sandbox'],
        // Keep tests hermetic: never contact the GitHub releases API.
        env: { ...process.env, GLACIER_DISABLE_UPDATE_CHECK: '1' }
      });

      // Capture main process stdout/stderr
      const proc = await electronApp.process();
      proc.stdout.on('data', (chunk) => process.stdout.write(`[main] ${chunk}`));
      proc.stderr.on('data', (chunk) => process.stderr.write(`[main:error] ${chunk}`));

      const win = await electronApp.firstWindow();

      // Capture renderer console
      win.on('console', (msg) => console.log(`[renderer:${msg.type()}] ${msg.text()}`));
      win.on('pageerror', (err) => console.error(`[renderer:error] ${err}`));

      await electronApp.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        win.setBounds({ width: 1024, height: 768 });
        win.setFullScreen(true);
      });

      await dismissStartupDialog(win);

      await use(win);

      // Electron can fail to quit on some CI runners (observed on the x64 macOS
      // runner), which surfaces as "Worker teardown timeout of 30000ms exceeded"
      // and eventually burns the whole job timeout. Give it a chance to close
      // cleanly, then make sure the process is gone before the worker exits.
      await Promise.race([
        electronApp.close().catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 10_000))
      ]);
      if (proc.exitCode === null && !proc.killed) {
        proc.kill('SIGKILL');
      }
    } else {
      await page.goto('/');
      await dismissStartupDialog(page);
      await use(page);
    }
  }
});

export const expect = test.expect;
