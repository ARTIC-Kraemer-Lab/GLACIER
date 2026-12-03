import { describe, it, expect, vi } from 'vitest';
import { i18nInitOptions } from '../../../src/renderer/i18n-options.js';

describe('i18n options', () => {
  it('does not HTML-escape interpolated values', async () => {
    const actual: any = await vi.importActual('i18next');
    const i18next = actual.default ?? actual;
    const i18n = i18next.createInstance();
    await i18n.init({
      ...i18nInitOptions,
      lng: 'en',
      resources: {
        en: {
          translation: {
            success: '{{source}} loaded successfully',
            failure: '{{source}} — {{error}}'
          }
        }
      }
    });

    expect(i18n.t('success', { source: 'artic-network/glacier-catalogue@main' })).toBe(
      'artic-network/glacier-catalogue@main loaded successfully'
    );
    expect(
      i18n.t('failure', {
        source: 'artic-network/bdbv-genepi-nf@main',
        error: "ENOENT: no such file or directory, open '/Users/x/Library/catalogue.json'"
      })
    ).toBe(
      "artic-network/bdbv-genepi-nf@main — ENOENT: no such file or directory, open '/Users/x/Library/catalogue.json'"
    );
  });
});
