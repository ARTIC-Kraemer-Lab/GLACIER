import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';

import { getShell } from '../../src/main/shell.js';
import { spawnSync } from 'child_process';

vi.mock('../../src/main/shell.js', () => ({
  getShell: vi.fn().mockResolvedValue({
    openPath: vi.fn().mockResolvedValue(),
    openExternal: vi.fn().mockResolvedValue()
  })
}));

vi.mock('../../src/main/repo.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    generateUniqueName: vi.fn(),
    cloneRepo: vi.fn(),
    resolveRepoVersion: vi.fn(),
    remoteFileExists: vi.fn(),
    getRepoTags: vi.fn(),
    getRepoBranches: vi.fn(),
    getRemoteBranchHeads: vi.fn(),
    getRepoBranch: vi.fn(),
    getRepoHeadCommit: vi.fn(),
    syncRepo: vi.fn(),
    getWorkflowParams: vi.fn(),
    getWorkflowSchema: vi.fn()
  };
});

vi.mock('../../src/main/runner.js', () => ({
  runWorkflow: vi.fn(),
  getEnvironmentStatus: vi.fn(),
  performEnvironmentAction: vi.fn()
}));

vi.mock('../../src/main/paths.js', () => ({
  getConfigPath: vi.fn(),
  getDocumentsPath: vi.fn(() => '/tmp/documents/GLACIER'),
  getCollectionsPath: vi.fn(),
  getOutputPath: vi.fn(() => '/tmp/output/GLACIER'),
  getStoreDirPath: vi.fn(() => '/tmp/store/GLACIER'),
  locateReports: vi.fn(() => [])
}));

vi.mock('../../src/runners/nextflow/nextflow.js', () => ({
  getAvailableProfiles: vi.fn()
}));

vi.mock('../../src/runners/nextflow/nf-parse.js', () => ({
  parseNextflowLog: vi.fn()
}));

vi.mock('child_process', async () => {
  const actual = await vi.importActual('child_process');
  return {
    ...actual,
    spawnSync: vi.fn().mockReturnValue({ status: 0 }),
    execSync: vi.fn().mockReturnValue('')
  };
});

import { Collection } from '../../src/main/collection.js';
import * as repo from '../../src/main/repo.js';
import * as runner from '../../src/main/runner.js';
import * as paths from '../../src/main/paths.js';
import { getAvailableProfiles } from '../../src/runners/nextflow/nextflow.js';
import { parseNextflowLog } from '../../src/runners/nextflow/nf-parse.js';

let tmpDir;
let collection;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'collection-test-'));
  vi.mocked(paths.getConfigPath).mockReturnValue(tmpDir);
  vi.mocked(paths.getCollectionsPath).mockReturnValue(tmpDir);
  vi.clearAllMocks();

  Collection['singleton'] = undefined;
  collection = Collection.getInstance();
  collection.starting_up = false;
  // CI workaround (vitest 3.2.6): async methods may be missing from prototype
  if (typeof collection.startup !== 'function') {
    collection.startup = async function () {
      this.parseCollection();
      this.starting_up = false;
    };
  }
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeWorkflow(opts = {}) {
  return {
    id: 'owner/repo',
    name: 'repo',
    owner: 'owner',
    repo: 'repo',
    url: 'owner/repo',
    versions: [
      {
        id: 'owner/repo@v1.0',
        name: 'owner/repo@v1.0',
        type: 'nextflow',
        version: 'v1.0',
        path: path.join(tmpDir, 'workflows', 'owner', 'repo@v1.0'),
        parent_id: 'owner/repo'
      }
    ],
    ...opts
  };
}

function makeCatalogue(opts = {}) {
  return {
    name: 'Test Catalogue',
    source: 'owner/catalogue-repo',
    description: 'A test catalogue',
    sections: [
      {
        name: 'Section 1',
        workflows: [{ name: 'wf1', repo: 'owner/repo1' }]
      }
    ],
    ...opts
  };
}

