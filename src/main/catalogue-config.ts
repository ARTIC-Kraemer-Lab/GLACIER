import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import yaml from 'js-yaml';
import { CatalogueConfigFile } from '../types/catalogue.js';

const DIRECTIVE_KEYS = ['defaults', 'hidden', 'categories', 'outputs'];

function isPlainObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/** Resolve a catalogue-relative path, rejecting absolute paths and escapes. */
export function resolveCatalogueConfigPath(baseDir: string, relPath: string): string {
  if (typeof relPath !== 'string' || !relPath.trim()) {
    throw new Error('Catalogue config path must be a non-empty string.');
  }
  if (relPath.includes('\0')) {
    throw new Error('Catalogue config path contains an invalid character.');
  }
  if (path.isAbsolute(relPath)) {
    throw new Error('Catalogue config path must be relative to the catalogue repository.');
  }
  const base = path.resolve(baseDir);
  const target = path.resolve(base, relPath);
  const relative = path.relative(base, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Catalogue config path must stay inside the catalogue repository.');
  }
  return target;
}

function validateConfigShape(value: unknown, source: string): CatalogueConfigFile {
  if (!isPlainObject(value)) {
    throw new Error(`Invalid catalogue config ${source}: expected an object.`);
  }

  const hasDirectives = DIRECTIVE_KEYS.some((key) => key in value);
  const hasSchemaShape =
    '$schema' in value ||
    'allOf' in value ||
    '$defs' in value ||
    'definitions' in value ||
    (value.type === 'object' && 'properties' in value && !hasDirectives);

  if (hasSchemaShape && !hasDirectives) {
    return { mode: 'full', schema: value };
  }

  if ('title' in value && typeof value.title !== 'string') {
    throw new Error(`Invalid catalogue config ${source}: "title" must be a string.`);
  }
  if ('defaults' in value && !isPlainObject(value.defaults)) {
    throw new Error(`Invalid catalogue config ${source}: "defaults" must be an object.`);
  }
  if (
    'hidden' in value &&
    (!Array.isArray(value.hidden) || value.hidden.some((key) => typeof key !== 'string'))
  ) {
    throw new Error(`Invalid catalogue config ${source}: "hidden" must be an array of strings.`);
  }
  if ('properties' in value) {
    if (!isPlainObject(value.properties)) {
      throw new Error(`Invalid catalogue config ${source}: "properties" must be an object.`);
    }
    for (const [key, patch] of Object.entries(value.properties)) {
      if (!isPlainObject(patch)) {
        throw new Error(
          `Invalid catalogue config ${source}: property "${key}" must be an object (found ${describe(
            patch
          )}).`
        );
      }
    }
  }
  if ('categories' in value) {
    if (!isPlainObject(value.categories)) {
      throw new Error(`Invalid catalogue config ${source}: "categories" must be an object.`);
    }
    for (const [key, category] of Object.entries(value.categories)) {
      if (!isPlainObject(category)) {
        throw new Error(`Invalid catalogue config ${source}: category "${key}" must be an object.`);
      }
      const typed = category as Record<string, unknown>;
      if ('title' in typed && typeof typed.title !== 'string') {
        throw new Error(
          `Invalid catalogue config ${source}: category "${key}" title must be a string.`
        );
      }
      if ('description' in typed && typeof typed.description !== 'string') {
        throw new Error(
          `Invalid catalogue config ${source}: category "${key}" description must be a string.`
        );
      }
      if (
        'order' in typed &&
        (!Array.isArray(typed.order) || typed.order.some((item) => typeof item !== 'string'))
      ) {
        throw new Error(
          `Invalid catalogue config ${source}: category "${key}" order must be an array of strings.`
        );
      }
      if (
        'hidden' in typed &&
        (!Array.isArray(typed.hidden) || typed.hidden.some((item) => typeof item !== 'string'))
      ) {
        throw new Error(
          `Invalid catalogue config ${source}: category "${key}" hidden must be an array of strings.`
        );
      }
    }
  }
  if ('outputs' in value) {
    if (!isPlainObject(value.outputs)) {
      throw new Error(`Invalid catalogue config ${source}: "outputs" must be an object.`);
    }
    for (const [key, output] of Object.entries(value.outputs)) {
      if (typeof output !== 'string') {
        throw new Error(
          `Invalid catalogue config ${source}: output "${key}" must be a string path.`
        );
      }
    }
  }

  return {
    mode: 'patch',
    title: typeof value.title === 'string' ? value.title : undefined,
    defaults: isPlainObject(value.defaults) ? value.defaults : undefined,
    hidden: Array.isArray(value.hidden) ? (value.hidden as string[]) : undefined,
    properties: isPlainObject(value.properties) ? value.properties : undefined,
    categories: isPlainObject(value.categories) ? value.categories : undefined,
    outputs: isPlainObject(value.outputs) ? (value.outputs as Record<string, string>) : undefined
  };
}

