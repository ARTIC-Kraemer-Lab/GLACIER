#!/usr/bin/env node
/**
 * Generate the download section for a GLACIER release.
 *
 * Usage: node scripts/release-notes.js <tag> [output-file]
 *
 * The release workflow only uses this when creating a new draft release.
 * Existing drafts are left untouched so manually curated notes are not
 * overwritten on a rerun.
 */

import fs from 'fs';
import { pathToFileURL } from 'url';

const DEFAULT_REPO = 'ARTIC-Kraemer-Lab/GLACIER';

export function releaseAssetNames(tag) {
  const version = String(tag ?? '').replace(/^v/, '');
  if (!version) {
    throw new Error('A release tag is required.');
  }
  return {
    version,
    macArm64: `GLACIER-${version}-arm64.dmg`,
    macX64: `GLACIER-${version}-x64.dmg`,
    windows: `GLACIER.Setup.${version}.exe`,
    linux: `GLACIER-${version}.AppImage`
  };
}

export function buildReleaseNotes(tag, repo = DEFAULT_REPO) {
  const assets = releaseAssetNames(tag);
  const downloadBase = `https://github.com/${repo}/releases/download/${tag}`;
  const link = (name) => `[${name}](${downloadBase}/${name})`;

  return [
    '## Downloads',
    '',
    `Mac with Apple Silicon (M1 - M6): ${link(assets.macArm64)}`,
    `Mac with Intel processor: ${link(assets.macX64)}`,
    `Windows Installer: ${link(assets.windows)}`,
    `Linux Installer: ${link(assets.linux)}`,
    '',
    `Automated build of ${tag}.`,
    ''
  ].join('\n');
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const [tag, output] = process.argv.slice(2);
  if (!tag) {
    console.error('Usage: node scripts/release-notes.js <tag> [output-file]');
    process.exit(1);
  }
  const notes = buildReleaseNotes(tag);
  if (output) {
    fs.writeFileSync(output, notes);
  } else {
    process.stdout.write(notes);
  }
}
