#!/usr/bin/env node
/*
 * Starts the GLACIER Electron build against a disposable review library
 * containing the pipeline fixtures from tests/test-data.
 *
 *   npm run review
 *
 * The library is recreated on every run so stale instances and outputs from a
 * previous review do not affect the next one.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execSync, spawn } from 'child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const source = path.join(root, 'tests', 'test-data');
const reviewRoot = path.join(root, 'dev', 'review-library');
const configDir = path.join(reviewRoot, 'config');
const documentsDir = path.join(reviewRoot, 'documents');

function copyDirectory(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (entry.name === 'instances.json' || entry.name.startsWith('instances.json.')) continue;
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) {
      copyDirectory(src, dst);
    } else if (entry.isFile()) {
      fs.copyFileSync(src, dst);
    }
  }
}

if (!fs.existsSync(path.join(root, 'bundle', 'nextflow.jar'))) {
  console.log('Bundled Nextflow/JRE not found; building the bundle first...');
  execSync('npm run build:bundle', { cwd: root, stdio: 'inherit' });
}

fs.rmSync(reviewRoot, { recursive: true, force: true });
copyDirectory(source, configDir);
fs.mkdirSync(documentsDir, { recursive: true });
fs.mkdirSync(path.join(documentsDir, 'output'), { recursive: true });
fs.mkdirSync(path.join(documentsDir, 'store_dir'), { recursive: true });

const electronBinary = path.join(
  root,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'electron.cmd' : 'electron'
);
if (!fs.existsSync(electronBinary)) {
  console.error('Electron is not installed. Run `npm install` first.');
  process.exit(1);
}

console.log(`Review library: ${configDir}`);
console.log(`Review documents: ${documentsDir}`);
console.log('Launching GLACIER Electron...');

const child = spawn(electronBinary, ['.'], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...process.env,
    GLACIER_CONFIG_PATH: configDir,
    GLACIER_DOCUMENTS_PATH: documentsDir,
    GLACIER_DISABLE_UPDATE_CHECK: '1'
  }
});

child.on('exit', (code) => process.exit(code ?? 0));