/**
 * Load a schema override file from a cloned catalogue repository.
 * Returns the parsed config plus a content hash used to scope stored
 * last-run parameters to a particular entry configuration.
 */
export function loadCatalogueConfig(
  baseDir: string,
  relPath: string
): { config: CatalogueConfigFile; hash: string } {
  const resolved = resolveCatalogueConfigPath(baseDir, relPath);
  let content: string;
  try {
    content = fs.readFileSync(resolved, 'utf8');
  } catch (err: any) {
    throw new Error(`Cannot read catalogue config ${relPath}: ${err?.message ?? 'unknown error'}`);
  }

  let parsed: unknown;
  try {
    if (path.extname(resolved).toLowerCase() === '.json') {
      parsed = JSON.parse(content);
    } else {
      parsed = yaml.load(content);
    }
  } catch (err: any) {
    throw new Error(
      `Cannot parse catalogue config ${relPath}: ${err?.message ?? 'invalid syntax'}`
    );
  }

  const config = validateConfigShape(parsed, relPath);
  const hash = crypto.createHash('sha256').update(content).digest('hex');
  return { config, hash };
}

function deepMerge(target: Record<string, any>, patch: Record<string, any>): Record<string, any> {
  for (const [key, value] of Object.entries(patch)) {
    if (isPlainObject(value) && isPlainObject(target[key])) {
      deepMerge(target[key], value);
    } else {
      target[key] = Array.isArray(value) ? [...value] : value;
    }
  }
  return target;
}

interface PropertyHolder {
  properties: Record<string, any>;
  defKey?: string;
}

/**
 * Every parameter in a Nextflow schema lives either on the root object or in
 * one of its `$defs`/`definitions` entries. Both locations are searchable by
 * property name.
 */
function propertyHolders(schema: Record<string, any>): PropertyHolder[] {
  const holders: PropertyHolder[] = [];
  if (isPlainObject(schema.properties)) {
    holders.push({ properties: schema.properties });
  }
  const defs = schema.$defs ?? schema.definitions;
  if (isPlainObject(defs)) {
    for (const [defKey, def] of Object.entries(defs)) {
      if (isPlainObject(def) && isPlainObject(def.properties)) {
        holders.push({ properties: def.properties, defKey });
      }
    }
  }
  if (isPlainObject(schema['Launch settings'])) {
    holders.push({ properties: schema['Launch settings'] });
  }
  return holders;
}

function findProperty(schema: Record<string, any>, key: string): PropertyHolder | null {
  for (const holder of propertyHolders(schema)) {
    if (Object.prototype.hasOwnProperty.call(holder.properties, key)) return holder;
  }
  return null;
}

/** Remove hidden keys from every `required` array in the schema. */
function pruneRequired(schema: any, hidden: Set<string>): void {
  if (!schema || typeof schema !== 'object') return;
  if (Array.isArray(schema.required)) {
    schema.required = schema.required.filter((key: unknown) => !hidden.has(String(key)));
  }
  for (const value of Object.values(schema)) {
    if (Array.isArray(value)) {
      for (const item of value) pruneRequired(item, hidden);
    } else if (value && typeof value === 'object') {
      pruneRequired(value, hidden);
    }
  }
}

function reorderProperties(properties: Record<string, any>, order: string[]): Record<string, any> {
  const ordered: Record<string, any> = {};
  for (const key of order) {
    if (Object.prototype.hasOwnProperty.call(properties, key)) ordered[key] = properties[key];
  }
  for (const [key, value] of Object.entries(properties)) {
    if (!(key in ordered)) ordered[key] = value;
  }
  return ordered;
}

