import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  applySchemaOverrides,
  extractSchemaDefaults,
  loadCatalogueConfig,
  resolveCatalogueConfigPath
} from '../../src/main/catalogue-config.js';

let tmpDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalogue-config-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const baseSchema = () => ({
  title: 'Upstream workflow',
  type: 'object',
  properties: {},
  required: ['primer_set', 'email'],
  allOf: [{ $ref: '#/$defs/input_output_options' }],
  $defs: {
    input_output_options: {
      title: 'Input/output options',
      type: 'object',
      properties: {
        primer_set: { type: 'string', default: 'SARS-CoV-2' },
        email: { type: 'string' },
        outdir: { type: 'string', default: 'results' },
        max_cpus: { type: 'integer', default: 2 }
      }
    }
  }
});

describe('resolveCatalogueConfigPath', () => {
  it('resolves a path inside the catalogue directory', () => {
    const resolved = resolveCatalogueConfigPath(tmpDir, 'configs/wf.yaml');
    expect(resolved).toBe(path.join(path.resolve(tmpDir), 'configs', 'wf.yaml'));
  });

  it('rejects absolute paths and parent escapes', () => {
    expect(() => resolveCatalogueConfigPath(tmpDir, '/etc/passwd')).toThrow();
    expect(() => resolveCatalogueConfigPath(tmpDir, '../outside.yaml')).toThrow();
    expect(() => resolveCatalogueConfigPath(tmpDir, 'a/../../outside.yaml')).toThrow();
  });
});

describe('loadCatalogueConfig', () => {
  it('loads a YAML patch and returns a stable content hash', () => {
    fs.mkdirSync(path.join(tmpDir, 'configs'));
    fs.writeFileSync(
      path.join(tmpDir, 'configs', 'wf.yaml'),
      [
        'title: BDBV outbreak analysis',
        'defaults:',
        '  primer_set: BDBV',
        'hidden: [email]',
        'categories:',
        '  Input/output options:',
        '    order: [primer_set, outdir]'
      ].join('\n')
    );

    const first = loadCatalogueConfig(tmpDir, 'configs/wf.yaml');
    const second = loadCatalogueConfig(tmpDir, 'configs/wf.yaml');
    expect(first.config.mode).toBe('patch');
    expect(first.config.defaults).toEqual({ primer_set: 'BDBV' });
    expect(first.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(first.hash).toBe(second.hash);
  });

  it('detects a full replacement schema', () => {
    fs.writeFileSync(
      path.join(tmpDir, 'full.json'),
      JSON.stringify({ $schema: 'https://json-schema.org/draft/2020-12/schema', ...baseSchema() })
    );
    const { config } = loadCatalogueConfig(tmpDir, 'full.json');
    expect(config.mode).toBe('full');
    expect(config.schema.title).toBe('Upstream workflow');
  });

  it('treats a properties-only file as a patch, not a full schema', () => {
    fs.writeFileSync(
      path.join(tmpDir, 'patch.json'),
      JSON.stringify({ properties: { primer_set: { description: 'BDBV primers' } } })
    );
    const { config } = loadCatalogueConfig(tmpDir, 'patch.json');
    expect(config.mode).toBe('patch');
  });

  it('rejects malformed values', () => {
    fs.writeFileSync(path.join(tmpDir, 'bad.yaml'), 'hidden: not-a-list\n');
    expect(() => loadCatalogueConfig(tmpDir, 'bad.yaml')).toThrow(/hidden/);
    fs.writeFileSync(path.join(tmpDir, 'bad2.yaml'), 'defaults: [1, 2]\n');
    expect(() => loadCatalogueConfig(tmpDir, 'bad2.yaml')).toThrow(/defaults/);
  });

  it('rejects unreadable and unparsable files', () => {
    expect(() => loadCatalogueConfig(tmpDir, 'missing.yaml')).toThrow(/Cannot read/);
    fs.writeFileSync(path.join(tmpDir, 'broken.yaml'), 'defaults: [unclosed\n');
    expect(() => loadCatalogueConfig(tmpDir, 'broken.yaml')).toThrow(/Cannot parse/);
  });
});

describe('applySchemaOverrides', () => {
  it('applies defaults, hidden flags and required pruning', () => {
    const { schema } = applySchemaOverrides(baseSchema(), {
      mode: 'patch',
      defaults: { primer_set: 'BDBV' },
      hidden: ['email']
    });

    const properties = schema.$defs.input_output_options.properties;
    expect(properties.primer_set.default).toBe('BDBV');
    expect(properties.email.hidden).toBe(true);
    // Hidden required parameters must not block validation.
    expect(schema.required).toEqual(['primer_set']);
  });

  it('applies property patches, titles and category ordering', () => {
    const { schema, warnings } = applySchemaOverrides(baseSchema(), {
      mode: 'patch',
      title: 'Outbreak analysis',
      properties: { primer_set: { description: 'BDBV primers' } },
      categories: {
        'Input/output options': { title: 'Inputs', order: ['primer_set', 'max_cpus'] }
      }
    });

    expect(schema.title).toBe('Outbreak analysis');
    expect(schema.$defs.input_output_options.properties.primer_set.description).toBe(
      'BDBV primers'
    );
    expect(schema.$defs.input_output_options.title).toBe('Inputs');
    expect(Object.keys(schema.$defs.input_output_options.properties)).toEqual([
      'primer_set',
      'max_cpus',
      'email',
      'outdir'
    ]);
    expect(warnings).toEqual([]);
  });

  it('warns about unknown parameters instead of failing', () => {
    const { schema, warnings } = applySchemaOverrides(baseSchema(), {
      mode: 'patch',
      defaults: { missing: 1 },
      properties: { another_missing: { description: 'x' } }
    });
    expect(warnings).toHaveLength(2);
    expect(schema.$defs.input_output_options.properties).not.toHaveProperty('missing');
  });

  it('replaces the schema wholesale in full mode', () => {
    const { schema } = applySchemaOverrides(baseSchema(), {
      mode: 'full',
      schema: { title: 'Only this', type: 'object', properties: { a: { type: 'string' } } }
    });
    expect(schema.title).toBe('Only this');
    expect(schema.$defs).toBeUndefined();
  });
});

describe('extractSchemaDefaults', () => {
  it('collects defaults from root and definitions', () => {
    const schema = baseSchema();
    schema.properties.general = { type: 'string', default: 'x' };
    expect(extractSchemaDefaults(schema)).toEqual({
      general: 'x',
      primer_set: 'SARS-CoV-2',
      outdir: 'results',
      max_cpus: 2
    });
  });

  it('builds nested object defaults', () => {
    const schema = {
      properties: {
        reference: {
          type: 'object',
          properties: { genome: { type: 'string', default: 'ref.fa' } }
        }
      }
    };
    expect(extractSchemaDefaults(schema)).toEqual({ reference: { genome: 'ref.fa' } });
  });
});
