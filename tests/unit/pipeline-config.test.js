import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  isSafeRelativeOutputPath,
  outputExists,
  parseOutputRef,
  pipelineDependencies,
  resolvePipelineInputRef,
  resolvePipelineInputs,
  validatePipelineDefinition
} from '../../src/main/pipeline-config.js';

let tmpDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-config-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function catalogue(overrides = {}) {
  return {
    source: 'owner/catalogue',
    base_dir: tmpDir,
    sections: [
      {
        name: 'Main',
        workflows: [
          { name: 'producer', repo: 'owner/producer', version: 'v1', config: 'producer.yaml' },
          { name: 'consumer', repo: 'owner/consumer', version: 'v1' }
        ]
      },
      ...(overrides.sections ?? [])
    ]
  };
}

function writeConfig(name, content) {
  fs.writeFileSync(path.join(tmpDir, name), content, 'utf8');
}

const baseDefinition = () => ({
  name: 'chain',
  steps: [
    { id: 'first', workflow: 'producer' },
    {
      id: 'second',
      workflow: 'consumer',
      inputs: { input_file: 'first:output' }
    }
  ]
});

describe('pipeline-config', () => {
  describe('safe output paths', () => {
    it('accepts relative paths inside the results folder', () => {
      expect(isSafeRelativeOutputPath('results/tree.nwk')).toBe(true);
      expect(isSafeRelativeOutputPath('tree.nwk')).toBe(true);
    });

    it('rejects absolute paths, traversal and empty values', () => {
      expect(isSafeRelativeOutputPath('../tree.nwk')).toBe(false);
      expect(isSafeRelativeOutputPath('results/../../tree.nwk')).toBe(false);
      expect(isSafeRelativeOutputPath('/tmp/tree.nwk')).toBe(false);
      expect(isSafeRelativeOutputPath('C:\\tree.nwk')).toBe(false);
      expect(isSafeRelativeOutputPath('')).toBe(false);
      expect(isSafeRelativeOutputPath('   ')).toBe(false);
      expect(isSafeRelativeOutputPath('results\0/tree.nwk')).toBe(false);
    });
  });

  describe('references', () => {
    it('parses named and reserved references', () => {
      expect(parseOutputRef('qc:tree')).toEqual({ stepId: 'qc', output: 'tree' });
      expect(parseOutputRef('qc:$outdir')).toEqual({ stepId: 'qc', output: '$outdir' });
      expect(parseOutputRef('$group')).toEqual({ stepId: '', output: '$group' });
      expect(parseOutputRef('qc')).toBeNull();
      expect(parseOutputRef('bad id:tree')).toBeNull();
      expect(parseOutputRef(':tree')).toBeNull();
    });

    it('infers dependencies from inputs and merges needs', () => {
      expect(
        pipelineDependencies({
          id: 'c',
          workflow: 'w',
          needs: ['a'],
          inputs: { x: 'b:out' }
        })
      ).toEqual(['a', 'b']);
    });
  });

  describe('definition validation', () => {
    it('resolves entries, configs and outputs', () => {
      writeConfig('producer.yaml', 'outputs:\n  output: output.txt\n');
      writeConfig('consumer.yaml', 'outputs:\n  consumed: consumed.txt\n');
      const result = validatePipelineDefinition(baseDefinition(), catalogue());
      expect(result.error).toBeUndefined();
      expect(result.resolved).toHaveLength(2);
      expect(result.resolved[0].outputs).toEqual({ output: 'output.txt' });
      expect(result.resolved[0].entry).toMatchObject({
        catalogue: 'owner/catalogue',
        section: 'Main',
        workflow: 'producer',
        repo: 'owner/producer'
      });
    });

    it('rejects unknown entries', () => {
      writeConfig('producer.yaml', 'outputs:\n  output: output.txt\n');
      const definition = baseDefinition();
      definition.steps[1].workflow = 'missing';
      const result = validatePipelineDefinition(definition, catalogue());
      expect(result.error).toContain('unknown workflow');
    });

    it('rejects ambiguous entries without a section', () => {
      writeConfig('producer.yaml', 'outputs:\n  output: output.txt\n');
      const cat = catalogue({
        sections: [
          {
            name: 'Other',
            workflows: [{ name: 'producer', repo: 'owner/producer2', version: 'v1' }]
          }
        ]
      });
      const result = validatePipelineDefinition(baseDefinition(), cat);
      expect(result.error).toContain('ambiguous');
    });

    it('rejects unknown output names', () => {
      writeConfig('producer.yaml', 'outputs:\n  output: output.txt\n');
      const definition = baseDefinition();
      definition.steps[1].inputs = { input_file: 'first:missing' };
      const result = validatePipelineDefinition(definition, catalogue());
      expect(result.error).toContain('unknown output');
    });

    it('rejects cycles and unknown dependencies', () => {
      writeConfig('producer.yaml', 'outputs:\n  output: output.txt\n');
      const definition = baseDefinition();
      definition.steps[0].needs = ['second'];
      expect(validatePipelineDefinition(definition, catalogue()).error).toContain('cycle');

      definition.steps[0].needs = ['nope'];
      expect(validatePipelineDefinition(definition, catalogue()).error).toContain('unknown step');
    });

    it('rejects duplicate ids and invalid checkpoint values', () => {
      writeConfig('producer.yaml', 'outputs:\n  output: output.txt\n');
      const duplicate = baseDefinition();
      duplicate.steps[1].id = 'first';
      expect(validatePipelineDefinition(duplicate, catalogue()).error).toContain('duplicate');

      const invalid = baseDefinition();
      invalid.checkpoint = 'sometimes';
      expect(validatePipelineDefinition(invalid, catalogue()).error).toContain('checkpoint');
    });

    it('rejects unsafe declared output paths', () => {
      writeConfig('producer.yaml', 'outputs:\n  output: ../../escape.txt\n');
      const definition = baseDefinition();
      definition.steps[1].inputs = { input_file: 'first:output' };
      const result = validatePipelineDefinition(definition, catalogue());
      expect(result.error).toContain('unknown output');
    });
  });

  describe('runtime resolution', () => {
    const run = () => {
      const groupDir = path.join(tmpDir, 'output', 'pipeline', 'run');
      return {
        groupDir,
        steps: [
          {
            id: 'first',
            outputsDir: path.join(groupDir, 'first'),
            instancePath: path.join(tmpDir, 'config', 'instances', 'first'),
            outputs: { tree: 'results/tree.nwk', dir: 'results' },
            inputBindings: {},
            definition: undefined
          },
          {
            id: 'second',
            outputsDir: path.join(groupDir, 'second'),
            instancePath: path.join(tmpDir, 'config', 'instances', 'second'),
            outputs: {},
            inputBindings: {},
            definition: undefined
          }
        ],
        definition: {
          name: 'chain',
          steps: [
            { id: 'first', workflow: 'producer' },
            {
              id: 'second',
              workflow: 'consumer',
              inputs: {
                tree: 'first:tree',
                dir: 'first:$outdir',
                instance: 'first:$instance',
                group: '$group'
              }
            }
          ]
        }
      };
    };

    it('resolves named outputs, folders and reserved references', () => {
      const value = run();
      const firstDir = path.join(value.groupDir, 'first');
      expect(resolvePipelineInputs(value, 'second')).toEqual({
        tree: path.join(firstDir, 'results', 'tree.nwk'),
        dir: firstDir,
        instance: path.join(tmpDir, 'config', 'instances', 'first'),
        group: value.groupDir
      });
    });

    it('throws for unknown stages and outputs', () => {
      const value = run();
      expect(() => resolvePipelineInputRef(value, 'missing:tree')).toThrow('Unknown pipeline step');
      expect(() => resolvePipelineInputRef(value, 'first:nope')).toThrow('does not declare output');
    });

    it('checks output existence', () => {
      const file = path.join(tmpDir, 'exists.txt');
      fs.writeFileSync(file, 'x');
      expect(outputExists(file)).toBe(true);
      expect(outputExists(path.join(tmpDir, 'missing.txt'))).toBe(false);
    });
  });
});