/**
 * Extract root-level defaults from a Nextflow schema. Parameter values are
 * stored at the document root even when the property is declared inside an
 * `allOf`-referenced definition, so every property holder contributes to the
 * same flat object.
 */
export function extractSchemaDefaults(schema: Record<string, any>): Record<string, any> {
  const defaults: Record<string, any> = {};
  const collect = (properties: Record<string, any>) => {
    for (const [key, property] of Object.entries(properties)) {
      if (!isPlainObject(property)) continue;
      if (property.default !== undefined) {
        defaults[key] = structuredClone(property.default);
      } else if (isPlainObject(property.properties)) {
        const nested: Record<string, any> = {};
        for (const [childKey, child] of Object.entries(property.properties)) {
          if (isPlainObject(child) && child.default !== undefined) {
            nested[childKey] = structuredClone(child.default);
          }
        }
        if (Object.keys(nested).length > 0) defaults[key] = nested;
      }
    }
  };
  if (isPlainObject(schema.properties)) collect(schema.properties);
  const defs = schema.$defs ?? schema.definitions;
  if (isPlainObject(defs)) {
    for (const def of Object.values(defs)) {
      if (isPlainObject(def) && isPlainObject(def.properties)) collect(def.properties);
    }
  }
  return defaults;
}

/**
 * Apply a catalogue override patch to a base Nextflow schema.
 * Returns a new schema object; the input is not modified.
 */
export function applySchemaOverrides(
  baseSchema: Record<string, any>,
  config: CatalogueConfigFile
): { schema: Record<string, any>; warnings: string[] } {
  if (config.mode === 'full') {
    return { schema: structuredClone(config.schema ?? {}), warnings: [] };
  }

  const schema: Record<string, any> = structuredClone(baseSchema ?? {});
  const warnings: string[] = [];
  const hiddenKeys = new Set<string>(config.hidden ?? []);

  if (config.title) schema.title = config.title;

  for (const [key, patch] of Object.entries(config.properties ?? {})) {
    const holder = findProperty(schema, key);
    if (!holder) {
      warnings.push(`Config patches unknown parameter "${key}"; ignored.`);
      continue;
    }
    deepMerge(holder.properties[key], patch);
    if (patch.hidden === true || patch.hidden === 'true' || patch.hidden === 'True') {
      hiddenKeys.add(key);
    }
  }

  for (const [key, value] of Object.entries(config.defaults ?? {})) {
    const holder = findProperty(schema, key);
    if (!holder) {
      warnings.push(`Config sets a default for unknown parameter "${key}".`);
      continue;
    }
    holder.properties[key].default = value;
  }

  for (const key of hiddenKeys) {
    const holder = findProperty(schema, key);
    if (!holder) continue; // Unknown hidden keys are harmless.
    holder.properties[key].hidden = true;
  }

  for (const [categoryName, category] of Object.entries(config.categories ?? {})) {
    const defs = schema.$defs ?? schema.definitions;
    let def: Record<string, any> | null = null;
    if (isPlainObject(defs)) {
      def = (defs[categoryName] as Record<string, any>) ?? null;
      if (!def) {
        for (const candidate of Object.values(defs)) {
          if (isPlainObject(candidate) && candidate.title === categoryName) {
            def = candidate as Record<string, any>;
            break;
          }
        }
      }
    }
    if (!def) {
      warnings.push(`Config references unknown category "${categoryName}"; ignored.`);
      continue;
    }
    if (category.title) def.title = category.title;
    if (category.description) def.description = category.description;
    for (const key of category.hidden ?? []) {
      hiddenKeys.add(key);
      if (isPlainObject(def.properties) && isPlainObject(def.properties[key])) {
        def.properties[key].hidden = true;
      } else {
        warnings.push(
          `Config hides unknown parameter "${key}" in category "${categoryName}"; ignored.`
        );
      }
    }
    if (category.order && isPlainObject(def.properties)) {
      for (const key of category.order) {
        if (!(key in def.properties)) {
          warnings.push(
            `Config orders unknown parameter "${key}" in category "${categoryName}"; ignored.`
          );
        }
      }
      def.properties = reorderProperties(def.properties, category.order);
    }
  }

  pruneRequired(schema, hiddenKeys);
  return { schema, warnings };
}