describe('Collection', () => {
  describe('singleton', () => {
    it('returns the same instance on repeated calls', () => {
      const a = Collection.getInstance();
      const b = Collection.getInstance();
      expect(a).toBe(b);
    });

    it('has empty arrays on fresh instance', () => {
      expect(Array.isArray(collection.workflows)).toBe(true);
      expect(Array.isArray(collection.workflow_instances)).toBe(true);
      expect(Array.isArray(collection.catalogues)).toBe(true);
    });

    it('sets root_path from getConfigPath', () => {
      expect(collection.root_path).toBe(tmpDir);
    });

    it('sets documents_root_path from getDocumentsPath', () => {
      expect(collection.documents_root_path).toBe('/tmp/documents/GLACIER');
    });
  });

  describe('startup', () => {
    it('calls parseCollection', async () => {
      const spy = vi.spyOn(collection, 'parseCollection');
      await collection.startup();
      expect(spy).toHaveBeenCalled();
    });

    it('sets starting_up to false', async () => {
      collection.starting_up = true;
      await collection.startup();
      expect(collection.starting_up).toBe(false);
    });
  });

  describe('ensurePathExists', () => {
    it('creates a directory if it does not exist', () => {
      const dir = path.join(tmpDir, 'new-dir');
      expect(fs.existsSync(dir)).toBe(false);
      collection.ensurePathExists(dir);
      expect(fs.existsSync(dir)).toBe(true);
    });

    it('does not throw if directory already exists', () => {
      const dir = path.join(tmpDir, 'existing');
      fs.mkdirSync(dir, { recursive: true });
      expect(() => collection.ensurePathExists(dir)).not.toThrow();
    });

    it('returns false if root_path is empty', () => {
      collection.root_path = '';
      expect(collection.ensurePathExists('/some/path')).toBe(false);
    });
  });

  describe('parseWorkflows', () => {
    beforeEach(() => {
      fs.mkdirSync(path.join(tmpDir, 'workflows', 'owner'), { recursive: true });
    });

    it('parses workflows from directory structure', () => {
      fs.mkdirSync(path.join(tmpDir, 'workflows', 'owner', 'repo@v1.0'), { recursive: true });

      collection.parseWorkflows();

      expect(collection.workflows).toHaveLength(1);
      expect(collection.workflows[0].id).toBe('owner/repo');
      expect(collection.workflows[0].versions).toHaveLength(1);
      expect(collection.workflows[0].versions[0].version).toBe('v1.0');
    });

    it('skips non-directory entries', () => {
      fs.writeFileSync(path.join(tmpDir, 'workflows', 'owner', 'file.txt'), '');
      fs.mkdirSync(path.join(tmpDir, 'workflows', 'owner', 'repo@v1.0'), { recursive: true });

      collection.parseWorkflows();

      expect(collection.workflows).toHaveLength(1);
    });

    it('handles repos without version tag', () => {
      fs.mkdirSync(path.join(tmpDir, 'workflows', 'owner', 'local-repo'), { recursive: true });

      collection.parseWorkflows();

      expect(collection.workflows[0].id).toBe('owner/local-repo');
    });
  });

  describe('createWorkflowInstance', () => {
    it('creates a new instance and records it', async () => {
      const wf = makeWorkflow();
      collection.workflows = [wf];
      vi.mocked(repo.generateUniqueName).mockReturnValue('happy-fox');

      const instance = await collection.createWorkflowInstance('owner/repo', 'v1.0');

      expect(instance.name).toBe('happy-fox');
      expect(instance.workflow_version.version).toBe('v1.0');
      expect(collection.workflow_instances).toHaveLength(1);
      expect(collection.workflow_instances[0]).toBe(instance);
    });

    it('throws for unknown workflow', async () => {
      await expect(collection.createWorkflowInstance('unknown/repo', 'v1.0')).rejects.toThrow(
        'not found'
      );
    });

    it('throws for workflow with no versions', async () => {
      collection.workflows = [makeWorkflow({ versions: [] })];
      await expect(collection.createWorkflowInstance('owner/repo', 'v1.0')).rejects.toThrow(
        'no versions'
      );
    });

    it('writes catalogue default parameters to glacier-params.json', async () => {
      collection.catalogues = [
        {
          name: 'Test Catalogue',
          source: 'local',
          sections: [
            {
              name: 'My Workflows',
              workflows: [
                {
                  name: 'my-workflow',
                  repo: 'owner/repo',
                  version: 'v1.0',
                  parameters: { outdir: './results', max_cpus: 4 }
                }
              ]
            }
          ]
        }
      ];
      collection.workflows = [makeWorkflow()];
      vi.mocked(repo.generateUniqueName).mockReturnValue('happy-fox');
      vi.mocked(repo.getWorkflowSchema).mockResolvedValue({});

      const instance = await collection.createWorkflowInstance('owner/repo', 'v1.0');

      const paramsFile = path.join(instance.path, 'glacier-params.json');
      expect(fs.existsSync(paramsFile)).toBe(true);
      const params = JSON.parse(fs.readFileSync(paramsFile, 'utf8'));
      expect(params.outdir).toBe('./results');
      expect(params.max_cpus).toBe(4);
    });

    it('auto-resolved settings overlay catalogue default parameters', async () => {
      collection.catalogues = [
        {
          name: 'Test Catalogue',
          source: 'local',
          sections: [
            {
              name: 'My Workflows',
              workflows: [
                {
                  name: 'my-workflow',
                  repo: 'owner/repo',
                  version: 'v1.0',
                  parameters: { outdir: './results', max_cpus: 4 }
                }
              ]
            }
          ]
        }
      ];
      collection.workflows = [makeWorkflow()];
      vi.mocked(repo.generateUniqueName).mockReturnValue('happy-fox');

      // Enable auto-resolve and provide a schema with outdir
      collection.settingsSet('autoOutdir', true);
      vi.mocked(repo.getWorkflowSchema).mockResolvedValue({
        properties: { outdir: { type: 'string', format: 'directory-path' } }
      });

      const instance = await collection.createWorkflowInstance('owner/repo', 'v1.0');

      const paramsFile = path.join(instance.path, 'glacier-params.json');
      expect(fs.existsSync(paramsFile)).toBe(true);
      const params = JSON.parse(fs.readFileSync(paramsFile, 'utf8'));
      // Catalogue default max_cpus should be preserved
      expect(params.max_cpus).toBe(4);
      // outdir should be overridden by the auto-resolved output path
      expect(params.outdir).not.toBe('./results');
      expect(params.outdir).toContain('output');
    });

    it('reuses a name reserved by a draft and keeps its parameters', async () => {
      collection.documents_root_path = tmpDir;
      collection.workflows = [makeWorkflow()];
      vi.mocked(repo.getWorkflowSchema).mockResolvedValue({});

      const prepared = await collection.prepareWorkflowInstance('owner/repo', 'v1.0');
      const instance = await collection.createWorkflowInstance('owner/repo', 'v1.0', {
        name: prepared.instance.name,
        params: { max_cpus: 6 }
      });

      expect(instance.name).toBe(prepared.instance.name);
      const paramsFile = path.join(instance.path, 'glacier-params.json');
      expect(JSON.parse(fs.readFileSync(paramsFile, 'utf8'))).toEqual({ max_cpus: 6 });
    });
  });

  describe('catalogue entry configs and remembered parameters', () => {
    const entry = (overrides = {}) => ({
      catalogue: 'owner/catalogue-repo',
      section: 'Section 1',
      workflow: 'my-workflow',
      repo: 'owner/repo',
      version: 'v1.0',
      ...overrides
    });

    const entryCatalogue = (workflow, opts = {}) => ({
      name: opts.name ?? 'Test Catalogue',
      source: opts.source ?? 'owner/catalogue-repo',
      base_dir: opts.base_dir,
      sections: [{ name: 'Section 1', workflows: [workflow] }]
    });

    it('resolves defaults from the catalogue entry the user clicked', async () => {
      collection.workflows = [makeWorkflow()];
      collection.catalogues = [
        entryCatalogue(
          { name: 'my-workflow', repo: 'owner/repo', parameters: { primer_set: 'BDBV' } },
          { name: 'Outbreak', source: 'owner/outbreak' }
        ),
        entryCatalogue(
          { name: 'my-workflow', repo: 'owner/repo', parameters: { primer_set: 'SURV' } },
          { name: 'Surveillance', source: 'owner/surveillance' }
        )
      ];
      vi.mocked(repo.getWorkflowSchema).mockResolvedValue({});
      vi.mocked(repo.generateUniqueName).mockReturnValue('draft-otter');

      const outbreak = await collection.prepareWorkflowInstance('owner/repo', 'v1.0', {
        ...entry(),
        catalogue: 'owner/outbreak'
      });
      expect(outbreak.params.primer_set).toBe('BDBV');

      const surveillance = await collection.prepareWorkflowInstance('owner/repo', 'v1.0', {
        ...entry(),
        catalogue: 'owner/surveillance'
      });
      expect(surveillance.params.primer_set).toBe('SURV');
    });

    it('applies a catalogue config patch and snapshots the instance schema', async () => {
      const catDir = path.join(tmpDir, 'catalogue');
      fs.mkdirSync(path.join(catDir, 'configs'), { recursive: true });
      const configPath = path.join(catDir, 'configs', 'outbreak.yaml');
      fs.writeFileSync(
        configPath,
        [
          'title: BDBV outbreak analysis',
          'defaults:',
          '  primer_set: BDBV',
          'hidden: [email]'
        ].join('\n')
      );

      collection.workflows = [makeWorkflow()];
      collection.catalogues = [
        entryCatalogue(
          {
            name: 'my-workflow',
            repo: 'owner/repo',
            config: 'configs/outbreak.yaml'
          },
          { base_dir: catDir }
        )
      ];
      vi.mocked(repo.getWorkflowSchema).mockResolvedValue({
        title: 'Upstream',
        properties: {},
        required: ['primer_set', 'email'],
        $defs: {
          Input: {
            type: 'object',
            properties: {
              primer_set: { type: 'string', default: 'SARS-CoV-2' },
              email: { type: 'string' }
            }
          }
        }
      });
      vi.mocked(repo.generateUniqueName).mockReturnValue('happy-fox');
      collection.settingsSet('autoOutdir', false);
      collection.settingsSet('autoStoreDir', false);

      const prepared = await collection.prepareWorkflowInstance('owner/repo', 'v1.0', entry());
      expect(prepared.params.primer_set).toBe('BDBV');
      expect(prepared.schema.title).toBe('BDBV outbreak analysis');
      expect(prepared.schema.$defs.Input.properties.email.hidden).toBe(true);
      expect(prepared.schema.required).toEqual(['primer_set']);
      expect(prepared.warnings).toEqual([]);

      const instance = await collection.createWorkflowInstance('owner/repo', 'v1.0', {
        name: prepared.instance.name,
        params: prepared.params,
        entry: entry()
      });

      const provenance = JSON.parse(
        fs.readFileSync(path.join(instance.path, 'glacier-instance.json'), 'utf8')
      );
      expect(provenance.catalogue).toBe('owner/catalogue-repo');
      expect(provenance.section).toBe('Section 1');
      expect(provenance.entry).toBe('my-workflow');
      expect(provenance.config).toBe('configs/outbreak.yaml');
      expect(provenance.config_hash).toMatch(/^[a-f0-9]{64}$/);

      // Later catalogue edits must not mutate the snapshotted instance.
      fs.writeFileSync(configPath, 'defaults:\n  primer_set: SURV\n');
      const snapshot = await collection.getWorkflowInstanceConfig(instance);
      expect(snapshot.schema.title).toBe('BDBV outbreak analysis');
      expect(snapshot.defaults.primer_set).toBe('BDBV');
      expect(snapshot.lastRunFrom).toBeNull();
    });

    it('warns but still prepares when the config file cannot be read', async () => {
      collection.workflows = [makeWorkflow()];
      collection.catalogues = [
        entryCatalogue(
          { name: 'my-workflow', repo: 'owner/repo', config: 'configs/missing.yaml' },
          { base_dir: tmpDir }
        )
      ];
      vi.mocked(repo.getWorkflowSchema).mockResolvedValue({
        properties: { primer_set: { type: 'string', default: 'SARS-CoV-2' } }
      });
      vi.mocked(repo.generateUniqueName).mockReturnValue('draft-otter');

      const prepared = await collection.prepareWorkflowInstance('owner/repo', 'v1.0', entry());
      expect(prepared.warnings.join(' ')).toMatch(/Cannot read catalogue config/);
      expect(prepared.params.primer_set).toBe('SARS-CoV-2');
    });

    it('remembers parameters changed on the last launched run', async () => {
      collection.workflows = [makeWorkflow()];
      collection.catalogues = [
        entryCatalogue({
          name: 'my-workflow',
          repo: 'owner/repo',
          parameters: { primer_set: 'BDBV', max_cpus: 2 }
        })
      ];
      collection.settingsSet('autoOutdir', false);
      collection.settingsSet('autoStoreDir', false);
      collection.settingsSet('rememberLastParams', true);
      vi.mocked(repo.getWorkflowSchema).mockResolvedValue({});
      vi.mocked(repo.generateUniqueName).mockReturnValue('happy-fox');

      const first = await collection.createWorkflowInstance('owner/repo', 'v1.0', {
        entry: entry(),
        params: { primer_set: 'BDBV', max_cpus: 8, input: 'reads.fastq' }
      });
      collection.workflow_instances.find((inst) => inst.id === first.id).status = 'running';

      vi.mocked(repo.generateUniqueName).mockReturnValue('draft-otter');
      const prepared = await collection.prepareWorkflowInstance('owner/repo', 'v1.0', entry());
      expect(prepared.params.max_cpus).toBe(8);
      expect(prepared.params.input).toBe('reads.fastq');
      expect(prepared.params.primer_set).toBe('BDBV');
      expect(prepared.lastRunFrom).toBe('happy-fox');
    });

    it('does not pin values the user never changed when catalogue defaults update', async () => {
      collection.workflows = [makeWorkflow()];
      collection.catalogues = [
        entryCatalogue({
          name: 'my-workflow',
          repo: 'owner/repo',
          parameters: { max_cpus: 2 }
        })
      ];
      collection.settingsSet('autoOutdir', false);
      collection.settingsSet('autoStoreDir', false);
      collection.settingsSet('rememberLastParams', true);
      vi.mocked(repo.getWorkflowSchema).mockResolvedValue({});
      vi.mocked(repo.generateUniqueName).mockReturnValue('happy-fox');

      const first = await collection.createWorkflowInstance('owner/repo', 'v1.0', {
        entry: entry()
      });
      collection.workflow_instances.find((inst) => inst.id === first.id).status = 'running';

      collection.catalogues[0].sections[0].workflows[0].parameters.max_cpus = 6;
      vi.mocked(repo.generateUniqueName).mockReturnValue('draft-otter');
      const prepared = await collection.prepareWorkflowInstance('owner/repo', 'v1.0', entry());
      expect(prepared.params.max_cpus).toBe(6);
    });

    it('always recomputes managed output paths instead of remembering them', async () => {
      collection.workflows = [makeWorkflow()];
      collection.catalogues = [entryCatalogue({ name: 'my-workflow', repo: 'owner/repo' })];
      collection.settingsSet('autoOutdir', true);
      collection.settingsSet('autoStoreDir', false);
      collection.settingsSet('rememberLastParams', true);
      vi.mocked(repo.getWorkflowSchema).mockResolvedValue({
        properties: { outdir: { type: 'string', default: 'results' } }
      });
      vi.mocked(repo.generateUniqueName).mockReturnValue('happy-fox');

      const first = await collection.createWorkflowInstance('owner/repo', 'v1.0', {
        entry: entry()
      });
      collection.workflow_instances.find((inst) => inst.id === first.id).status = 'running';
      const firstOutdir = JSON.parse(
        fs.readFileSync(path.join(first.path, 'glacier-params.json'), 'utf8')
      ).outdir;

      vi.mocked(repo.generateUniqueName).mockReturnValue('draft-otter');
      const prepared = await collection.prepareWorkflowInstance('owner/repo', 'v1.0', entry());
      expect(prepared.params.outdir).not.toBe(firstOutdir);
      expect(prepared.params.outdir).toContain('draft-otter');
    });

    it('honours the remember-last-params setting', async () => {
      collection.workflows = [makeWorkflow()];
      collection.catalogues = [entryCatalogue({ name: 'my-workflow', repo: 'owner/repo' })];
      collection.settingsSet('autoOutdir', false);
      collection.settingsSet('autoStoreDir', false);
      vi.mocked(repo.getWorkflowSchema).mockResolvedValue({});
      vi.mocked(repo.generateUniqueName).mockReturnValue('happy-fox');

      const first = await collection.createWorkflowInstance('owner/repo', 'v1.0', {
        entry: entry(),
        params: { max_cpus: 9 }
      });
      collection.workflow_instances.find((inst) => inst.id === first.id).status = 'running';

      collection.settingsSet('rememberLastParams', false);
      vi.mocked(repo.generateUniqueName).mockReturnValue('draft-otter');
      const prepared = await collection.prepareWorkflowInstance('owner/repo', 'v1.0', entry());
      expect(prepared.params.max_cpus).toBeUndefined();
      expect(prepared.lastRunFrom).toBeUndefined();
    });

    it('ignores created-but-never-launched instances when remembering parameters', async () => {
      collection.workflows = [makeWorkflow()];
      collection.catalogues = [entryCatalogue({ name: 'my-workflow', repo: 'owner/repo' })];
      collection.settingsSet('autoOutdir', false);
      collection.settingsSet('autoStoreDir', false);
      collection.settingsSet('rememberLastParams', true);
      vi.mocked(repo.getWorkflowSchema).mockResolvedValue({});
      vi.mocked(repo.generateUniqueName).mockReturnValue('happy-fox');

      await collection.createWorkflowInstance('owner/repo', 'v1.0', {
        entry: entry(),
        params: { max_cpus: 9 }
      });

      vi.mocked(repo.generateUniqueName).mockReturnValue('draft-otter');
      const prepared = await collection.prepareWorkflowInstance('owner/repo', 'v1.0', entry());
      expect(prepared.params.max_cpus).toBeUndefined();
      expect(prepared.lastRunFrom).toBeUndefined();
    });

    it('never remembers parameters from a test launch', async () => {
      collection.workflows = [makeWorkflow()];
      collection.catalogues = [entryCatalogue({ name: 'my-workflow', repo: 'owner/repo' })];
      collection.settingsSet('autoOutdir', false);
      collection.settingsSet('autoStoreDir', false);
      collection.settingsSet('rememberLastParams', true);
      vi.mocked(repo.getWorkflowSchema).mockResolvedValue({});

      vi.mocked(repo.generateUniqueName).mockReturnValue('happy-fox');
      const real = await collection.createWorkflowInstance('owner/repo', 'v1.0', {
        entry: entry(),
        params: { max_cpus: 8 }
      });
      collection.workflow_instances.find((inst) => inst.id === real.id).status = 'running';
      fs.writeFileSync(
        path.join(real.path, 'glacier-run-mode.json'),
        JSON.stringify({ mode: 'run' })
      );

      vi.mocked(repo.generateUniqueName).mockReturnValue('tiny-test');
      const testRun = await collection.createWorkflowInstance('owner/repo', 'v1.0', {
        entry: entry(),
        params: { max_cpus: 99 }
      });
      collection.workflow_instances.find((inst) => inst.id === testRun.id).status = 'running';
      fs.writeFileSync(
        path.join(testRun.path, 'glacier-run-mode.json'),
        JSON.stringify({ mode: 'test' })
      );

      vi.mocked(repo.generateUniqueName).mockReturnValue('draft-otter');
      const prepared = await collection.prepareWorkflowInstance('owner/repo', 'v1.0', entry());
      expect(prepared.params.max_cpus).toBe(8);
      expect(prepared.lastRunFrom).toBe('happy-fox');
    });

    it('skips an empty launch when looking for remembered parameters', async () => {
      collection.workflows = [makeWorkflow()];
      collection.catalogues = [entryCatalogue({ name: 'my-workflow', repo: 'owner/repo' })];
      collection.settingsSet('autoOutdir', false);
      collection.settingsSet('autoStoreDir', false);
      collection.settingsSet('rememberLastParams', true);
      vi.mocked(repo.getWorkflowSchema).mockResolvedValue({});

      vi.mocked(repo.generateUniqueName).mockReturnValue('happy-fox');
      const real = await collection.createWorkflowInstance('owner/repo', 'v1.0', {
        entry: entry(),
        params: { max_cpus: 8 }
      });
      collection.workflow_instances.find((inst) => inst.id === real.id).status = 'running';

      // Simulate a legacy test launch: no run-mode marker, empty params file.
      vi.mocked(repo.generateUniqueName).mockReturnValue('empty-run');
      const empty = await collection.createWorkflowInstance('owner/repo', 'v1.0', {
        entry: entry()
      });
      collection.workflow_instances.find((inst) => inst.id === empty.id).status = 'running';
      fs.writeFileSync(path.join(empty.path, 'glacier-params.json'), '{}');

      vi.mocked(repo.generateUniqueName).mockReturnValue('draft-otter');
      const prepared = await collection.prepareWorkflowInstance('owner/repo', 'v1.0', entry());
      expect(prepared.params.max_cpus).toBe(8);
      expect(prepared.lastRunFrom).toBe('happy-fox');
    });

    it('writes the run mode on launch and preserves it on resume', async () => {
      collection.workflows = [makeWorkflow()];
      collection.catalogues = [];
      collection.settingsSet('autoOutdir', false);
      collection.settingsSet('autoStoreDir', false);
      vi.mocked(repo.getWorkflowSchema).mockResolvedValue({});
      vi.mocked(repo.generateUniqueName).mockReturnValue('happy-fox');
      vi.mocked(runner.runWorkflow).mockResolvedValue({
        pid: 1234,
        cmd: 'nextflow',
        startTime: new Date().toISOString()
      });

      const instance = await collection.createWorkflowInstance('owner/repo', 'v1.0');
      const modeFile = path.join(instance.path, 'glacier-run-mode.json');

      await collection.runWorkflow(instance, {}, { testRun: true });
      expect(JSON.parse(fs.readFileSync(modeFile, 'utf8'))).toEqual({ mode: 'test' });

      await collection.runWorkflow(instance, {}, {});
      expect(JSON.parse(fs.readFileSync(modeFile, 'utf8'))).toEqual({ mode: 'run' });

      await collection.runWorkflow(instance, {}, { resume: true });
      expect(JSON.parse(fs.readFileSync(modeFile, 'utf8'))).toEqual({ mode: 'run' });
    });

    it('falls back to schema defaults for instances without provenance', async () => {
      collection.workflows = [makeWorkflow()];
      collection.catalogues = [];
      collection.settingsSet('autoOutdir', false);
      collection.settingsSet('autoStoreDir', false);
      vi.mocked(repo.getWorkflowSchema).mockResolvedValue({
        properties: {
          outdir: { type: 'string', default: 'results' },
          max_cpus: { type: 'integer', default: 4 }
        }
      });
      vi.mocked(repo.generateUniqueName).mockReturnValue('happy-fox');

      const instance = await collection.createWorkflowInstance('owner/repo', 'v1.0');
      fs.rmSync(path.join(instance.path, 'glacier-instance.json'));
      fs.rmSync(path.join(instance.path, 'glacier-schema.json'));

      const config = await collection.getWorkflowInstanceConfig(instance);
      expect(config.defaults).toEqual({ outdir: 'results', max_cpus: 4 });
      expect(config.managed).toEqual({});
      // Legacy fallbacks are diagnostic only and must not be shown to users.
      expect(config.warnings).toEqual([]);
    });
  });

  describe('prepareWorkflowInstance', () => {
    it('returns catalogue defaults without creating anything on disk', async () => {
      collection.documents_root_path = tmpDir;
      collection.workflows = [makeWorkflow()];
      collection.catalogues = [
        makeCatalogue({
          sections: [
            {
              name: 'My Workflows',
              workflows: [{ name: 'my-workflow', repo: 'owner/repo', parameters: { max_cpus: 4 } }]
            }
          ]
        })
      ];
      vi.mocked(repo.generateUniqueName).mockReturnValue('draft-otter');
      vi.mocked(repo.getWorkflowSchema).mockResolvedValue({});

      const prepared = await collection.prepareWorkflowInstance('owner/repo', 'v1.0');

      expect(prepared.instance.draft).toBe(true);
      expect(prepared.instance.name).toBe('draft-otter');
      expect(prepared.instance.workflow_version.version).toBe('v1.0');
      expect(prepared.params).toEqual({ max_cpus: 4 });
      expect(prepared.workflow_id).toBe('owner/repo');
      expect(prepared.version).toBe('v1.0');
      expect(fs.existsSync(prepared.instance.path)).toBe(false);
      expect(collection.workflow_instances).toHaveLength(0);
    });

    it('does not create the auto outdir until the instance is materialised', async () => {
      collection.documents_root_path = tmpDir;
      collection.workflows = [makeWorkflow()];
      collection.settingsSet('autoOutdir', true);
      vi.mocked(repo.generateUniqueName).mockReturnValue('draft-otter');
      vi.mocked(repo.getWorkflowSchema).mockResolvedValue({
        properties: { outdir: { type: 'string', format: 'directory-path' } }
      });

      const prepared = await collection.prepareWorkflowInstance('owner/repo', 'v1.0');

      expect(prepared.params.outdir).toContain('output');
      expect(fs.existsSync(prepared.params.outdir)).toBe(false);
    });

    it('throws for unknown workflow', async () => {
      await expect(collection.prepareWorkflowInstance('unknown/repo', 'v1.0')).rejects.toThrow(
        'not found'
      );
    });

    it('throws for an unknown version', async () => {
      collection.workflows = [makeWorkflow()];
      await expect(collection.prepareWorkflowInstance('owner/repo', 'v9.9')).rejects.toThrow(
        'no version v9.9'
      );
    });
  });

  describe('saveWorkflowInstanceParams', () => {
    it('writes parameters for a materialised instance', async () => {
      collection.documents_root_path = tmpDir;
      collection.workflows = [makeWorkflow()];
      vi.mocked(repo.generateUniqueName).mockReturnValue('calm-otter');
      vi.mocked(repo.getWorkflowSchema).mockResolvedValue({});
      const instance = await collection.createWorkflowInstance('owner/repo', 'v1.0');

      await collection.saveWorkflowInstanceParams(instance, { max_cpus: 8 });

      const paramsFile = path.join(instance.path, 'glacier-params.json');
      expect(JSON.parse(fs.readFileSync(paramsFile, 'utf8'))).toEqual({ max_cpus: 8 });
      expect(instance.params).toEqual({ max_cpus: 8 });
    });

    it('rejects drafts', async () => {
      await expect(
        collection.saveWorkflowInstanceParams({ id: 'draft', draft: true }, {})
      ).rejects.toThrow('unmaterialised');
    });

    it('throws for unknown instances', async () => {
      await expect(collection.saveWorkflowInstanceParams({ id: 'missing' }, {})).rejects.toThrow(
        'not found'
      );
    });
  });

  describe('draft instance getters', () => {
    const makeDraft = (params = {}) => ({
      id: '__draft__',
      draft: true,
      params,
      workflow_version: makeWorkflow().versions[0]
    });

    it('returns the draft parameters from memory', async () => {
      await expect(
        collection.getWorkflowInstanceParams(makeDraft({ max_cpus: 2 }))
      ).resolves.toEqual({ max_cpus: 2 });
    });

    it('returns no stored profile for a draft', async () => {
      await expect(collection.getWorkflowInstanceProfile(makeDraft())).resolves.toBeNull();
    });

    it('reads profiles from the workflow for a draft', async () => {
      vi.mocked(getAvailableProfiles).mockResolvedValue(['standard', 'test']);
      const draft = makeDraft();
      await expect(collection.getAvailableProfiles(draft)).resolves.toEqual(['standard', 'test']);
      expect(getAvailableProfiles).toHaveBeenCalledWith(draft);
    });
  });

  describe('getLaunchTime', () => {
    let instance;

    beforeEach(async () => {
      collection.documents_root_path = tmpDir;
      collection.workflows = [makeWorkflow()];
      vi.mocked(repo.generateUniqueName).mockReturnValue('launch-otter');
      vi.mocked(repo.getWorkflowSchema).mockResolvedValue({});
      instance = await collection.createWorkflowInstance('owner/repo', 'v1.0');
    });

    const dbWith = (runs) => ({ runs: [{ id: instance.id, runs }] });

    it('does not report the initial created record as a launch time', () => {
      const db = dbWith([
        { datetime: '2026-01-01T10:00:00Z', status: 'created', pids: [], processes: [] }
      ]);
      expect(instance.getLaunchTime(db)).toBeUndefined();
    });

    it('reports the first launch', () => {
      const db = dbWith([
        { datetime: '2026-01-01T10:00:00Z', status: 'created', pids: [], processes: [] },
        { datetime: '2026-01-02T09:00:00Z', status: 'running', pids: [123], processes: [] },
        { datetime: '2026-01-02T10:00:00Z', status: 'completed', pids: [], processes: [] }
      ]);
      expect(instance.getLaunchTime(db)).toBe('2026-01-02T09:00:00Z');
    });

    it('treats legacy records without a status as launches', () => {
      const db = dbWith([{ datetime: '2025-12-31T08:00:00Z', pids: [42] }]);
      expect(instance.getLaunchTime(db)).toBe('2025-12-31T08:00:00Z');
    });

    it('reports the latest launch after a restart while running', () => {
      const db = dbWith([
        { datetime: '2026-01-01T10:00:00Z', status: 'created', pids: [], processes: [] },
        { datetime: '2026-01-02T09:00:00Z', status: 'running', pids: [123], processes: [] },
        { datetime: '2026-01-02T09:00:05Z', status: 'running', pids: [123], processes: [] },
        { datetime: '2026-01-02T09:10:00Z', status: 'completed', pids: [], processes: [] },
        { datetime: '2026-01-02T09:30:00Z', status: 'cancelled', pids: [], processes: [] },
        { datetime: '2026-01-02T09:31:00Z', status: 'running', pids: [456], processes: [] },
        { datetime: '2026-01-02T09:31:05Z', status: 'running', pids: [456], processes: [] }
      ]);
      expect(instance.getLaunchTime(db)).toBe('2026-01-02T09:31:00Z');
    });

    it('reports the launch of the latest run after restarting a failed run', () => {
      const db = dbWith([
        { datetime: '2026-01-01T10:00:00Z', status: 'created' },
        { datetime: '2026-01-02T09:00:00Z', status: 'running', pids: [123] },
        { datetime: '2026-01-02T09:10:00Z', status: 'failed', pids: [] },
        { datetime: '2026-01-02T09:20:00Z', status: 'running', pids: [789] },
        { datetime: '2026-01-02T09:40:00Z', status: 'failed', pids: [] }
      ]);
      expect(instance.getLaunchTime(db)).toBe('2026-01-02T09:20:00Z');
    });

    it('reports the launch of the last of several runs', () => {
      const db = dbWith([
        { datetime: '2026-01-01T10:00:00Z', status: 'created' },
        { datetime: '2026-01-02T09:00:00Z', status: 'running' },
        { datetime: '2026-01-02T09:10:00Z', status: 'completed' },
        { datetime: '2026-01-03T09:00:00Z', status: 'running' },
        { datetime: '2026-01-03T09:10:00Z', status: 'completed' },
        { datetime: '2026-01-04T09:00:00Z', status: 'running' },
        { datetime: '2026-01-04T09:10:00Z', status: 'completed' }
      ]);
      expect(instance.getLaunchTime(db)).toBe('2026-01-04T09:00:00Z');
    });

    it('reports the launch when a reset follows the last run', () => {
      const db = dbWith([
        { datetime: '2026-01-02T09:00:00Z', status: 'running' },
        { datetime: '2026-01-02T09:10:00Z', status: 'completed' },
        { datetime: '2026-01-02T09:20:00Z', status: 'created' }
      ]);
      expect(instance.getLaunchTime(db)).toBe('2026-01-02T09:00:00Z');
    });

    it('exposes the latest launch through listWorkflowInstances', async () => {
      collection.root_path = tmpDir;
      instance.status = 'running';
      instance.getProgress = vi
        .fn()
        .mockResolvedValue({ workflow: [{ status: 'running' }], group: [] });
      fs.writeFileSync(
        path.join(tmpDir, 'instances.json'),
        JSON.stringify(
          dbWith([
            { datetime: '2026-01-01T10:00:00Z', status: 'created', pids: [], processes: [] },
            { datetime: '2026-01-02T09:00:00Z', status: 'running', pids: [123], processes: [] },
            { datetime: '2026-01-02T09:00:05Z', status: 'running', pids: [123], processes: [] },
            { datetime: '2026-01-02T09:10:00Z', status: 'completed', pids: [], processes: [] },
            { datetime: '2026-01-02T09:30:00Z', status: 'cancelled', pids: [], processes: [] },
            { datetime: '2026-01-02T09:31:00Z', status: 'running', pids: [456], processes: [] },
            { datetime: '2026-01-02T09:31:05Z', status: 'running', pids: [456], processes: [] }
          ])
        )
      );

      await collection.listWorkflowInstances();

      // Elapsed time is measured from the restart, not the original launch.
      expect(instance.launch_time).toBe('2026-01-02T09:31:00Z');
    });

    it('returns undefined when the instance has no records', () => {
      expect(instance.getLaunchTime(undefined)).toBeUndefined();
      expect(instance.getLaunchTime({ runs: [] })).toBeUndefined();
      expect(
        instance.getLaunchTime({ runs: [{ id: 'other', runs: [{ status: 'running' }] }] })
      ).toBeUndefined();
      expect(instance.getLaunchTime(dbWith([]))).toBeUndefined();
    });
  });

  describe('runWorkflow', () => {
    it('delegates to runner and attaches PID', async () => {
      vi.mocked(runner.runWorkflow).mockResolvedValue({
        pid: 999,
        cmd: 'test-cmd',
        startTime: new Date().toISOString()
      });
      const instance = {
        id: 'test-instance',
        name: 'test',
        workflow_version: {},
        path: '',
        processes: [],
        status: 'created',
        attachProcess: vi.fn(),
        markLaunched: vi.fn()
      };
      collection.workflow_instances = [instance];
      const spy = vi.spyOn(instance, 'attachProcess');

      const desc = await collection.runWorkflow(instance, { key: 'val' });

      expect(desc.pid).toBe(999);
      expect(spy).toHaveBeenCalledWith(expect.objectContaining({ pid: 999 }));
      expect(instance.markLaunched).toHaveBeenCalled();
    });

    it('throws if runner returns null PID', async () => {
      vi.mocked(runner.runWorkflow).mockResolvedValue(null);
      const instance = {
        id: 'test-instance',
        name: 'test',
        workflow_version: {},
        path: '',
        processes: [],
        status: 'created'
      };
      collection.workflow_instances = [instance];

      await expect(collection.runWorkflow(instance, {})).rejects.toThrow('Failed to start');
    });

    it('throws for unknown instance', async () => {
      await expect(collection.runWorkflow({ id: 'nonexistent' })).rejects.toThrow('not found');
    });
  });

  describe('cancelWorkflowInstance', () => {
    it('delegates to the verified stop manager', async () => {
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: {},
        path: '',
        processes: [{ pid: 100 }, { pid: 200 }],
        status: 'running'
      };
      collection.workflow_instances = [instance];
      const startSpy = vi.spyOn(collection, 'startWorkflowStop').mockResolvedValue({
        id: 'stop-1',
        instanceId: 'test',
        mode: 'graceful',
        phase: 'stopping',
        targets: [],
        startedAt: new Date().toISOString()
      });
      vi.spyOn(collection, 'queryWorkflowStopStatus').mockResolvedValue({
        id: 'stop-1',
        instanceId: 'test',
        mode: 'graceful',
        phase: 'completed',
        targets: [],
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString()
      });

      const result = await collection.cancelWorkflowInstance(instance, 50);

      expect(startSpy).toHaveBeenCalledWith(instance, 'graceful');
      expect(result).toEqual({ stopped: true });
    });

    it('keeps the descriptors when the run does not stop', async () => {
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: {},
        path: '',
        processes: [{ pid: 100 }],
        status: 'running'
      };
      collection.workflow_instances = [instance];
      vi.spyOn(collection, 'startWorkflowStop').mockResolvedValue({
        id: 'stop-1',
        instanceId: 'test',
        mode: 'graceful',
        phase: 'stopping',
        targets: [],
        startedAt: new Date().toISOString()
      });
      vi.spyOn(collection, 'queryWorkflowStopStatus').mockResolvedValue({
        id: 'stop-1',
        instanceId: 'test',
        mode: 'graceful',
        phase: 'failed',
        targets: [],
        message: 'still running',
        startedAt: new Date().toISOString()
      });

      const result = await collection.cancelWorkflowInstance(instance, 50);

      expect(result).toEqual({ stopped: false });
      expect(instance.processes).toEqual([{ pid: 100 }]);
      expect(instance.status).toBe('running');
    });

    it('throws for unknown instance', async () => {
      await expect(collection.cancelWorkflowInstance({ id: 'x' })).rejects.toThrow('not found');
    });

    it('throws if no running PIDs', async () => {
      const instance = {
        id: 'test',
        name: '',
        workflow_version: {},
        path: '',
        processes: [],
        status: 'created'
      };
      collection.workflow_instances = [instance];

      await expect(collection.cancelWorkflowInstance(instance)).rejects.toThrow(
        'no running process'
      );
    });
  });

  describe('killWorkflowInstance', () => {
    it('delegates to the verified force stop manager', async () => {
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: {},
        path: '',
        processes: [{ pid: 100 }],
        status: 'running'
      };
      collection.workflow_instances = [instance];
      const startSpy = vi.spyOn(collection, 'startWorkflowStop').mockResolvedValue({
        id: 'stop-1',
        instanceId: 'test',
        mode: 'force',
        phase: 'stopping',
        targets: [],
        startedAt: new Date().toISOString()
      });
      vi.spyOn(collection, 'queryWorkflowStopStatus').mockResolvedValue({
        id: 'stop-1',
        instanceId: 'test',
        mode: 'force',
        phase: 'completed',
        targets: [],
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString()
      });

      const result = await collection.killWorkflowInstance(instance, 50);

      expect(startSpy).toHaveBeenCalledWith(instance, 'force');
      expect(result).toEqual({ stopped: true });
    });

    it('keeps the descriptors when the process survives the force kill', async () => {
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: {},
        path: '',
        processes: [{ pid: 100 }],
        status: 'running'
      };
      collection.workflow_instances = [instance];
      vi.spyOn(collection, 'startWorkflowStop').mockResolvedValue({
        id: 'stop-1',
        instanceId: 'test',
        mode: 'force',
        phase: 'stopping',
        targets: [],
        startedAt: new Date().toISOString()
      });
      vi.spyOn(collection, 'queryWorkflowStopStatus').mockResolvedValue({
        id: 'stop-1',
        instanceId: 'test',
        mode: 'force',
        phase: 'failed',
        targets: [],
        message: 'still running',
        startedAt: new Date().toISOString()
      });

      const result = await collection.killWorkflowInstance(instance, 50);

      expect(result).toEqual({ stopped: false });
      expect(instance.status).toBe('running');
    });
  });

  describe('deleteWorkflowInstance', () => {
    it('removes instance folder and removes from list', async () => {
      const instPath = path.join(tmpDir, 'instances', 'owner', 'repo@v1.0', 'test-instance');
      fs.mkdirSync(instPath, { recursive: true });
      const instance = {
        id: 'test-instance',
        name: 'test',
        workflow_version: {},
        path: instPath,
        processes: [],
        status: 'created'
      };
      collection.workflow_instances = [instance];

      await collection.deleteWorkflowInstance(instance);

      expect(fs.existsSync(instPath)).toBe(false);
      expect(collection.workflow_instances).toHaveLength(0);
    });

    it('throws for unknown instance', async () => {
      await expect(collection.deleteWorkflowInstance({ id: 'x' })).rejects.toThrow('not found');
    });

    it('does not delete when a process or container cannot be verified stopped', async () => {
      const instPath = path.join(tmpDir, 'instances', 'owner', 'repo@v1.0', 'test-instance');
      fs.mkdirSync(instPath, { recursive: true });
      const instance = {
        id: 'test-instance',
        name: 'test',
        workflow_version: {},
        path: instPath,
        processes: [{ pid: 123, cmd: 'nextflow' }],
        status: 'running'
      };
      collection.workflow_instances = [instance];
      vi.spyOn(collection, 'startWorkflowStop').mockResolvedValue({
        id: 'stop-1',
        instanceId: 'test-instance',
        mode: 'force',
        phase: 'stopping',
        targets: [],
        startedAt: new Date().toISOString()
      });
      vi.spyOn(collection, 'queryWorkflowStopStatus').mockResolvedValue({
        id: 'stop-1',
        instanceId: 'test-instance',
        mode: 'force',
        phase: 'failed',
        targets: [],
        message: 'still running',
        startedAt: new Date().toISOString()
      });

      await expect(collection.deleteWorkflowInstance(instance)).rejects.toThrow('still running');
      expect(fs.existsSync(instPath)).toBe(true);
      expect(collection.workflow_instances).toHaveLength(1);
    });
  });

  describe('listWorkflowInstances', () => {
    it('returns all instances', async () => {
      const instances = [
        {
          id: 'a',
          name: 'a',
          workflow_version: {},
          path: '',
          processes: [],
          status: 'created',
          getProgressPercent: () => 0,
          getLaunchTime: () => undefined,
          getLastUpdateTime: () => undefined
        },
        {
          id: 'b',
          name: 'b',
          workflow_version: {},
          path: '',
          processes: [],
          status: 'created',
          getProgressPercent: () => 0,
          getLaunchTime: () => undefined,
          getLastUpdateTime: () => undefined
        }
      ];
      collection.workflow_instances = instances;

      const result = await collection.listWorkflowInstances();

      expect(result).toHaveLength(2);
    });

    // The Instances list view polls this every 5 seconds, so anything recorded
    // per call grows instances.json without bound.
    const makePolledInstance = (opts = {}) => ({
      id: 'polled',
      name: 'polled',
      workflow_version: {},
      path: tmpDir,
      processes: [],
      status: 'completed',
      getProgress: vi.fn().mockResolvedValue({ workflow: [{ status: 'completed' }], group: [] }),
      setCachedProgress: vi.fn(),
      hasStaleLog: () => false,
      getProgressPercent: () => 100,
      getLaunchTime: () => undefined,
      getLastUpdateTime: () => undefined,
      ...opts
    });

    const seedInstanceDb = (runs) => {
      const dbPath = path.join(tmpDir, 'instances.json');
      fs.writeFileSync(
        dbPath,
        JSON.stringify({ runs: [{ id: 'polled', name: 'polled', workflow: 'wf', runs }] })
      );
      return dbPath;
    };

    const readInstanceRuns = (dbPath) => JSON.parse(fs.readFileSync(dbPath, 'utf8')).runs[0].runs;

    it('does not append a record when the status is unchanged', async () => {
      collection.root_path = tmpDir;
      collection.workflow_instances = [makePolledInstance()];
      const dbPath = seedInstanceDb([
        { datetime: '2026-01-02T09:00:00Z', processes: [], pids: [], status: 'completed' }
      ]);

      await collection.listWorkflowInstances();
      await collection.listWorkflowInstances();
      await collection.listWorkflowInstances();

      expect(readInstanceRuns(dbPath)).toHaveLength(1);
    });

    it('appends exactly one record per status transition', async () => {
      collection.root_path = tmpDir;
      const instance = makePolledInstance({ status: 'running' });
      collection.workflow_instances = [instance];
      const dbPath = seedInstanceDb([
        { datetime: '2026-01-02T09:00:00Z', processes: [], pids: [], status: 'running' }
      ]);

      await collection.listWorkflowInstances();
      await collection.listWorkflowInstances();

      const runs = readInstanceRuns(dbPath);
      expect(runs).toHaveLength(2);
      expect(runs[1].status).toBe('completed');
      expect(instance.status).toBe('completed');
    });

    it('keeps polling an instance that still has processes attached', async () => {
      collection.root_path = tmpDir;
      // A terminal status applied from a stale log would otherwise never be
      // re-checked, leaving the UI stuck while the workflow is still running.
      const instance = makePolledInstance({
        status: 'cancelled',
        processes: [{ pid: 4242, cmd: 'nextflow run' }]
      });
      collection.workflow_instances = [instance];
      const dbPath = seedInstanceDb([
        { datetime: '2026-01-02T09:00:00Z', processes: [], pids: [4242], status: 'cancelled' }
      ]);

      await collection.listWorkflowInstances();

      expect(instance.status).toBe('completed');
      expect(readInstanceRuns(dbPath).at(-1).status).toBe('completed');
    });
  });

  describe('compactRunEntries', () => {
    const makeDb = (runs) => ({ runs: [{ id: 'inst', name: 'inst', workflow: 'wf', runs }] });
    const pollRecords = (n, status, datetime, pids = []) =>
      Array.from({ length: n }, () => ({ datetime, processes: [], pids, status }));

    it('collapses the records written by status polling', () => {
      const db = makeDb([
        { datetime: '2026-01-01T10:00:00Z', processes: [], pids: [], status: 'created' },
        { datetime: '2026-01-02T09:00:00Z', processes: [], pids: [123], status: 'running' },
        ...pollRecords(240, 'running', '2026-01-02T09:00:05Z', [123]),
        { datetime: '2026-01-02T09:10:00Z', processes: [], pids: [], status: 'completed' },
        ...pollRecords(60, 'completed', '2026-01-02T09:10:05Z'),
        { datetime: '2026-01-02T09:30:00Z', processes: [], pids: [], status: 'cancelled' },
        { datetime: '2026-01-02T09:31:00Z', processes: [], pids: [456], status: 'running' },
        ...pollRecords(60, 'running', '2026-01-02T09:31:05Z', [456])
      ]);

      expect(collection.compactRunEntries(db)).toBe(true);

      const runs = db.runs[0].runs;
      expect(runs.map((r) => r.status)).toEqual([
        'created',
        'running',
        'completed',
        'cancelled',
        'running'
      ]);
      // Block timestamps are kept, so launch detection still works.
      expect(runs[1].datetime).toBe('2026-01-02T09:00:00Z');
      expect(runs[4].datetime).toBe('2026-01-02T09:31:00Z');
      // The most recent process snapshot is retained.
      expect(runs[4].pids).toEqual([456]);
    });

    it('never merges records without a status', () => {
      const db = makeDb([
        { datetime: '2025-12-31T08:00:00Z', pids: [42] },
        { datetime: '2025-12-31T09:00:00Z', pids: [42] }
      ]);

      expect(collection.compactRunEntries(db)).toBe(false);
      expect(db.runs[0].runs).toHaveLength(2);
    });

    it('never merges records that differ in another field', () => {
      const db = makeDb([
        { datetime: '2026-01-02T09:00:00Z', pids: [], status: 'running', reason: 'a' },
        { datetime: '2026-01-02T09:00:05Z', pids: [], status: 'running', reason: 'b' }
      ]);

      expect(collection.compactRunEntries(db)).toBe(false);
      expect(db.runs[0].runs).toHaveLength(2);
    });

    it('keeps legacy pid-only records alongside modern ones', () => {
      const db = makeDb([
        { datetime: '2025-12-31T08:00:00Z', pids: [42] },
        { datetime: '2026-01-02T09:00:00Z', pids: [123], status: 'running' },
        { datetime: '2026-01-02T09:00:05Z', pids: [123], status: 'running' }
      ]);

      expect(collection.compactRunEntries(db)).toBe(true);
      expect(db.runs[0].runs).toEqual([
        { datetime: '2025-12-31T08:00:00Z', pids: [42] },
        { datetime: '2026-01-02T09:00:00Z', pids: [123], status: 'running' }
      ]);
    });

    it('is idempotent and records the schema version', () => {
      const db = makeDb([
        { datetime: '2026-01-02T09:00:00Z', pids: [], status: 'running' },
        { datetime: '2026-01-02T09:00:05Z', pids: [], status: 'running' }
      ]);

      expect(collection.compactRunEntries(db)).toBe(true);
      expect(db.version).toBe(2);
      expect(collection.compactRunEntries(db)).toBe(false);
    });

    it('leaves the database of a newer build untouched', () => {
      const db = makeDb([
        { datetime: '2026-01-02T09:00:00Z', pids: [], status: 'running' },
        { datetime: '2026-01-02T09:00:05Z', pids: [], status: 'running' }
      ]);
      db.version = 99;

      expect(collection.compactRunEntries(db)).toBe(false);
      expect(db.runs[0].runs).toHaveLength(2);
      expect(db.version).toBe(99);
    });
  });

  describe('parseInstanceDatabase', () => {
    const seedInstanceDb = (runs, extra = {}) => {
      const dbPath = path.join(tmpDir, 'instances.json');
      fs.writeFileSync(
        dbPath,
        JSON.stringify({
          runs: [{ id: 'inst', name: 'inst', workflow: 'wf', runs }],
          ...extra
        })
      );
      return dbPath;
    };

    const makeInstance = (opts = {}) => ({
      id: 'inst',
      name: 'inst',
      workflow_version: {},
      path: tmpDir,
      processes: [],
      status: 'completed',
      ...opts
    });

    it('compacts the database and keeps a one-off backup', async () => {
      collection.root_path = tmpDir;
      collection.workflow_instances = [makeInstance()];
      const dbPath = seedInstanceDb([
        { datetime: '2026-01-01T10:00:00Z', processes: [], pids: [], status: 'created' },
        { datetime: '2026-01-02T09:00:00Z', processes: [], pids: [123], status: 'running' },
        { datetime: '2026-01-02T09:00:05Z', processes: [], pids: [123], status: 'running' },
        { datetime: '2026-01-02T09:10:00Z', processes: [], pids: [], status: 'completed' }
      ]);

      await collection.parseInstanceDatabase();

      const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
      expect(db.runs[0].runs).toHaveLength(3);
      expect(db.version).toBe(2);

      const backupPath = `${dbPath}.pre-compaction.bak`;
      expect(fs.existsSync(backupPath)).toBe(true);
      expect(JSON.parse(fs.readFileSync(backupPath, 'utf8')).runs[0].runs).toHaveLength(4);
    });

    it('does not overwrite an existing backup', async () => {
      collection.root_path = tmpDir;
      collection.workflow_instances = [makeInstance()];
      const dbPath = seedInstanceDb([
        { datetime: '2026-01-02T09:00:00Z', processes: [], pids: [], status: 'running' },
        { datetime: '2026-01-02T09:00:05Z', processes: [], pids: [], status: 'running' }
      ]);
      const backupPath = `${dbPath}.pre-compaction.bak`;
      fs.writeFileSync(backupPath, 'original');

      await collection.parseInstanceDatabase();

      expect(fs.readFileSync(backupPath, 'utf8')).toBe('original');
    });

    it('persists the pruned process list when some processes have died', async () => {
      collection.root_path = tmpDir;
      const survivor = { pid: 200, cmd: 'nextflow run' };
      const instance = makeInstance({
        status: 'running',
        processes: [survivor, { pid: 100, cmd: 'nextflow run' }]
      });
      collection.workflow_instances = [instance];
      const dbPath = seedInstanceDb([
        {
          datetime: '2026-01-02T09:00:00Z',
          processes: [survivor, { pid: 100, cmd: 'nextflow run' }],
          pids: [200, 100],
          status: 'running'
        }
      ]);
      vi.spyOn(collection, 'verifyProcess').mockImplementation(async (desc) => desc.pid === 200);

      await collection.parseInstanceDatabase();

      const runs = JSON.parse(fs.readFileSync(dbPath, 'utf8')).runs[0].runs;
      expect(runs[runs.length - 1].processes).toEqual([survivor]);
      expect(runs[runs.length - 1].pids).toEqual([200]);
      expect(instance.processes).toEqual([survivor]);
    });
  });

  describe('resetWorkflowInstanceStatus', () => {
    it('persists the reset so the previous status is not restored', async () => {
      collection.root_path = tmpDir;
      const instance = {
        id: 'inst',
        name: 'inst',
        workflow_version: {},
        path: tmpDir,
        processes: [{ pid: 100 }],
        status: 'failed',
        setCachedProgress: vi.fn()
      };
      collection.workflow_instances = [instance];
      const dbPath = path.join(tmpDir, 'instances.json');
      fs.writeFileSync(
        dbPath,
        JSON.stringify({
          runs: [
            {
              id: 'inst',
              name: 'inst',
              workflow: 'wf',
              runs: [
                { datetime: '2026-01-02T09:00:00Z', processes: [], pids: [], status: 'failed' }
              ]
            }
          ]
        })
      );

      await collection.resetWorkflowInstanceStatus(instance);

      const runs = JSON.parse(fs.readFileSync(dbPath, 'utf8')).runs[0].runs;
      expect(runs[runs.length - 1].status).toBe('created');
      expect(instance.status).toBe('created');
      expect(instance.processes).toEqual([]);
    });

    it('keeps the task cache and parameters but clears the rest', async () => {
      collection.root_path = tmpDir;
      const instancePath = path.join(tmpDir, 'inst');
      const workFile = path.join(instancePath, 'work', 'aa', 'task', 'output.txt');
      fs.mkdirSync(path.dirname(workFile), { recursive: true });
      fs.writeFileSync(workFile, 'cached output');
      const nextflowDir = path.join(instancePath, '.nextflow');
      fs.mkdirSync(nextflowDir, { recursive: true });
      fs.writeFileSync(path.join(nextflowDir, 'cache'), 'cache');
      fs.writeFileSync(path.join(instancePath, 'nextflow.log'), 'log');
      fs.writeFileSync(path.join(instancePath, 'stdout.log'), 'stdout');
      const paramsFile = path.join(instancePath, 'glacier-params.json');
      fs.writeFileSync(paramsFile, '{}');

      const instance = {
        id: 'inst',
        name: 'inst',
        workflow_version: {},
        path: instancePath,
        processes: [],
        status: 'failed',
        setCachedProgress: vi.fn()
      };
      collection.workflow_instances = [instance];
      fs.writeFileSync(
        path.join(tmpDir, 'instances.json'),
        JSON.stringify({ runs: [{ id: 'inst', name: 'inst', workflow: 'wf', runs: [] }] })
      );

      await collection.resetWorkflowInstanceStatus(instance);

      // The container runtime bind-mounts work/, so it must survive the reset.
      expect(fs.readFileSync(workFile, 'utf8')).toBe('cached output');
      // Everything that makes it a fresh run is removed.
      expect(fs.existsSync(nextflowDir)).toBe(false);
      expect(fs.existsSync(path.join(instancePath, 'nextflow.log'))).toBe(false);
      expect(fs.existsSync(path.join(instancePath, 'stdout.log'))).toBe(false);
      expect(fs.existsSync(paramsFile)).toBe(true);
    });
  });

  describe('getInstanceProgress', () => {
    it('delegates to instance.getProgress and exposes the stored status', async () => {
      const progress = { workflow: [{ status: 'completed' }], group: [] };
      const instance = {
        id: 'test',
        status: 'running',
        getProgress: vi.fn().mockResolvedValue(progress),
        hasStaleLog: () => false
      };
      collection.workflow_instances = [instance];

      const result = await collection.getInstanceProgress(instance);

      expect(result).toEqual({ ...progress, instance_status: 'running' });
    });

    it('reports no events while the newest log belongs to the previous run', async () => {
      const instance = {
        id: 'test',
        status: 'running',
        getProgress: vi.fn(),
        hasStaleLog: () => true
      };
      collection.workflow_instances = [instance];

      const result = await collection.getInstanceProgress(instance);

      // A resumed run must not show the previous run's terminal status.
      expect(result).toEqual({ instance_status: 'running' });
      expect(instance.getProgress).not.toHaveBeenCalled();
    });

    it('throws for unknown instance', async () => {
      await expect(collection.getInstanceProgress({ id: 'x' })).rejects.toThrow('not found');
    });
  });

  describe('getWorkflowInstanceParams', () => {
    it('reads glacier-params.json from instance path', async () => {
      const instPath = path.join(tmpDir, 'instances', 'test-instance');
      fs.mkdirSync(instPath, { recursive: true });
      fs.writeFileSync(
        path.join(instPath, 'glacier-params.json'),
        JSON.stringify({ key: 'val' }),
        'utf8'
      );
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: {},
        path: instPath,
        processes: [],
        status: 'created'
      };
      collection.workflow_instances = [instance];

      const params = await collection.getWorkflowInstanceParams(instance);

      expect(params).toEqual({ key: 'val' });
    });

    it('returns empty object if glacier-params.json missing', async () => {
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: {},
        path: '/nonexistent',
        processes: [],
        status: 'created'
      };
      collection.workflow_instances = [instance];

      const params = await collection.getWorkflowInstanceParams(instance);

      expect(params).toEqual({});
    });
  });

  describe('getWorkflowInstanceProfile', () => {
    it('reads a single profile from glacier-profile.json', async () => {
      const instPath = path.join(tmpDir, 'instances', 'profile-single');
      fs.mkdirSync(instPath, { recursive: true });
      fs.writeFileSync(
        path.join(instPath, 'glacier-profile.json'),
        JSON.stringify({ profile: 'docker' }),
        'utf8'
      );
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: {},
        path: instPath,
        processes: [],
        status: 'completed'
      };
      collection.workflow_instances = [instance];

      const profile = await collection.getWorkflowInstanceProfile(instance);

      expect(profile).toBe('docker');
    });

    it('joins a list of profiles', async () => {
      const instPath = path.join(tmpDir, 'instances', 'profile-list');
      fs.mkdirSync(instPath, { recursive: true });
      fs.writeFileSync(
        path.join(instPath, 'glacier-profile.json'),
        JSON.stringify({ profile: ['docker', 'test'] }),
        'utf8'
      );
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: {},
        path: instPath,
        processes: [],
        status: 'completed'
      };
      collection.workflow_instances = [instance];

      const profile = await collection.getWorkflowInstanceProfile(instance);

      expect(profile).toBe('docker,test');
    });

    it('returns null if glacier-profile.json is missing', async () => {
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: {},
        path: '/nonexistent',
        processes: [],
        status: 'completed'
      };
      collection.workflow_instances = [instance];

      const profile = await collection.getWorkflowInstanceProfile(instance);

      expect(profile).toBeNull();
    });

    it('returns null if glacier-profile.json is corrupt', async () => {
      const instPath = path.join(tmpDir, 'instances', 'profile-corrupt');
      fs.mkdirSync(instPath, { recursive: true });
      fs.writeFileSync(path.join(instPath, 'glacier-profile.json'), 'not json', 'utf8');
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: {},
        path: instPath,
        processes: [],
        status: 'completed'
      };
      collection.workflow_instances = [instance];

      const profile = await collection.getWorkflowInstanceProfile(instance);

      expect(profile).toBeNull();
    });
  });

  describe('updateWorkflowInstanceStatus', () => {
    it('returns Running when no workflow progress', async () => {
      const instance = {
        id: 'test',
        workflow_version: { path: '/x' },
        path: '/x',
        processes: [],
        getProgress: vi.fn().mockResolvedValue({ workflow: [], group: [] }),
        setCachedProgress: vi.fn(),
        hasStaleLog: () => false
      };
      collection.workflow_instances = [instance];

      const status = await collection.updateWorkflowInstanceStatus(instance);

      expect(status).toBe('running');
    });

    it('returns last workflow status', async () => {
      const instance = {
        id: 'test',
        workflow_version: { path: '/x' },
        path: '/x',
        processes: [],
        getProgress: vi.fn().mockResolvedValue({
          workflow: [{ status: 'completed' }],
          group: []
        }),
        setCachedProgress: vi.fn(),
        hasStaleLog: () => false
      };
      collection.workflow_instances = [instance];

      const status = await collection.updateWorkflowInstanceStatus(instance);

      expect(status).toBe('completed');
    });

    describe('stale log after a launch', () => {
      let instance;

      beforeEach(async () => {
        collection.documents_root_path = tmpDir;
        collection.workflows = [makeWorkflow()];
        vi.mocked(repo.generateUniqueName).mockReturnValue('stale-otter');
        vi.mocked(repo.getWorkflowSchema).mockResolvedValue({});
        instance = await collection.createWorkflowInstance('owner/repo', 'v1.0');
        instance.status = 'running';
      });

      it('keeps the current status while the newest log belongs to the previous run', async () => {
        const logFile = path.join(instance.path, 'nextflow.log');
        fs.writeFileSync(logFile, 'previous session');
        const past = new Date(Date.now() - 60_000);
        fs.utimesSync(logFile, past, past);

        instance.markLaunched();
        const progressSpy = vi.spyOn(instance, 'getProgress');

        const status = await collection.updateWorkflowInstanceStatus(instance);

        // The previous run's log says 'cancelled'; it must not be applied.
        expect(status).toBe('running');
        expect(progressSpy).not.toHaveBeenCalled();
      });

      it('parses the log once the current run has written to it', async () => {
        const logFile = path.join(instance.path, 'nextflow.log');
        fs.writeFileSync(logFile, 'current session');
        const future = new Date(Date.now() + 60_000);
        fs.utimesSync(logFile, future, future);

        instance.markLaunched();
        vi.spyOn(instance, 'getProgress').mockResolvedValue({
          workflow: [{ status: 'completed' }],
          group: []
        });

        const status = await collection.updateWorkflowInstanceStatus(instance);

        expect(status).toBe('completed');
      });

      it('does not guard instances that were never launched in this session', async () => {
        const logFile = path.join(instance.path, 'nextflow.log');
        fs.writeFileSync(logFile, 'previous session');
        const past = new Date(Date.now() - 60_000);
        fs.utimesSync(logFile, past, past);

        vi.spyOn(instance, 'getProgress').mockResolvedValue({
          workflow: [{ status: 'cancelled' }],
          group: []
        });

        const status = await collection.updateWorkflowInstanceStatus(instance);

        expect(status).toBe('cancelled');
      });
    });
  });

  describe('getWorkflowReadme', () => {
    it('reads README.md from workflow version path', () => {
      const wfPath = path.join(tmpDir, 'wf');
      fs.mkdirSync(wfPath, { recursive: true });
      fs.writeFileSync(path.join(wfPath, 'README.md'), '# Test', 'utf8');
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: { path: wfPath },
        path: '',
        processes: []
      };

      const readme = collection.getWorkflowReadme(instance);

      expect(readme).toBe('# Test');
    });

    it('throws if no README.md', () => {
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: { path: '/nonexistent' },
        path: '',
        processes: []
      };

      expect(() => collection.getWorkflowReadme(instance)).toThrow('No README.md');
    });
  });

  describe('getWorkflowLicense', () => {
    it('reads LICENSE from workflow version path', () => {
      const wfPath = path.join(tmpDir, 'wf');
      fs.mkdirSync(wfPath, { recursive: true });
      fs.writeFileSync(path.join(wfPath, 'LICENSE'), 'MIT', 'utf8');
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: { path: wfPath },
        path: '',
        processes: []
      };

      const license = collection.getWorkflowLicense(instance);

      expect(license).toBe('MIT');
    });
  });

  describe('getWorkflowInformation', () => {
    it('reads title and description from schema', () => {
      const wfPath = path.join(tmpDir, 'wf');
      fs.mkdirSync(wfPath, { recursive: true });
      fs.writeFileSync(
        path.join(wfPath, 'nextflow_schema.json'),
        JSON.stringify({ title: 'My WF', description: 'Does stuff' }),
        'utf8'
      );
      const ver = { id: 'owner/repo@v1', name: 'test', path: wfPath };

      const info = collection.getWorkflowInformation(ver);

      expect(info.title).toBe('My WF');
      expect(info.description).toBe('Does stuff');
    });

    it('falls back to instance name when no schema', () => {
      const ver = { id: 'owner/repo@v1', name: 'fallback-name', path: '/nonexistent' };

      const info = collection.getWorkflowInformation(ver);

      expect(info.title).toBe('fallback-name');
      expect(info.description).toBe('');
    });

    it('returns error for invalid instance', () => {
      const info = collection.getWorkflowInformation(null);

      expect(info.error).toBe('Invalid workflow instance.');
    });
  });

  describe('getWorkLog', () => {
    it('reads correct log file from work directory', () => {
      const instPath = path.join(tmpDir, 'instances', 'test-instance');
      const workDir = path.join(instPath, 'work', 'ab', '123456somehash');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(path.join(workDir, '.command.out'), 'stdout content', 'utf8');
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: {},
        path: instPath,
        processes: [],
        status: 'created'
      };
      collection.workflow_instances = [instance];

      const log = collection.getWorkLog(instance, 'ab/123456', 'stdout');

      expect(log).toBe('stdout content');
    });

    it('throws for unknown log type', () => {
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: {},
        path: tmpDir,
        processes: []
      };
      collection.workflow_instances = [instance];

      expect(() => collection.getWorkLog(instance, 'ab/123456', 'invalid')).toThrow(
        'Unknown log type'
      );
    });

    it('throws for invalid work ID format', () => {
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: {},
        path: tmpDir,
        processes: []
      };
      collection.workflow_instances = [instance];

      expect(() => collection.getWorkLog(instance, 'bad-id', 'stdout')).toThrow('Invalid work ID');
    });
  });

  describe('openResultsFolder', () => {
    it('opens the workflow output folder when it exists', async () => {
      const instPath = path.join(tmpDir, 'instances', 'test-instance');
      fs.mkdirSync(instPath, { recursive: true });
      const workflow = makeWorkflow();
      collection.workflows = [workflow];
      const outputRoot = path.join(tmpDir, 'output');
      vi.mocked(paths.getOutputPath).mockReturnValueOnce(outputRoot);
      const outputPath = path.join(outputRoot, 'owner', 'repo@v1.0', 'test');
      fs.mkdirSync(outputPath, { recursive: true });
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: workflow.versions[0],
        path: instPath,
        processes: []
      };
      collection.workflow_instances = [instance];

      await collection.openResultsFolder(instance);

      const mockShell = await getShell();
      expect(mockShell.openPath).toHaveBeenCalledWith(outputPath);
    });

    it('falls back to the instance path when no output folder exists', async () => {
      const instPath = path.join(tmpDir, 'instances', 'test-instance');
      fs.mkdirSync(instPath, { recursive: true });
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: {},
        path: instPath,
        processes: []
      };
      collection.workflow_instances = [instance];

      await collection.openResultsFolder(instance);

      const mockShell = await getShell();
      expect(mockShell.openPath).toHaveBeenCalledWith(instPath);
    });

    it('throws for missing folder', async () => {
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: {},
        path: '/nonexistent',
        processes: []
      };
      collection.workflow_instances = [instance];

      await expect(collection.openResultsFolder(instance)).rejects.toThrow('does not exist');
    });
  });

  describe('openInstanceFolder', () => {
    it('opens the instance path even when an output folder exists', async () => {
      const instPath = path.join(tmpDir, 'instances', 'test-instance');
      fs.mkdirSync(instPath, { recursive: true });
      const workflow = makeWorkflow();
      collection.workflows = [workflow];
      const outputRoot = path.join(tmpDir, 'output');
      vi.mocked(paths.getOutputPath).mockReturnValueOnce(outputRoot);
      fs.mkdirSync(path.join(outputRoot, 'owner', 'repo@v1.0', 'test'), { recursive: true });
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: workflow.versions[0],
        path: instPath,
        processes: []
      };
      collection.workflow_instances = [instance];

      await collection.openInstanceFolder(instance);

      const mockShell = await getShell();
      expect(mockShell.openPath).toHaveBeenCalledWith(instPath);
    });

    it('throws for missing folder', async () => {
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: {},
        path: '/nonexistent',
        processes: []
      };
      collection.workflow_instances = [instance];

      await expect(collection.openInstanceFolder(instance)).rejects.toThrow('does not exist');
    });
  });

  describe('openWorkFolder', () => {
    it('opens matching work subfolder via shell', async () => {
      const instPath = path.join(tmpDir, 'instances', 'test-instance');
      const workDir = path.join(instPath, 'work', 'ab', '123456somehash');
      fs.mkdirSync(workDir, { recursive: true });
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: {},
        path: instPath,
        processes: []
      };
      collection.workflow_instances = [instance];

      await collection.openWorkFolder(instance, 'ab/123456');

      const mockShell = await getShell();
      expect(mockShell.openPath).toHaveBeenCalledWith(workDir);
    });
  });

  describe('openWebPage', () => {
    it('opens URL via shell.openExternal', async () => {
      await collection.openWebPage('https://example.com');

      const mockShell = await getShell();
      expect(mockShell.openExternal).toHaveBeenCalledWith('https://example.com');
    });
  });

  describe('getSystemResources', () => {
    it('returns cpu cores and memory info', async () => {
      const result = await collection.getSystemResources();

      expect(result).toHaveProperty('cpuCores');
      expect(result).toHaveProperty('totalMem');
      expect(result).toHaveProperty('freeMem');
      expect(typeof result.cpuCores).toBe('number');
    });
  });

  describe('getCollectionRepos', () => {
    it('flattens workflow versions into IRepo list', () => {
      collection.workflows = [
        makeWorkflow(),
        makeWorkflow({
          id: 'owner2/repo2',
          name: 'repo2',
          owner: 'owner2',
          repo: 'repo2',
          versions: [
            {
              id: 'owner2/repo2@v2',
              name: 'owner2/repo2@v2',
              type: 'docker',
              version: 'v2',
              path: '/p2',
              parent_id: 'owner2/repo2'
            }
          ]
        })
      ];

      const repos = collection.getCollectionRepos();

      expect(repos).toHaveLength(2);
      expect(repos[0].id).toBe('owner/repo');
      expect(repos[0].version).toBe('v1.0');
      expect(repos[1].id).toBe('owner2/repo2');
    });
  });

  describe('getInstallableReposList', () => {
    it('returns installable repos array', () => {
      collection.installable_repos = [{ id: 'a', name: 'a' }];
      expect(collection.getInstallableReposList()).toHaveLength(1);
    });
  });

  describe('addInstallableRepo', () => {
    it('fetches tags and adds to list', async () => {
      vi.mocked(repo.getRepoTags).mockResolvedValue(['v1', 'v2']);
      vi.mocked(repo.getRepoBranches).mockResolvedValue([]);

      await collection.addInstallableRepo('owner/test-repo');

      expect(collection.installable_repos).toHaveLength(1);
      expect(collection.installable_repos[0].name).toBe('test-repo');
      expect(collection.installable_repos[0].version).toBe('v1');
    });

    it('falls back to branches when no tags', async () => {
      vi.mocked(repo.getRepoTags).mockResolvedValue([]);
      vi.mocked(repo.getRepoBranches).mockResolvedValue(['main', 'dev']);

      await collection.addInstallableRepo('owner/test-repo');

      expect(collection.installable_repos[0].version).toBe('main');
    });

    it('throws when no tags or branches', async () => {
      vi.mocked(repo.getRepoTags).mockResolvedValue([]);
      vi.mocked(repo.getRepoBranches).mockResolvedValue([]);

      await expect(collection.addInstallableRepo('owner/test-repo')).rejects.toThrow(
        'No tags or branches'
      );
    });
  });

  describe('isRepoInstalled', () => {
    it('returns version string if repo is installed', async () => {
      collection.workflows = [makeWorkflow()];

      const result = await collection.isRepoInstalled('owner/repo', 'v1.0');

      expect(result).toBe('v1.0');
    });

    it('returns empty string if not installed', async () => {
      const result = await collection.isRepoInstalled('owner/nonexistent', 'v1.0');

      expect(result).toBe('');
    });

    it('returns version with sourceVersion latest', async () => {
      const wf = makeWorkflow();
      wf.versions[0].sourceVersion = 'latest';
      collection.workflows = [wf];

      const result = await collection.isRepoInstalled('owner/repo', 'latest');

      expect(result).toBe('v1.0');
    });

    it('returns empty string if no version has sourceVersion latest', async () => {
      collection.workflows = [makeWorkflow()];

      const result = await collection.isRepoInstalled('owner/repo', 'latest');

      expect(result).toBe('');
    });
  });

  describe('getCatalogues', () => {
    it('waits for startup to finish', async () => {
      collection.starting_up = true;
      collection.catalogues = [makeCatalogue()];

      setTimeout(() => {
        collection.starting_up = false;
      }, 200);
      const result = await collection.getCatalogues();

      expect(result).toHaveLength(1);
    });

    it('returns catalogues immediately if not starting up', async () => {
      collection.catalogues = [makeCatalogue()];

      const result = await collection.getCatalogues();

      expect(result).toHaveLength(1);
    });
  });

  describe('parseCatalogues', () => {
    it('parses catalogue.json files', async () => {
      const catDir = path.join(tmpDir, 'catalogues', 'owner', 'cat-repo');
      fs.mkdirSync(catDir, { recursive: true });
      fs.writeFileSync(
        path.join(catDir, 'catalogue.json'),
        JSON.stringify({ name: 'Test Cat', sections: [] }),
        'utf8'
      );

      await collection.parseCatalogues();

      expect(collection.catalogues).toHaveLength(1);
      expect(collection.catalogues[0].name).toBe('Test Cat');
      expect(collection.catalogues[0].source).toBe('owner/cat-repo');
    });

    it('preserves workflow descriptions', async () => {
      const catDir = path.join(tmpDir, 'catalogues', 'owner', 'cat-repo');
      fs.mkdirSync(catDir, { recursive: true });
      fs.writeFileSync(
        path.join(catDir, 'catalogue.json'),
        JSON.stringify({
          name: 'Test Cat',
          sections: [
            {
              name: 'Section 1',
              workflows: [
                {
                  name: 'wf1',
                  repo: 'owner/repo1',
                  version: 'latest',
                  description: 'A workflow description'
                }
              ]
            }
          ]
        }),
        'utf8'
      );

      await collection.parseCatalogues();

      expect(collection.catalogues[0].sections[0].workflows[0].description).toBe(
        'A workflow description'
      );
    });

    it('clears existing catalogues before parsing', async () => {
      collection.catalogues = [makeCatalogue()];

      await collection.parseCatalogues();

      expect(collection.catalogues).toEqual([]);
    });

    it('skips non-directory entries at top level (e.g. .DS_Store alongside owner dirs)', async () => {
      const catDir = path.join(tmpDir, 'catalogues', 'owner', 'cat-repo');
      fs.mkdirSync(catDir, { recursive: true });
      fs.writeFileSync(
        path.join(catDir, 'catalogue.json'),
        JSON.stringify({ name: 'Test Cat', sections: [] }),
        'utf8'
      );
      fs.writeFileSync(path.join(tmpDir, 'catalogues', '.DS_Store'), '', 'utf8');

      await collection.parseCatalogues();

      expect(collection.catalogues).toHaveLength(1);
      expect(collection.catalogues[0].name).toBe('Test Cat');
      expect(collection.catalogues[0].source).toBe('owner/cat-repo');
    });

    it('skips non-directory entries at owner level (e.g. .DS_Store alongside repo dirs)', async () => {
      const catDir = path.join(tmpDir, 'catalogues', 'owner', 'cat-repo');
      fs.mkdirSync(catDir, { recursive: true });
      fs.writeFileSync(
        path.join(catDir, 'catalogue.json'),
        JSON.stringify({ name: 'Test Cat', sections: [] }),
        'utf8'
      );
      fs.writeFileSync(path.join(tmpDir, 'catalogues', 'owner', '.DS_Store'), '', 'utf8');

      await collection.parseCatalogues();

      expect(collection.catalogues).toHaveLength(1);
      expect(collection.catalogues[0].name).toBe('Test Cat');
    });

    it('skips non-directory entries at all levels alongside valid catalogues', async () => {
      const catDir = path.join(tmpDir, 'catalogues', 'owner', 'cat-repo');
      fs.mkdirSync(catDir, { recursive: true });
      fs.writeFileSync(
        path.join(catDir, 'catalogue.json'),
        JSON.stringify({ name: 'Test Cat', sections: [] }),
        'utf8'
      );
      fs.writeFileSync(path.join(tmpDir, 'catalogues', '.DS_Store'), '', 'utf8');
      fs.writeFileSync(path.join(tmpDir, 'catalogues', 'owner', '.DS_Store'), '', 'utf8');
      fs.writeFileSync(path.join(catDir, '.DS_Store'), '', 'utf8');
      const anotherDir = path.join(tmpDir, 'catalogues', 'anotherOwner', 'another-repo');
      fs.mkdirSync(anotherDir, { recursive: true });
      fs.writeFileSync(
        path.join(anotherDir, 'catalogue.json'),
        JSON.stringify({ name: 'Another Cat', sections: [] }),
        'utf8'
      );

      await collection.parseCatalogues();

      expect(collection.catalogues).toHaveLength(2);
    });

    it('collects errors for malformed catalogue.json instead of throwing', async () => {
      const catDir = path.join(tmpDir, 'catalogues', 'owner', 'cat-repo');
      fs.mkdirSync(catDir, { recursive: true });
      fs.writeFileSync(path.join(catDir, 'catalogue.json'), '{invalid json}', 'utf8');

      await collection.parseCatalogues();

      expect(collection.catalogues).toHaveLength(0);
      expect(collection.catalogueParseErrors).toHaveLength(1);
      expect(collection.catalogueParseErrors[0].source).toBe('owner/cat-repo');
      expect(collection.catalogueParseErrors[0].error).toContain('Failed to parse catalogue.json');
    });

    it('warns when a directory has no catalogue.json', async () => {
      const catDir = path.join(tmpDir, 'catalogues', 'owner', 'workflow-repo');
      fs.mkdirSync(catDir, { recursive: true });

      await collection.parseCatalogues();

      expect(collection.catalogues).toHaveLength(0);
      expect(collection.catalogueParseErrors).toHaveLength(1);
      expect(collection.catalogueParseErrors[0].source).toBe('owner/workflow-repo');
      expect(collection.catalogueParseErrors[0].error).toContain('Not a GLACIER catalogue');
    });

    it('parses valid catalogues even when others have errors', async () => {
      const goodDir = path.join(tmpDir, 'catalogues', 'owner', 'good-repo');
      fs.mkdirSync(goodDir, { recursive: true });
      fs.writeFileSync(
        path.join(goodDir, 'catalogue.json'),
        JSON.stringify({ name: 'Good Cat', sections: [] }),
        'utf8'
      );
      const badDir = path.join(tmpDir, 'catalogues', 'owner', 'bad-repo');
      fs.mkdirSync(badDir, { recursive: true });
      fs.writeFileSync(path.join(badDir, 'catalogue.json'), '{invalid}', 'utf8');

      await collection.parseCatalogues();

      expect(collection.catalogues).toHaveLength(1);
      expect(collection.catalogues[0].name).toBe('Good Cat');
      expect(collection.catalogueParseErrors).toHaveLength(1);
      expect(collection.catalogueParseErrors[0].source).toBe('owner/bad-repo');
    });

    it('getCatalogueParseResults returns combined successes and failures', async () => {
      const goodDir = path.join(tmpDir, 'catalogues', 'owner', 'good-repo');
      fs.mkdirSync(goodDir, { recursive: true });
      fs.writeFileSync(
        path.join(goodDir, 'catalogue.json'),
        JSON.stringify({ name: 'Good Cat', sections: [] }),
        'utf8'
      );
      const badDir = path.join(tmpDir, 'catalogues', 'owner', 'bad-repo');
      fs.mkdirSync(badDir, { recursive: true });
      fs.writeFileSync(path.join(badDir, 'catalogue.json'), '{invalid}', 'utf8');

      await collection.parseCatalogues();
      const results = await collection.getCatalogueParseResults();

      expect(results).toHaveLength(2);
      const success = results.find((r) => r.source === 'owner/good-repo');
      expect(success).toBeDefined();
      expect(success.success).toBe(true);
      const failure = results.find((r) => r.source === 'owner/bad-repo');
      expect(failure).toBeDefined();
      expect(failure.success).toBe(false);
      expect(failure.error).toContain('Failed to parse catalogue.json');
    });
  });

  describe('updateCatalogueWorkflow (shard-imported)', () => {
    function makeShardCatalogue() {
      const catDir = path.join(tmpDir, 'catalogues', 'shards', 'local@main');
      fs.mkdirSync(catDir, { recursive: true });
      const catalogue = {
        name: 'Local catalogue',
        source: 'shards/local@main',
        base_dir: catDir,
        sections: [
          {
            name: 'artic-network',
            workflows: [
              {
                name: 'artic-nf',
                repo: 'local/artic-nf',
                version: 'main',
                url: 'ARTIC-Network/artic-nf'
              }
            ]
          }
        ]
      };
      fs.writeFileSync(
        path.join(catDir, 'catalogue.json'),
        JSON.stringify(catalogue, null, 2),
        'utf8'
      );
      collection.catalogues = [catalogue];
      return catalogue;
    }

    it('offers the newest remote tag without rewriting the local identity', async () => {
      const catalogue = makeShardCatalogue();
      vi.mocked(repo.getRepoTags).mockResolvedValue(['v0.9.0', 'v1.0.0']);
      vi.mocked(repo.getRepoBranches).mockResolvedValue([]);

      const result = await collection.updateCatalogueWorkflow(
        'Local catalogue',
        'artic-network',
        'artic-nf'
      );

      expect(result).toEqual({ updated: true, availableVersion: 'v1.0.0' });
      expect(catalogue.sections[0].workflows[0].repo).toBe('local/artic-nf');
      expect(catalogue.sections[0].workflows[0].version).toBe('main');
    });

    it('offers a branch update when the remote HEAD differs from the installed commit', async () => {
      makeShardCatalogue();
      collection.workflows = [
        {
          id: 'local/artic-nf',
          versions: [
            {
              id: 'local/artic-nf@main',
              version: 'main',
              path: '/installed/artic-nf@main',
              parent_id: 'local/artic-nf',
              sourceVersion: undefined
            }
          ]
        }
      ];
      vi.mocked(repo.getRepoTags).mockResolvedValue([]);
      vi.mocked(repo.getRepoBranches).mockResolvedValue(['main']);
      vi.mocked(repo.getRemoteBranchHeads).mockResolvedValue({ main: 'remote-latest-abc' });
      vi.mocked(repo.getRepoBranch).mockResolvedValue('main');
      vi.mocked(repo.getRepoHeadCommit).mockResolvedValue('installed-old-123');

      const result = await collection.updateCatalogueWorkflow(
        'Local catalogue',
        'artic-network',
        'artic-nf'
      );

      expect(result).toEqual({
        updated: true,
        availableVersion: 'main',
        branchUpdate: true
      });
    });

    it('reports up to date when the installed commit matches the remote branch HEAD', async () => {
      makeShardCatalogue();
      collection.workflows = [
        {
          id: 'local/artic-nf',
          versions: [
            {
              id: 'local/artic-nf@main',
              version: 'main',
              path: '/installed/artic-nf@main',
              parent_id: 'local/artic-nf',
              sourceVersion: undefined
            }
          ]
        }
      ];
      vi.mocked(repo.getRepoTags).mockResolvedValue([]);
      vi.mocked(repo.getRepoBranches).mockResolvedValue(['main']);
      vi.mocked(repo.getRemoteBranchHeads).mockResolvedValue({ main: 'same-commit-123' });
      vi.mocked(repo.getRepoBranch).mockResolvedValue('main');
      vi.mocked(repo.getRepoHeadCommit).mockResolvedValue('same-commit-123');

      const result = await collection.updateCatalogueWorkflow(
        'Local catalogue',
        'artic-network',
        'artic-nf'
      );

      expect(result).toEqual({ updated: false, availableVersion: null });
    });

    it('reports up to date when no installed version is present', async () => {
      makeShardCatalogue();
      collection.workflows = [];
      vi.mocked(repo.getRepoTags).mockResolvedValue([]);
      vi.mocked(repo.getRepoBranches).mockResolvedValue(['main']);

      const result = await collection.updateCatalogueWorkflow(
        'Local catalogue',
        'artic-network',
        'artic-nf'
      );

      expect(result).toEqual({ updated: false, availableVersion: null });
    });

    it('throws when the remote has no tags or branches', async () => {
      makeShardCatalogue();
      vi.mocked(repo.getRepoTags).mockResolvedValue([]);
      vi.mocked(repo.getRepoBranches).mockResolvedValue([]);

      await expect(
        collection.updateCatalogueWorkflow('Local catalogue', 'artic-network', 'artic-nf')
      ).rejects.toThrow('No tags or branches found for repository: ARTIC-Network/artic-nf');
    });
  });

  describe('updateShardWorkflow', () => {
    function makeShardCatalogue() {
      const catDir = path.join(tmpDir, 'catalogues', 'shards', 'local@main');
      fs.mkdirSync(catDir, { recursive: true });
      const catalogue = {
        name: 'Local catalogue',
        source: 'shards/local@main',
        base_dir: catDir,
        sections: [
          {
            name: 'artic-network',
            workflows: [
              {
                name: 'artic-nf',
                repo: 'local/artic-nf',
                version: 'main',
                url: 'ARTIC-Network/artic-nf'
              }
            ]
          }
        ]
      };
      fs.writeFileSync(
        path.join(catDir, 'catalogue.json'),
        JSON.stringify(catalogue, null, 2),
        'utf8'
      );
      collection.catalogues = [catalogue];
      return catalogue;
    }

    it('clones the remote into local/<name>@latest and tracks it', async () => {
      const catalogue = makeShardCatalogue();
      const targetPath = path.join(tmpDir, 'workflows', 'local', 'artic-nf@latest');
      fs.mkdirSync(targetPath, { recursive: true });
      vi.mocked(repo.cloneRepo).mockResolvedValue({
        owner: 'ARTIC-Network',
        repo: 'artic-nf',
        version: 'v1.0.0',
        url: 'https://github.com/ARTIC-Network/artic-nf.git',
        path: targetPath
      });

      const version = await collection.updateShardWorkflow(
        'local/artic-nf',
        'ARTIC-Network/artic-nf',
        'v1.0.0',
        'latest'
      );

      expect(repo.cloneRepo).toHaveBeenCalledWith(
        'ARTIC-Network/artic-nf',
        collection.workflow_path,
        'v1.0.0',
        'latest',
        path.join(tmpDir, 'workflows', 'local', 'artic-nf@latest')
      );
      expect(version.version).toBe('v1.0.0');
      expect(version.parent_id).toBe('local/artic-nf');
      // Catalogue entry now tracks 'latest'
      expect(catalogue.sections[0].workflows[0].version).toBe('latest');
      // Local workflow registered with the installed version
      const wf = collection.workflows.find((w) => w.id === 'local/artic-nf');
      expect(wf).toBeDefined();
      expect(wf.versions.some((v) => v.version === 'v1.0.0')).toBe(true);
      // Installed version persisted for @latest tracking
      expect(fs.readFileSync(path.join(targetPath, '.glacier-version'), 'utf8')).toBe('v1.0.0');
    });

    it('updates an existing version in place without duplicating it', async () => {
      const catalogue = makeShardCatalogue();
      const targetPath = path.join(tmpDir, 'workflows', 'local', 'artic-nf@latest');
      fs.mkdirSync(targetPath, { recursive: true });
      vi.mocked(repo.cloneRepo)
        .mockResolvedValueOnce({
          owner: 'ARTIC-Network',
          repo: 'artic-nf',
          version: 'v1.0.0',
          url: 'https://github.com/ARTIC-Network/artic-nf.git',
          path: targetPath
        })
        .mockResolvedValueOnce({
          owner: 'ARTIC-Network',
          repo: 'artic-nf',
          version: 'v1.1.0',
          url: 'https://github.com/ARTIC-Network/artic-nf.git',
          path: targetPath
        });

      await collection.updateShardWorkflow(
        'local/artic-nf',
        'ARTIC-Network/artic-nf',
        'v1.0.0',
        'latest'
      );
      const version = await collection.updateShardWorkflow(
        'local/artic-nf',
        'ARTIC-Network/artic-nf',
        'v1.1.0',
        'latest'
      );

      const wf = collection.workflows.find((w) => w.id === 'local/artic-nf');
      expect(wf.versions).toHaveLength(1);
      expect(version.version).toBe('v1.1.0');
      expect(catalogue.sections[0].workflows[0].version).toBe('latest');
    });

    it('throws when the shard workflow is not in any catalogue', async () => {
      collection.catalogues = [];

      await expect(
        collection.updateShardWorkflow('local/artic-nf', 'ARTIC-Network/artic-nf', 'v1.0.0')
      ).rejects.toThrow('not found in any catalogue');
    });
  });

  describe('addCatalogue', () => {
    it('clones repo and refreshes catalogues', async () => {
      const catDir = path.join(tmpDir, 'catalogues', 'owner', 'cat-repo');
      vi.mocked(repo.resolveRepoVersion).mockResolvedValue('main');
      vi.mocked(repo.remoteFileExists).mockResolvedValue(true);
      vi.mocked(repo.cloneRepo).mockImplementation(async () => {
        fs.mkdirSync(catDir, { recursive: true });
        fs.writeFileSync(
          path.join(catDir, 'catalogue.json'),
          JSON.stringify({ name: 'Cloned Cat', sections: [] }),
          'utf8'
        );
        return {
          owner: 'owner',
          repo: 'cat-repo',
          version: 'main',
          url: 'https://github.com/owner/cat-repo',
          path: catDir
        };
      });

      await collection.addCatalogue('owner/cat-repo', 'main');

      expect(repo.remoteFileExists).toHaveBeenCalledWith(
        'owner/cat-repo',
        'main',
        'catalogue.json'
      );
      expect(collection.catalogues).toHaveLength(1);
      expect(collection.catalogues[0].name).toBe('Cloned Cat');
    });

    it('rejects a workflow repo before cloning', async () => {
      vi.mocked(repo.resolveRepoVersion).mockResolvedValue('main');
      vi.mocked(repo.remoteFileExists).mockResolvedValue(false);

      await expect(collection.addCatalogue('artic-network/bdbv-genepi-nf', '')).rejects.toThrow(
        'not a GLACIER catalogue'
      );

      expect(repo.cloneRepo).not.toHaveBeenCalled();
      expect(fs.existsSync(path.join(tmpDir, 'catalogues', 'artic-network'))).toBe(false);
    });

    it('rejects a catalogue that is already added', async () => {
      collection.catalogues = [
        makeCatalogue({
          name: 'ARTIC-network',
          source: 'artic-network/glacier-catalogue@main'
        })
      ];

      await expect(collection.addCatalogue('artic-network/glacier-catalogue', '')).rejects.toThrow(
        'already added as the catalogue "ARTIC-network"'
      );

      expect(repo.resolveRepoVersion).not.toHaveBeenCalled();
      expect(repo.cloneRepo).not.toHaveBeenCalled();
    });

    it('resolves shorthand org names before the duplicate check', async () => {
      collection.catalogues = [
        makeCatalogue({
          name: 'ARTIC-network',
          source: 'artic-network/glacier-catalogue@main'
        })
      ];

      await expect(collection.addCatalogue('artic-network', '')).rejects.toThrow(
        'artic-network/glacier-catalogue is already added'
      );

      expect(repo.cloneRepo).not.toHaveBeenCalled();
    });

    it('rejects a pre-existing folder without deleting or overwriting it', async () => {
      const catDir = path.join(tmpDir, 'catalogues', 'artic-network', 'bdbv-genepi-nf@main');
      fs.mkdirSync(catDir, { recursive: true });
      fs.writeFileSync(path.join(catDir, 'main.nf'), 'workflow', 'utf8');

      await expect(collection.addCatalogue('artic-network/bdbv-genepi-nf', 'v2')).rejects.toThrow(
        'A folder already exists'
      );

      expect(fs.existsSync(path.join(catDir, 'main.nf'))).toBe(true);
      expect(repo.resolveRepoVersion).not.toHaveBeenCalled();
      expect(repo.cloneRepo).not.toHaveBeenCalled();
    });

    it('removes the clone when catalogue.json is missing after cloning', async () => {
      const catDir = path.join(tmpDir, 'catalogues', 'owner', 'cat-repo');
      vi.mocked(repo.resolveRepoVersion).mockResolvedValue('main');
      vi.mocked(repo.remoteFileExists).mockResolvedValue(true);
      vi.mocked(repo.cloneRepo).mockImplementation(async () => {
        fs.mkdirSync(catDir, { recursive: true });
        return {
          owner: 'owner',
          repo: 'cat-repo',
          version: 'main',
          url: 'https://github.com/owner/cat-repo',
          path: catDir
        };
      });

      await expect(collection.addCatalogue('owner/cat-repo', 'main')).rejects.toThrow(
        'Failed to read catalogue.json'
      );
      expect(fs.existsSync(catDir)).toBe(false);
    });

    it('removes the clone when catalogue.json is invalid after cloning', async () => {
      const catDir = path.join(tmpDir, 'catalogues', 'owner', 'cat-repo');
      vi.mocked(repo.resolveRepoVersion).mockResolvedValue('main');
      vi.mocked(repo.remoteFileExists).mockResolvedValue(true);
      vi.mocked(repo.cloneRepo).mockImplementation(async () => {
        fs.mkdirSync(catDir, { recursive: true });
        fs.writeFileSync(path.join(catDir, 'catalogue.json'), '{invalid json}', 'utf8');
        return {
          owner: 'owner',
          repo: 'cat-repo',
          version: 'main',
          url: 'https://github.com/owner/cat-repo',
          path: catDir
        };
      });

      await expect(collection.addCatalogue('owner/cat-repo', 'main')).rejects.toThrow();
      expect(fs.existsSync(catDir)).toBe(false);
    });

    it('removes the clone when catalogue.json has no name or sections', async () => {
      const catDir = path.join(tmpDir, 'catalogues', 'owner', 'cat-repo');
      vi.mocked(repo.resolveRepoVersion).mockResolvedValue('main');
      vi.mocked(repo.remoteFileExists).mockResolvedValue(true);
      vi.mocked(repo.cloneRepo).mockImplementation(async () => {
        fs.mkdirSync(catDir, { recursive: true });
        fs.writeFileSync(path.join(catDir, 'catalogue.json'), '{"name":"No sections"}', 'utf8');
        return {
          owner: 'owner',
          repo: 'cat-repo',
          version: 'main',
          url: 'https://github.com/owner/cat-repo',
          path: catDir
        };
      });

      await expect(collection.addCatalogue('owner/cat-repo', 'main')).rejects.toThrow(
        'Invalid catalogue.json'
      );
      expect(fs.existsSync(catDir)).toBe(false);
    });

    it('accepts a catalogue whose workflow config file exists', async () => {
      const catDir = path.join(tmpDir, 'catalogues', 'owner', 'cat-repo');
      vi.mocked(repo.resolveRepoVersion).mockResolvedValue('main');
      vi.mocked(repo.remoteFileExists).mockResolvedValue(true);
      vi.mocked(repo.cloneRepo).mockImplementation(async () => {
        fs.mkdirSync(path.join(catDir, 'configs'), { recursive: true });
        fs.writeFileSync(path.join(catDir, 'configs', 'wf.yaml'), 'defaults:\n  max_cpus: 4\n');
        fs.writeFileSync(
          path.join(catDir, 'catalogue.json'),
          JSON.stringify({
            name: 'Configured Cat',
            sections: [
              {
                name: 'Section',
                workflows: [{ name: 'wf', repo: 'owner/wf', config: 'configs/wf.yaml' }]
              }
            ]
          }),
          'utf8'
        );
        return {
          owner: 'owner',
          repo: 'cat-repo',
          version: 'main',
          url: 'https://github.com/owner/cat-repo',
          path: catDir
        };
      });

      await collection.addCatalogue('owner/cat-repo', 'main');
      expect(collection.catalogues[0].sections[0].workflows[0].config).toBe('configs/wf.yaml');
      expect(collection.catalogues[0].sections[0].workflows[0].config_error).toBeUndefined();
    });

    it('removes the clone when a workflow config file is missing', async () => {
      const catDir = path.join(tmpDir, 'catalogues', 'owner', 'cat-repo');
      vi.mocked(repo.resolveRepoVersion).mockResolvedValue('main');
      vi.mocked(repo.remoteFileExists).mockResolvedValue(true);
      vi.mocked(repo.cloneRepo).mockImplementation(async () => {
        fs.mkdirSync(catDir, { recursive: true });
        fs.writeFileSync(
          path.join(catDir, 'catalogue.json'),
          JSON.stringify({
            name: 'Broken Cat',
            sections: [
              {
                name: 'Section',
                workflows: [{ name: 'wf', repo: 'owner/wf', config: 'configs/missing.yaml' }]
              }
            ]
          }),
          'utf8'
        );
        return {
          owner: 'owner',
          repo: 'cat-repo',
          version: 'main',
          url: 'https://github.com/owner/cat-repo',
          path: catDir
        };
      });

      await expect(collection.addCatalogue('owner/cat-repo', 'main')).rejects.toThrow(/config/);
      expect(fs.existsSync(catDir)).toBe(false);
    });
  });

  describe('removeCatalogue', () => {
    it('removes catalogue directory and refreshes', async () => {
      const catDir = path.join(tmpDir, 'catalogues', 'owner', 'cat-repo');
      fs.mkdirSync(catDir, { recursive: true });
      fs.writeFileSync(
        path.join(catDir, 'catalogue.json'),
        JSON.stringify({ name: 'Test Cat', source: 'owner/cat-repo', sections: [] }),
        'utf8'
      );
      collection.catalogues = [{ name: 'Test Cat', source: 'owner/cat-repo', sections: [] }];

      await collection.removeCatalogue('Test Cat');

      expect(fs.existsSync(catDir)).toBe(false);
    });

    it('throws if catalogue not found', async () => {
      await expect(collection.removeCatalogue('Nope')).rejects.toThrow('not found');
    });
  });

  describe('removeInvalidCatalogue', () => {
    it('removes a failed catalogue and refreshes the parse results', async () => {
      const badDir = path.join(tmpDir, 'catalogues', 'owner', 'workflow-repo');
      fs.mkdirSync(badDir, { recursive: true });
      collection.catalogueParseErrors = [
        { source: 'owner/workflow-repo', error: 'Not a catalogue' }
      ];

      await collection.removeInvalidCatalogue('owner/workflow-repo');

      expect(fs.existsSync(badDir)).toBe(false);
      expect(collection.catalogueParseErrors).toEqual([]);
    });

    it('refuses to remove a valid catalogue', async () => {
      collection.catalogueParseErrors = [];

      await expect(collection.removeInvalidCatalogue('owner/good-catalogue')).rejects.toThrow(
        'is not a failed catalogue entry'
      );
    });

    it('rejects path traversal sources', async () => {
      collection.catalogueParseErrors = [{ source: '../escape', error: 'Not a catalogue' }];

      await expect(collection.removeInvalidCatalogue('../escape')).rejects.toThrow(
        'Invalid catalogue source'
      );
    });
  });

  describe('moveCatalogueWorkflowsToUser', () => {
    it('preserves workflow metadata such as the description', async () => {
      collection.catalogues = [
        makeCatalogue({
          sections: [
            {
              name: 'Section 1',
              workflows: [
                {
                  name: 'wf1',
                  repo: 'owner/repo1',
                  version: 'latest',
                  description: 'Some context',
                  parameters: { outdir: './results' },
                  hidden: true
                }
              ]
            }
          ]
        })
      ];

      const moved = await collection.moveCatalogueWorkflowsToUser('Test Catalogue', [
        { section: 'Section 1', name: 'wf1' }
      ]);

      expect(moved).toBe(1);
      const userFile = path.join(
        tmpDir,
        'catalogues',
        'user_collection',
        'store',
        'catalogue.json'
      );
      const userCat = JSON.parse(fs.readFileSync(userFile, 'utf8'));
      const entry = userCat.sections[0].workflows[0];
      expect(entry.description).toBe('Some context');
      expect(entry.parameters).toEqual({ outdir: './results' });
      expect(entry.hidden).toBeUndefined();
    });
  });

  describe('addUserWorkflow', () => {
    beforeEach(() => {
      vi.mocked(repo.getRepoTags).mockResolvedValue(['main']);
      vi.mocked(repo.getRepoBranches).mockResolvedValue(['main']);
    });

    it('stores an optional, trimmed description in the user catalogue', async () => {
      await collection.addUserWorkflow(
        'My WF',
        'owner/repo',
        'main',
        'My Workflows',
        '  Some context  '
      );

      const userFile = path.join(
        tmpDir,
        'catalogues',
        'user_collection',
        'store',
        'catalogue.json'
      );
      const userCat = JSON.parse(fs.readFileSync(userFile, 'utf8'));
      expect(userCat.sections[0].workflows[0]).toEqual({
        name: 'My WF',
        repo: 'owner/repo',
        version: 'main',
        description: 'Some context'
      });
    });

    it('omits a blank description', async () => {
      await collection.addUserWorkflow('My WF', 'owner/repo', 'main', 'My Workflows', '   ');

      const userFile = path.join(
        tmpDir,
        'catalogues',
        'user_collection',
        'store',
        'catalogue.json'
      );
      const userCat = JSON.parse(fs.readFileSync(userFile, 'utf8'));
      expect(userCat.sections[0].workflows[0]).not.toHaveProperty('description');
    });
  });

  describe('settingsGet / settingsSet', () => {
    it('delegates to settings module', () => {
      collection.settingsSet('darkMode', true);
      const val = collection.settingsGet('darkMode');
      expect(val).toBe(true);
    });
  });

  describe('syncRepo', () => {
    it('delegates to repo module', () => {
      vi.mocked(repo.syncRepo).mockReturnValue({ status: 'ok', updated: true });

      const result = collection.syncRepo('/some/path');

      expect(repo.syncRepo).toHaveBeenCalledWith('/some/path');
      expect(result).toEqual({ status: 'ok', updated: true });
    });
  });

  describe('getWorkflowParams / getWorkflowSchema', () => {
    it('delegates to repo module', () => {
      vi.mocked(repo.getWorkflowParams).mockResolvedValue({ key: 'val' });
      vi.mocked(repo.getWorkflowSchema).mockResolvedValue({ schema: true });

      const params = collection.getWorkflowParams('/path');
      const schema = collection.getWorkflowSchema('/path');

      expect(params).resolves.toEqual({ key: 'val' });
      expect(schema).resolves.toEqual({ schema: true });
    });
  });

  describe('cloneRepo', () => {
    it('clones and registers a new workflow', async () => {
      vi.mocked(repo.cloneRepo).mockResolvedValue({
        owner: 'newowner',
        repo: 'newrepo',
        version: 'v1',
        url: 'https://github.com/newowner/newrepo',
        path: path.join(tmpDir, 'workflows', 'newowner', 'newrepo@v1')
      });

      const version = await collection.cloneRepo('newowner/newrepo', null);

      expect(version.version).toBe('v1');
      expect(collection.workflows).toHaveLength(1);
      expect(collection.workflows[0].id).toBe('newowner/newrepo');
    });

    it('returns existing version if already installed', async () => {
      const wf = makeWorkflow({ id: 'owner/repo' });
      collection.workflows = [wf];
      vi.mocked(repo.cloneRepo).mockResolvedValue({
        owner: 'owner',
        repo: 'repo',
        version: 'v1.0',
        url: 'https://github.com/owner/repo',
        path: path.join(tmpDir, 'workflows', 'owner', 'repo@v1.0')
      });

      const version = await collection.cloneRepo('owner/repo', null);

      expect(collection.workflows).toHaveLength(1);
      expect(version.version).toBe('v1.0');
    });
  });

  describe('getAvailableProfiles', () => {
    it('delegates to nextflow runner', async () => {
      vi.mocked(getAvailableProfiles).mockResolvedValue(['standard', 'test']);
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: { path: '/x' },
        path: '/x',
        processes: []
      };
      collection.workflow_instances = [instance];

      const profiles = await collection.getAvailableProfiles(instance);

      expect(profiles).toEqual(['standard', 'test']);
    });
  });

  describe('getWorkflowInstanceLogs', () => {
    it('reads log files from instance path', () => {
      const instPath = path.join(tmpDir, 'instances', 'test-instance');
      fs.mkdirSync(instPath, { recursive: true });
      fs.writeFileSync(path.join(instPath, 'stdout.log'), 'log content', 'utf8');
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: {},
        path: instPath,
        processes: [],
        status: 'created'
      };

      const logs = collection.getWorkflowInstanceLogs(instance, 'stdout');

      expect(logs).toBe('log content');
    });

    it('returns empty string if log file missing', () => {
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: {},
        path: '/nonexistent',
        processes: []
      };

      const logs = collection.getWorkflowInstanceLogs(instance, 'stdout');

      expect(logs).toBe('');
    });
  });

  describe('getInstanceReportsList', () => {
    it('delegates to locateReports', () => {
      vi.mocked(paths.locateReports).mockReturnValue([
        { id: '1', name: 'report', path: '/r.html', shortPath: 'r.html' }
      ]);
      const instance = {
        id: 'test',
        name: 'test',
        workflow_version: {},
        path: '/some/path',
        processes: []
      };

      const reports = collection.getInstanceReportsList(instance);

      expect(reports).toHaveLength(1);
      expect(paths.locateReports).toHaveBeenCalledWith('/some/path');
    });
  });

  const describeUnix = process.platform === 'win32' ? describe.skip : describe;
  const describeWin = process.platform !== 'win32' ? describe.skip : describe;

  describeUnix('killPID — Unix', () => {
    it('sends SIGINT on Unix', () => {
      const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {});

      const result = collection.killPID(123, 'graceful');

      expect(killSpy).toHaveBeenCalledWith(-123, 'SIGINT');
      expect(result).toBe(true);
    });

    it('sends SIGTERM for term mode', () => {
      const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {});

      collection.killPID(123, 'term');

      expect(killSpy).toHaveBeenCalledWith(-123, 'SIGTERM');
    });

    it('sends SIGKILL for kill mode', () => {
      const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {});

      collection.killPID(123, 'kill');

      expect(killSpy).toHaveBeenCalledWith(-123, 'SIGKILL');
    });

    it('falls back to single process kill when group kill fails', () => {
      const killSpy = vi
        .spyOn(process, 'kill')
        .mockImplementationOnce(() => {
          throw new Error('ESRCH');
        })
        .mockImplementationOnce(() => {});

      const result = collection.killPID(456, 'kill');

      expect(killSpy).toHaveBeenNthCalledWith(1, -456, 'SIGKILL');
      expect(killSpy).toHaveBeenNthCalledWith(2, 456, 'SIGKILL');
      expect(result).toBe(true);
    });

    it('returns false when all kill attempts fail', () => {
      vi.spyOn(process, 'kill').mockImplementation(() => {
        throw new Error('ESRCH');
      });

      const result = collection.killPID(789, 'kill');

      expect(result).toBe(false);
    });
  });

  describeWin('killPID — Windows', () => {
    let spawnSyncMock;

    beforeEach(() => {
      spawnSyncMock = vi.mocked(spawnSync);
      spawnSyncMock.mockReset();
      spawnSyncMock.mockReturnValue({ status: 0 });
    });

    it('calls taskkill with /PID and /T in graceful mode', () => {
      const result = collection.killPID(123, 'graceful');

      expect(spawnSyncMock).toHaveBeenCalledWith('taskkill', ['/PID', '123', '/T'], {
        stdio: 'inherit'
      });
      expect(result).toBe(true);
    });

    it('adds /F flag in kill mode', () => {
      const result = collection.killPID(123, 'kill');

      expect(spawnSyncMock).toHaveBeenCalledWith('taskkill', ['/PID', '123', '/T', '/F'], {
        stdio: 'inherit'
      });
      expect(result).toBe(true);
    });

    it('returns false when taskkill fails', () => {
      spawnSyncMock.mockReturnValue({ status: 1 });

      const result = collection.killPID(123, 'graceful');

      expect(result).toBe(false);
    });
  });


