export const i18nInitOptions = {
  fallbackLng: 'en',
  // React already escapes text. i18next's default HTML escaping would render
  // interpolated values such as file paths as literal entities (&#x2F;).
  interpolation: { escapeValue: false }
};
