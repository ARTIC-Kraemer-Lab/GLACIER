import { describe, expect, it } from 'vitest';
import en from '../../../src/locales/en/translation.json';
import fr from '../../../src/locales/fr/translation.json';

type TranslationTree = { [key: string]: string | TranslationTree };

function flattenKeys(tree: TranslationTree, prefix = ''): string[] {
  return Object.entries(tree).flatMap(([key, value]) => {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    return typeof value === 'object' && value !== null ? flattenKeys(value, fullKey) : [fullKey];
  });
}

function getString(tree: TranslationTree, key: string): string {
  let current: string | TranslationTree = tree;
  for (const part of key.split('.')) {
    if (typeof current !== 'object' || current === null || !(part in current)) return '';
    current = current[part];
  }
  return typeof current === 'string' ? current : '';
}

function placeholders(value: string): string[] {
  return [...value.matchAll(/{{\s*([^}]+?)\s*}}/g)].map((match) => match[1]).sort();
}

const locales = [['French', fr as TranslationTree]] as const;

describe('translation parity', () => {
  const englishKeys = flattenKeys(en as TranslationTree).sort();

  it.each(locales)('%s has exactly the English translation keys', (_name, locale) => {
    expect(flattenKeys(locale).sort()).toEqual(englishKeys);
  });

  it.each(locales)('%s has no empty translations', (_name, locale) => {
    for (const key of flattenKeys(locale)) {
      expect(getString(locale, key).trim(), key).not.toBe('');
    }
  });

  it.each(locales)('%s preserves interpolation placeholders', (_name, locale) => {
    for (const key of englishKeys) {
      expect(placeholders(getString(locale, key)), key).toEqual(
        placeholders(getString(en as TranslationTree, key))
      );
    }
  });
});