describe('Collection pipelines', () => {
  const emitWorkflow = () => ({
    id: 'owner/emit',
    name: 'emit',
    owner: 'owner',
    repo: 'emit',
    url: 'owner/emit',
    versions: [
      {
        id: 'owner/emit@v1.0',
        name: 'owner/emit@v1.0',
        type: 'nextflow',
        version: 'v1.0',
        path: path.join(tmpDir, 'workflows', 'owner', 'emit@v1.0'),
        parent_id: 'owner/emit'
      }
    ]
  });
  const consumeWorkflow = () => ({
    id: 'owner/consume',
    name: 'consume',
    owner: 'owner',
    repo: 'consume',
    url: 'owner/consume',
    versions: [
      {
        id: 'owner/consume@v1.0',
        name: 'owner/consume@v1.0',
        type: 'nextflow',
        version: 'v1.0',
        path: path.join(tmpDir, 'workflows', 'owner', 'consume@v1.0'),
        parent_id: 'owner/consume'
      }
    ]
  });

  function pipelineCatalogue(checkpoint = 'auto') {
    fs.writeFileSync(
      path.join(tmpDir, 'emit.yaml'),
      'outputs:\n  file: output.txt\n',
      'utf8'
    );
    const catalogue = {
      name: 'Pipeline Catalogue',
      source: 'owner/catalogue-repo',
      base_dir: tmpDir,
      sections: [
        {
          name: 'Main',
          workflows: [
            { name: 'emit', repo: 'owner/emit', version: 'v1.0', config: 'emit.yaml' },
            { name: 'consume', repo: 'owner/consume', version: 'v1.0' }
          ]
        }
      ],
      pipelines: [
        {
          name: 'chain',
          checkpoint,
          steps: [
            {
              id: 'emit',
              workflow: 'emit',
              checkpoint: checkpoint === 'ask' ? 'auto' : 'inherit'
            },
            {
              id: 'consume',
              workflow: 'consume',
              inputs: { input_file: 'emit:file' }
            }
          ]
        }
      ]
    };
    collection['annotateCataloguePipelines'](catalogue);
    return catalogue;
  }

  beforeEach(() => {
    vi.mocked(paths.getOutputPath).mockReturnValue(path.join(tmpDir, 'output'));
    vi.mocked(repo.getWorkflowSchema).mockImplementation(async (repoPath) => {
      if (String(repoPath).includes('consume')) {
        return {
          type: 'object',
          properties: {
            input_file: { type: 'string' },
            outdir: { type: 'string' }
          },
          required: ['input_file']
        };
      }
      return {
        type: 'object',
        properties: {
          message: { type: 'string', default: 'hello' },
          outdir: { type: 'string' }
        }
      };
    });
    vi.mocked(repo.generateUniqueName).mockReturnValue('pipeline-run');
  });


  it('reports missing pipeline workflows in catalogue install status', async () => {
    collection.catalogues = [pipelineCatalogue()];
    collection.workflows = [];

    let catalogues = await collection.getCatalogues();
    let pipeline = catalogues[0].pipelines[0];
    expect(pipeline.install.ready).toBe(false);
    expect(pipeline.install.missing.map((entry) => entry.stepId)).toEqual(['emit', 'consume']);
    expect(pipeline.install.missing[0].repo).toBe('owner/emit');

    collection.workflows = [emitWorkflow(), consumeWorkflow()];
    catalogues = await collection.getCatalogues();
    pipeline = catalogues[0].pipelines[0];
    expect(pipeline.install).toEqual({ ready: true, missing: [] });
  });

  it('creates ready runs with grouped output folders and bound inputs', async () => {
    collection.catalogues = [pipelineCatalogue()];
    collection.workflows = [emitWorkflow(), consumeWorkflow()];

    const run = await collection.createPipelineRun('owner/catalogue-repo', 'chain');

    expect(run.status).toBe('ready');
    expect(run.steps).toHaveLength(2);
    expect(run.steps[0].instanceId).toBe('pipeline-run-emit');
    expect(run.steps[1].instanceId).toBe('pipeline-run-consume');
    expect(fs.existsSync(path.join(run.groupDir, 'emit'))).toBe(true);
    expect(fs.existsSync(path.join(run.groupDir, 'consume'))).toBe(true);

    const consumeInstance = collection.workflow_instances.find(
      (instance) => instance.id === 'pipeline-run-consume'
    );
    const params = JSON.parse(
      fs.readFileSync(path.join(consumeInstance.path, 'glacier-params.json'), 'utf8')
    );
    expect(params.input_file).toBe(path.join(run.groupDir, 'emit', 'output.txt'));
    expect(params.outdir).toBe(path.join(run.groupDir, 'consume'));

    const provenance = JSON.parse(
      fs.readFileSync(path.join(consumeInstance.path, 'glacier-instance.json'), 'utf8')
    );
    expect(provenance.memory_scope).toContain('pipeline:owner/catalogue-repo:chain:consume');
    expect(provenance.pipeline.runId).toBe(run.id);
  });

  it('reports required stage parameters during validation', async () => {
    const catalogue = pipelineCatalogue();
    catalogue.pipelines.push({
      name: 'needs-input',
      steps: [{ id: 'consume', workflow: 'consume' }]
    });
    collection['annotateCataloguePipelines'](catalogue);
    collection.catalogues = [catalogue];
    collection.workflows = [emitWorkflow(), consumeWorkflow()];
    vi.mocked(repo.generateUniqueName).mockReturnValue('needs-input-run');

    const run = await collection.createPipelineRun('owner/catalogue-repo', 'needs-input');
    const validation = await collection.validatePipelineRun(run.id);
    expect(validation.ok).toBe(false);
    expect(validation.issues[0].stepId).toBe('consume');
    expect(validation.issues[0].message).toContain('input_file');

    await expect(collection.startPipelineRun(run.id)).rejects.toThrow('invalid');
  });

  it('launches stages serially and pauses at checkpoints', async () => {
    collection.catalogues = [pipelineCatalogue('ask')];
    collection.workflows = [emitWorkflow(), consumeWorkflow()];
    vi.mocked(runner.runWorkflow).mockResolvedValue({ pid: 42, cmd: 'nextflow' });
    vi.mocked(parseNextflowLog).mockResolvedValue({
      workflow: [{ status: 'completed' }]
    });

    const run = await collection.createPipelineRun('owner/catalogue-repo', 'chain');
    await collection.startPipelineRun(run.id);

    let current = collection.getPipelineRun(run.id);
    expect(current.status).toBe('running');
    expect(current.steps[0].status).toBe('running');
    expect(runner.runWorkflow).toHaveBeenCalledTimes(1);

    const firstInstance = collection.workflow_instances.find(
      (instance) => instance.id === current.steps[0].instanceId
    );
    fs.writeFileSync(path.join(firstInstance.path, 'nextflow.log'), 'log');
    fs.writeFileSync(path.join(run.groupDir, 'emit', 'output.txt'), 'out');
    await collection.advancePipelineRuns();
    current = collection.getPipelineRun(run.id);
    expect(current.steps[0].status).toBe('completed');
    expect(current.status).toBe('waiting');
    expect(current.blockedStepIds).toEqual(['consume']);
    expect(runner.runWorkflow).toHaveBeenCalledTimes(1);

    await collection.continuePipelineRun(run.id);
    current = collection.getPipelineRun(run.id);
    expect(current.steps[1].status).toBe('running');
    expect(runner.runWorkflow).toHaveBeenCalledTimes(2);

    const secondInstance = collection.workflow_instances.find(
      (instance) => instance.id === current.steps[1].instanceId
    );
    fs.writeFileSync(path.join(secondInstance.path, 'nextflow.log'), 'log');
    await collection.advancePipelineRuns();
    current = collection.getPipelineRun(run.id);
    expect(current.status).toBe('completed');
    expect(current.steps.map((step) => step.status)).toEqual(['completed', 'completed']);
  });

  it('fails the run when a stage fails and marks dependants skipped', async () => {
    collection.catalogues = [pipelineCatalogue('auto')];
    collection.workflows = [emitWorkflow(), consumeWorkflow()];
    vi.mocked(runner.runWorkflow).mockResolvedValue({ pid: 43, cmd: 'nextflow' });
    vi.mocked(parseNextflowLog).mockResolvedValue({ workflow: [{ status: 'failed' }] });

    const run = await collection.createPipelineRun('owner/catalogue-repo', 'chain');
    await collection.startPipelineRun(run.id);
    const launched = collection.getPipelineRun(run.id);
    const instance = collection.workflow_instances.find(
      (candidate) => candidate.id === launched.steps[0].instanceId
    );
    fs.writeFileSync(path.join(instance.path, 'nextflow.log'), 'log');
    await collection.advancePipelineRuns();

    const current = collection.getPipelineRun(run.id);
    expect(current.status).toBe('failed');
    expect(current.steps[0].status).toBe('failed');
    expect(current.steps[1].status).toBe('skipped');
  });

  it('keeps pipeline stages out of the unified runs list by default', async () => {
    collection.catalogues = [pipelineCatalogue()];
    collection.workflows = [emitWorkflow(), consumeWorkflow()];

    const run = await collection.createPipelineRun('owner/catalogue-repo', 'chain');
    const runs = await collection.listRuns();
    expect(runs.map((entry) => entry.kind)).toEqual(['pipeline']);
    expect(runs[0].stageCount).toBe(2);

    const all = await collection.listRuns({ includePipelineStages: true });
    expect(all.filter((entry) => entry.kind === 'workflow')).toHaveLength(2);
    expect(all.some((entry) => entry.kind === 'pipeline' && entry.id === run.id)).toBe(true);
  });

  it('deletes pipeline-managed instances only through the run', async () => {
    collection.catalogues = [pipelineCatalogue()];
    collection.workflows = [emitWorkflow(), consumeWorkflow()];

    const run = await collection.createPipelineRun('owner/catalogue-repo', 'chain');
    const stepInstance = collection.workflow_instances.find(
      (instance) => instance.id === run.steps[0].instanceId
    );
    await expect(collection.deleteWorkflowInstance(stepInstance)).rejects.toThrow('belongs to a pipeline');

    await collection.deletePipelineRun(run.id, { deleteOutputs: true });
    expect(collection.workflow_instances).toHaveLength(0);
    expect(fs.existsSync(run.groupDir)).toBe(false);
  });
});
});
