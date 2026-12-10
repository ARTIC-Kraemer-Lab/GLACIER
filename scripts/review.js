#!/usr/bin/env node
/*
 * Starts GLACIER in web mode against a disposable review library containing
 * the pipeline fixtures from tests/test-data. Intended for manual UI review:
 *
 *   npm run review
 *
 * The library is recreated on every run so stale instances and outputs from a
 * previous review do not affect the next one.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execSync } from 'child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const source = path.join(root, 'tests', 'test-data');
const reviewRoot = path.join(root, 'dev', 'review-library');
const configDir = path.join(reviewRoot, 'config');
const documentsDir = path.join(reviewRoot, 'documents');
const apiServer = path.join(root, 'api-server');

if (!fs.existsSync(path.join(apiServer, 'node_modules', 'express'))) {
  console.log('Installing api-server dependencies...');
  execSync('npm install', { cwd: apiServer, stdio: 'inherit' });
}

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

fs.rmSync(reviewRoot, { recursive: true, force: true });
copyDirectory(source, configDir);
fs.mkdirSync(documentsDir, { recursive: true });
fs.mkdirSync(path.join(documentsDir, 'output'), { recursive: true });
fs.mkdirSync(path.join(documentsDir, 'store_dir'), { recursive: true });

process.env.GLACIER_CONFIG_PATH = configDir;
process.env.GLACIER_DOCUMENTS_PATH = documentsDir;

console.log(`Review library: ${configDir}`);
console.log(`Review documents: ${documentsDir}`);
console.log('Open http://localhost:3030 after the server starts.');

await import('../api-server/index.js');
