import { describe, it, expect } from 'vitest';
import { buildReleaseNotes, releaseAssetNames } from '../../scripts/release-notes.js';

describe('release notes', () => {
  it('builds the expected installer filenames for a release tag', () => {
    expect(releaseAssetNames('v1.1.0')).toEqual({
      version: '1.1.0',
      macArm64: 'GLACIER-1.1.0-arm64.dmg',
      macX64: 'GLACIER-1.1.0-x64.dmg',
      windows: 'GLACIER.Setup.1.1.0.exe',
      linux: 'GLACIER-1.1.0.AppImage'
    });
  });

  it('builds download links for each supported platform', () => {
    expect(buildReleaseNotes('v1.1.0')).toBe(
      [
        '## Downloads',
        '',
        'Mac with Apple Silicon (M1 - M6): [GLACIER-1.1.0-arm64.dmg](https://github.com/ARTIC-Kraemer-Lab/GLACIER/releases/download/v1.1.0/GLACIER-1.1.0-arm64.dmg)',
        'Mac with Intel processor: [GLACIER-1.1.0-x64.dmg](https://github.com/ARTIC-Kraemer-Lab/GLACIER/releases/download/v1.1.0/GLACIER-1.1.0-x64.dmg)',
        'Windows Installer: [GLACIER.Setup.1.1.0.exe](https://github.com/ARTIC-Kraemer-Lab/GLACIER/releases/download/v1.1.0/GLACIER.Setup.1.1.0.exe)',
        'Linux Installer: [GLACIER-1.1.0.AppImage](https://github.com/ARTIC-Kraemer-Lab/GLACIER/releases/download/v1.1.0/GLACIER-1.1.0.AppImage)',
        '',
        'Automated build of v1.1.0.',
        ''
      ].join('\n')
    );
  });

  it('uses an explicit repository when provided', () => {
    const notes = buildReleaseNotes('v2.0.0-beta.1', 'owner/fork');
    expect(notes).toContain(
      'https://github.com/owner/fork/releases/download/v2.0.0-beta.1/GLACIER-2.0.0-beta.1-arm64.dmg'
    );
  });

  it('rejects a missing tag', () => {
    expect(() => releaseAssetNames('')).toThrow('A release tag is required.');
  });
});
