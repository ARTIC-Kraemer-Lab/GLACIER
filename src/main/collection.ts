// Main Collection store for workflows and instances

import path from 'path';
import os from 'os';
import fs from 'fs';
import { spawnSync, execSync } from 'child_process';
import * as safeFs from './safe-fs.js';
import { IRepo, IRepoVersions } from './types.js';
import { getShell } from './shell.js';
import { generateUniqueName } from './repo.js';
import {
  cloneRepo,
  ICloneRepo,
  getRepoTags,
  getRepoBranches,
  getRemoteBranchHeads,
  getRepoBranch,
  getRepoHeadCommit,
  parseRepoUrl,
  resolveRepoVersion,
  remoteFileExists,
  sortTagsBySemver
} from './repo.js';
import { runWorkflow } from './runner.js';
import { getEnvironmentStatus, performEnvironmentAction } from '../runners/environment.js';
import { ProcessDescriptor, WorkflowStatus } from '../types/types.js';
import {
  syncRepo,
  getWorkflowParams,
  getWorkflowSchema,
  isValidWorkflowRepo as checkIsValidWorkflowRepo
} from './repo.js';
import {
  getConfigPath,
  getDocumentsPath,
  getOutputPath,
  getStoreDirPath,
  locateReports,
  getDefaultConfigDir,
  getDefaultDocumentsDir
} from './paths.js';
import { settings, StoreSchema } from './settings.js';
import { importShard, queryShardStatus } from './shard.js';
import { collectDebugReport, DebugReportAppLog, DebugReportInstance } from './diagnostics.js';
import { getBackendLogs } from './app-log.js';
import {
  applySchemaOverrides,
  extractSchemaDefaults,
  loadCatalogueConfig
} from './catalogue-config.js';
import { StopManager } from './stop.js';
import { StopMode, StopStatus } from '../types/stop.js';
import {
  CatalogueConfigFile,
  CatalogueEntryRef,
  InstanceConfig,
  InstanceProvenance
} from '../types/catalogue.js';
import {
  CataloguePipeline,
  PipelineCheckpointMode,
  PipelineCreateOptions,
  PipelineRun,
  PipelineStepRun,
  PipelineValidationIssue,
  PipelineValidationResult,
  RunSummary
} from '../types/pipeline.js';
import {
  outputExists,
  parseOutputRef,
  pipelineDependencies,
  resolvePipelineInputRef,
  resolvePipelineInputs,
  validatePipelineDefinition
} from './pipeline-config.js';
import Ajv from 'ajv';

// Should remove imports from specific runners
import { getAvailableProfiles } from '../runners/nextflow/nextflow.js';
import { parseNextflowLog } from '../runners/nextflow/nf-parse.js';
//

const instance_database_file = 'instances.json';
const pipeline_database_file = 'pipelines.json';
const PIPELINE_DATABASE_VERSION = 1;
/** How often the in-process pipeline engine checks for progress. */
const PIPELINE_TICK_MS = 3000;

const pipelineValidator = new Ajv({
  allErrors: true,
  strict: false,
  validateFormats: false
});
/**
 * Layout version of the instance database. Bumped when the on-disk shape
 * changes; every writer re-serialises the whole parsed object, so an older
 * build preserves this key rather than stripping it. Compaction is skipped for
 * databases written by a newer build.
 */
const INSTANCE_DATABASE_VERSION = 2;
/** How long a manual stop waits for the process (or container) to exit */
const CANCEL_TIMEOUT_MS = 10_000;

export interface Catalogue {
  name: string;
  source: string;
  description?: string;
  icon?: string;
  base_dir?: string;
  scheme?: Record<string, string>;
  scheme_url?: string;
  sections: CatalogueSection[];
  pipelines?: CataloguePipeline[];
}

export interface CatalogueSection {
  name: string;
  description?: string;
  icon?: string;
  scheme?: Record<string, string>;
  workflows: CatalogueWorkflow[];
  hidden?: boolean;
}

export interface CatalogueParseError {
  source: string;
  error: string;
}

export interface CatalogueWorkflow {
  name: string;
  repo: string;
  version?: string;
  /** Optional display-only context for the workflow card */
  description?: string;
  hidden?: boolean;
  parameters?: Record<string, any>;
  /** Optional schema override file inside the catalogue repository */
  config?: string;
  /** Populated during parsing when the override file cannot be loaded */
  config_error?: string;
  /** Source remote for offline-imported (shard) workflows, used for update checks */
  url?: string;
}

export enum IWorkflowType {
  NEXTFLOW = 'nextflow',
  SNAKEMAKE = 'snakemake',
  DOCKER = 'docker'
}

// A specific version (github tag) of a workflow
export interface IWorkflowVersion {
  id: string;
  name: string;
  type: IWorkflowType;
  version: string | undefined; // github tag, undefined for local
  path: string;
  parent_id: string; // reference to parent workflow
  sourceVersion?: string; // original catalogue version request ('latest' or specific tag)
}

class WorkflowVersion implements IWorkflowVersion {
  id: string;
  name: string;
  type: IWorkflowType;
  version: string | undefined;
  path: string;
  parent_id: string; // reference to parent workflow
  sourceVersion?: string;

  constructor({ id, name, type, version, path, parent_id, sourceVersion }: IWorkflowVersion) {
    this.id = id;
    this.name = name;
    this.type = type;
    this.version = version;
    this.path = path;
    this.parent_id = parent_id;
    this.sourceVersion = sourceVersion;
  }
}

// Generally a repository, which can support multiple versions
export interface IWorkflow {
  id: string;
  name: string;
  owner: string;
  repo: string;
  url: string;
  versions: WorkflowVersion[];
}

class Workflow implements IWorkflow {
  id: string;
  name: string;
  owner: string;
  repo: string;
  url: string;
  versions: WorkflowVersion[];

  constructor(wf: IWorkflow) {
    this.id = wf.id;
    this.name = wf.name;
    this.owner = wf.owner;
    this.repo = wf.repo;
    this.url = wf.url;
    this.versions = wf.versions;
  }
}

export interface IWorkflowParams {
  [key: string]: any;
}

// A specific instance of a workflow
export interface IWorkflowInstance {
  id: string;
  name: string;
  workflow_version: WorkflowVersion;
  path: string;
  params?: IWorkflowParams;
  status?: string;
  /** Computed by listWorkflowInstances */
  progress?: number;
  launch_time?: string;
  last_update?: string;
  hidden?: boolean;
  /** True for an in-memory instance that has not been written to disk yet */
  draft?: boolean;
}

class WorkflowInstance implements IWorkflowInstance {
  id: string;
  name: string;
  workflow_version: WorkflowVersion;
  path: string;
  params?: IWorkflowParams;
  status: string;
  progress?: number;
  launch_time?: string;
  last_update?: string;
  hidden?: boolean;
  draft?: boolean;

  processes: ProcessDescriptor[] = [];

  constructor({
    id,
    name,
    workflow_version,
    path,
    status = 'created',
    params = {},
    hidden,
    draft
  }: IWorkflowInstance) {
    this.id = id;
    this.name = name;
    this.workflow_version = workflow_version;
    this.path = path;
    this.params = params;
    this.status = status;
    this.hidden = hidden;
    this.draft = draft;
  }

  attachProcess(desc: ProcessDescriptor) {
    this.processes.push(desc);
  }

  /** Record when the current run was spawned, so stale logs can be ignored. */
  markLaunched() {
    this._launchedAt = Date.now();
  }

  /** True when the newest log predates the current run. */
  hasStaleLog(): boolean {
    if (this._launchedAt === null) return false;
    const mtime = this.getProgressLogMtime();
    return mtime !== null && mtime < this._launchedAt;
  }

  private _launchedAt: number | null = null;

  /** Modification time of the newest nextflow log, or null when there is none. */
  getProgressLogMtime(): number | null {
    const logFile = this.newestLogFile();
    if (!logFile) return null;
    try {
      return fs.statSync(logFile).mtimeMs;
    } catch {
      return null;
    }
  }

  /**
   * Newest nextflow log (handles rotation: nextflow.log, nextflow.log.1, ...),
   * or null when the instance has no log yet.
   */
  private newestLogFile(): string | null {
    if (!fs.existsSync(this.path)) return null;
    let newest: string | null = null;
    let newestMtime = -1;
    for (const entry of fs.readdirSync(this.path)) {
      if (!entry.startsWith('nextflow.log')) continue;
      try {
        const mtime = fs.statSync(path.join(this.path, entry)).mtimeMs;
        if (mtime > newestMtime) {
          newestMtime = mtime;
          newest = path.join(this.path, entry);
        }
      } catch {
        /* file disappeared between readdir and stat */
      }
    }
    return newest;
  }

  async getProgress(): Promise<Record<string, any>> {
    // Read the most recent nextflow.log (handles rotation: nextflow.log, nextflow.log.1, ...)
    const logFile = this.newestLogFile();
    if (logFile) {
      return await parseNextflowLog(logFile);
    }
    return { status: 'No log file found' };
  }

  async getStatus(): Promise<string> {
    const progress = await this.getProgress();
    const workflow_progress = progress?.workflow;
    // get status of last item
    if (workflow_progress && workflow_progress.length > 0) {
      const last = workflow_progress[workflow_progress.length - 1];
      if (last.status) {
        return last.status;
      }
    }
    return 'unknown';
  }

  getProgressPercent(): number {
    const progressData = this._cachedProgress;
    if (!progressData?.group) return 0;
    const count = countProcesses(progressData.group);
    return count.total > 0 ? Math.round((count.completed / count.total) * 100) : 0;
  }

  getLaunchTime(instanceDb: any): string | undefined {
    if (!instanceDb?.runs) return undefined;
    const run = instanceDb.runs.find((r: any) => r.id === this.id);
    const entries: any[] = run?.runs;
    if (!entries?.length) return undefined;
    // A run is recorded as a contiguous block of 'running' entries: one when the
    // workflow is launched, then one per status poll until it terminates.
    // Elapsed time is relative to the *latest* run, so walk backwards to the
    // start of the newest block rather than reporting the first launch.
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i]?.status === 'running' && entries[i - 1]?.status !== 'running') {
        return entries[i].datetime || undefined;
      }
    }
    // The initial 'created' record is not a launch. Legacy databases have no
    // status field on run entries, so anything not explicitly 'created' is
    // treated as a launch.
    const launch = entries.find((e: any) => e?.status !== 'created');
    return launch?.datetime || undefined;
  }

  getLastUpdateTime(): string | undefined {
    if (!this._cachedProgress) return undefined;
    const progress = this._cachedProgress;
    let latest: string | undefined;
    const consider = (ts: string | undefined) => {
      if (ts && (!latest || ts > latest)) latest = ts;
    };
    // Walk process tree for ISO 8601 timestamps only
    // Note: p.time and entry.time are raw nextflow log prefixes (e.g. "Apr-01 12:34:56")
    // and must NOT be compared as ISO 8601 strings — they can produce incorrect ordering
    // or parse to the same value as launch_time.
    const walk = (items: any[]) => {
      for (const item of items) {
        consider(item.last_update);
        for (const p of item.process || []) {
          consider(p.last_update);
        }
        if (item.group?.length) walk(item.group);
      }
    };
    walk(progress.group || []);
    // Fallback: use nextflow.log modification time if tree had no ISO timestamps
    if (!latest) {
      try {
        if (fs.existsSync(this.path)) {
          const candidates = fs
            .readdirSync(this.path)
            .filter((f) => f.startsWith('nextflow.log'))
            .map((f) => ({
              name: f,
              mtime: fs.statSync(path.join(this.path, f)).mtimeMs
            }))
            .sort((a, b) => b.mtime - a.mtime);
          if (candidates.length > 0) {
            latest = new Date(candidates[0].mtime).toISOString();
          }
        }
      } catch {}
    }
    return latest;
  }

  private _cachedProgress: Record<string, any> | null = null;

  setCachedProgress(data: Record<string, any> | null) {
    this._cachedProgress = data;
  }
}

const STATUS_PRIORITY: Record<string, number> = {
  completed: 4,
  error: 3,
  submitted: 2,
  starting: 1,
  created: 0
};

function countProcesses(groups: any[]): { total: number; completed: number } {
  const allProcesses = new Map<string, string>();
  const walk = (items: any[]) => {
    for (const item of items) {
      for (const p of item.process || []) {
        const priority = STATUS_PRIORITY[p.status] ?? -1;
        const existingStatus = allProcesses.get(p.full_name);
        const existingPriority =
          existingStatus !== undefined ? (STATUS_PRIORITY[existingStatus] ?? -1) : -1;
        if (priority >= existingPriority) {
          allProcesses.set(p.full_name, p.status);
        }
      }
      if (item.group?.length) walk(item.group);
    }
  };
  walk(groups);
  let completed = 0;
  for (const status of allProcesses.values()) {
    if (status === 'completed') completed++;
  }
  return { total: allProcesses.size, completed };
}

function findStoreDirKey(schema: Record<string, any>): string | null {
  const storeDirKeys = ['store_dir', 'storedir', 'store-dir'];
  const props = schema?.properties ?? {};
  for (const key of storeDirKeys) {
    if (key in props) return key;
  }
  const defs = schema?.$defs || schema?.definitions || {};
  for (const defKey of Object.keys(defs)) {
    const defProps = defs[defKey]?.properties ?? {};
    for (const key of storeDirKeys) {
      if (key in defProps) return key;
    }
  }
  return null;
}

function findOutdirKey(schema: Record<string, any>): string | null {
  const outdirKeys = ['outdir', 'outputDir', 'output_dir'];
  const props = schema?.properties ?? {};
  for (const key of outdirKeys) {
    if (key in props) return key;
  }
  const defs = schema?.$defs || schema?.definitions || {};
  for (const defKey of Object.keys(defs)) {
    const defProps = defs[defKey]?.properties ?? {};
    for (const key of outdirKeys) {
      if (key in defProps) return key;
    }
  }
  return null;
}

// Singleton class
export class Collection {
  // --- Class management --------------------------------------------------------------
  // Ensure a singleton instance that can be referenced from anywhere

  private static singleton: Collection; // single instance of class

  // private constructor to prevent direct instantiation
  private constructor() {
    this.root_path = getConfigPath();
    this.documents_root_path = getDocumentsPath();
  }

  // Method to get the singleton instance
  static getInstance(): Collection {
    if (!Collection.singleton) {
      Collection.singleton = new Collection();
    }
    return Collection.singleton;
  }

  // --- Data --------------------------------------------------------------------------

  root_path: string = '';
  documents_root_path: string = '';
  starting_up: boolean = true;
  private _resourceRoot: string | undefined = undefined;

  catalogues: Catalogue[] = [];
  catalogueParseErrors: CatalogueParseError[] = [];
  workflows: Workflow[] = [];
  workflow_instances: WorkflowInstance[] = [];
  pipeline_runs: PipelineRun[] = [];
  private stopManager = new StopManager();
  private pipelineTimer: NodeJS.Timeout | null = null;
  private pipelineAdvancing = false;

  installable_repos: IRepoVersions[] = [];

  // --- Convenience setters/getters ---------------------------------------------------

  get workflow_path(): string {
    return path.join(this.root_path, 'workflows');
  }

  get containers_path(): string {
    return path.join(this.root_path, 'containers');
  }

  get instances_path(): string {
    return path.join(this.documents_root_path, 'instances');
  }

  get catalogues_path(): string {
    return path.join(this.root_path, 'catalogues');
  }

  get resourceRoot(): string | undefined {
    return this._resourceRoot;
  }

  // --- Logic -------------------------------------------------------------------------

  async init(resourceRoot?: string): Promise<Record<string, boolean>> {
    this._resourceRoot = resourceRoot;
    // Re-read paths from store in case they were changed
    this.root_path = getConfigPath();
    this.documents_root_path = getDocumentsPath();

    // Clean up stale temp files from previous crashes
    this.cleanupTempFiles();

    // Check path existence BEFORE parseCollection (which auto-creates dirs)
    const missing: Record<string, boolean> = {
      config: !this.root_path || !safeFs.existsSync(this.root_path),
      documents: !this.documents_root_path || !safeFs.existsSync(this.documents_root_path)
    };

    if (process.versions?.electron !== undefined && !safeFs.existsSync(this.catalogues_path)) {
      if (resourceRoot) {
        const manifestPath = path.join(resourceRoot, 'manifest.json');
        if (safeFs.existsSync(manifestPath)) {
          await this.importManifest(manifestPath);
        }
      }
    }
    await this.parseCollection();
    this.startPipelineEngine();
    this.starting_up = false;
    return missing;
  }

  /** Remove stale .tmp files left behind by interrupted transactional writes */
  private cleanupTempFiles() {
    const dbPath = path.join(this.root_path, instance_database_file);
    const tmpPath = dbPath + '.tmp';
    safeFs.rmSync(tmpPath, { force: true });
  }

  getDefaultPaths(): Record<string, string> {
    return {
      config: getDefaultConfigDir(),
      documents: getDefaultDocumentsDir()
    };
  }

  getMissingPaths(): Record<string, boolean> {
    return {
      config: !this.root_path || !safeFs.existsSync(this.root_path),
      documents: !this.documents_root_path || !safeFs.existsSync(this.documents_root_path)
    };
  }

  /**
   * Check the integrity of core paths and state, returning a list of issues.
   * Does not mutate state — call repairState() to fix issues.
   */
  async integrityCheck(): Promise<{
    ok: boolean;
    issues: Array<{ severity: 'error' | 'warning'; message: string }>;
  }> {
    const issues: Array<{ severity: 'error' | 'warning'; message: string }> = [];

    // Core paths
    if (!this.root_path || !safeFs.existsSync(this.root_path)) {
      issues.push({ severity: 'error', message: `Config path does not exist: ${this.root_path}` });
    }
    if (!this.documents_root_path || !safeFs.existsSync(this.documents_root_path)) {
      issues.push({
        severity: 'error',
        message: `Documents path does not exist: ${this.documents_root_path}`
      });
    }
    if (!safeFs.existsSync(this.workflow_path)) {
      issues.push({
        severity: 'warning',
        message: `Workflows path does not exist: ${this.workflow_path}`
      });
    }
    if (!safeFs.existsSync(this.instances_path)) {
      issues.push({
        severity: 'warning',
        message: `Instances path does not exist: ${this.instances_path}`
      });
    }

    // Instance database integrity
    const dbPath = path.join(this.root_path, instance_database_file);
    if (safeFs.existsSync(dbPath)) {
      const raw = safeFs.readFileSync(dbPath);
      if (!raw.ok) {
        issues.push({
          severity: 'error',
          message: `Cannot read instance database: ${raw.error.message}`
        });
      } else {
        try {
          const db = JSON.parse(raw.data);
          if (!db?.runs || !Array.isArray(db.runs)) {
            issues.push({ severity: 'error', message: 'Instance database has invalid structure' });
          }
        } catch {
          issues.push({
            severity: 'error',
            message: 'Instance database is corrupt (invalid JSON)'
          });
        }
      }
    }

    // Orphaned .tmp files
    const tmpPath = dbPath + '.tmp';
    if (safeFs.existsSync(tmpPath)) {
      issues.push({ severity: 'warning', message: `Stale temp file found: ${tmpPath}` });
    }

    // Running processes consistency
    for (const inst of this.workflow_instances) {
      if (inst.processes.length > 0) {
        for (const desc of inst.processes) {
          const alive = await this.verifyProcess(desc);
          if (!alive) {
            issues.push({
              severity: 'warning',
              message: `Instance ${inst.id} has stale process (PID ${desc.pid})`
            });
          }
        }
      }
      if (!safeFs.existsSync(inst.path)) {
        issues.push({
          severity: 'warning',
          message: `Instance ${inst.id} path missing: ${inst.path}`
        });
      }
    }

    return { ok: issues.filter((i) => i.severity === 'error').length === 0, issues };
  }

  /**
   * Attempt to repair common state inconsistencies.
   * Recreates missing core directories and cleans up stale temp files.
   */
  async repairState(): Promise<{ repaired: string[]; failed: string[] }> {
    const repaired: string[] = [];
    const failed: string[] = [];

    // Recreate missing core directories
    for (const [label, dir] of [
      ['config', this.root_path],
      ['documents', this.documents_root_path],
      ['workflows', this.workflow_path],
      ['instances', this.instances_path],
      ['catalogues', this.catalogues_path]
    ] as [string, string][]) {
      if (dir && !safeFs.existsSync(dir)) {
        const result = safeFs.mkdirSync(dir, { recursive: true });
        if (result.ok) {
          repaired.push(`Created ${label} directory: ${dir}`);
        } else {
          failed.push(`Failed to create ${label} directory ${dir}: ${result.error.message}`);
        }
      }
    }

    // Clean up .tmp files
    const dbPath = path.join(this.root_path, instance_database_file);
    const tmpPath = dbPath + '.tmp';
    if (safeFs.existsSync(tmpPath)) {
      const result = safeFs.rmSync(tmpPath, { force: true });
      if (result.ok) {
        repaired.push(`Removed stale temp file: ${tmpPath}`);
      } else {
        failed.push(`Failed to remove stale temp file ${tmpPath}: ${result.error.message}`);
      }
    }

    // Re-parse collection to resync in-memory state with disk
    try {
      await this.parseCollection();
      repaired.push('Re-parsed collection from disk');
    } catch (err) {
      failed.push(`Failed to re-parse collection: ${err}`);
    }

    return { repaired, failed };
  }

  async parseCollection() {
    this.starting_up = true;
    try {
      this.parseWorkflows();
      this.parseInstallableRepos();
      await this.parseCatalogues();
      await this.revertOrphanedWorkflows();
      await this.parseInstances();
      await this.loadPipelineRuns();
    } finally {
      this.starting_up = false;
    }
  }

  private parseWorkflows() {
    // Clean existing workflows
    this.workflows = [];
    // Hierarchy: root_path/workflows/owner/repo@version/    with version=tag or branch
    this.ensurePathExists(this.workflow_path);
    console.log(`Parsing collection from path: ${this.workflow_path}`);
    const owners = safeFs.readdirSync(this.workflow_path);
    if (!owners.ok) {
      console.warn(`Cannot read workflows directory: ${owners.error.message}`);
      return;
    }
    for (const owner of owners.data) {
      try {
        const ownerPath = path.join(this.workflow_path, owner);
        const ownerStat = safeFs.statSync(ownerPath);
        if (!ownerStat.ok || !ownerStat.data.isDirectory()) continue;
        const repoDirs = safeFs.readdirSync(ownerPath);
        if (!repoDirs.ok) {
          console.warn(`Cannot read directory ${ownerPath}: ${repoDirs.error.message}`);
          continue;
        }
        for (const repo_and_version of repoDirs.data) {
          const version_path = path.join(ownerPath, repo_and_version);
          const verStat = safeFs.statSync(version_path);
          if (!verStat.ok || !verStat.data.isDirectory()) continue;
          const repo = repo_and_version.split('@')[0];
          const version = repo_and_version.split('@')[1];
          // Check for existing workflow and create if not found
          let wf = this.workflows.find((wf) => wf.id === `${owner}/${repo}`);
          if (wf === undefined) {
            wf = new Workflow({
              id: `${owner}/${repo}`,
              name: repo,
              owner: owner,
              repo: repo,
              url: `${owner}/${repo}`,
              versions: []
            } as IWorkflow);
            this.workflows.push(wf);
          }

          // Add version to workflow
          const versionPath = path.join(ownerPath, repo_and_version);
          const versionPostfix = version !== undefined ? `@${version}` : '';
          const type = this.determineWorkflowType(versionPath);
          // Read persisted version metadata for @latest directories
          let actualVersion = version;
          if (version === 'latest') {
            const metaFile = path.join(versionPath, '.glacier-version');
            const metaResult = safeFs.readFileSync(metaFile);
            if (metaResult.ok) {
              actualVersion = metaResult.data.trim();
            }
          }
          wf.versions.push({
            id: `${owner}/${repo}${versionPostfix}`,
            name: `${owner}/${repo}${versionPostfix}`,
            type: type,
            version: actualVersion,
            path: versionPath,
            parent_id: wf.id,
            sourceVersion: version === 'latest' ? 'latest' : undefined
          } as WorkflowVersion);
        }
      } catch (err) {
        console.warn(`Skipping malformed workflow entry ${owner}: ${err}`);
        continue;
      }
    }
  }

  private parseInstallableRepos() {}

  private async parseInstances() {
    // Clean existing instances
    this.workflow_instances = [];
    // Hierarchy: root_path/instances/owner/repo@version/instance_id/
    this.ensurePathExists(this.instances_path);
    console.log(`Parsing instances from path: ${this.instances_path}`);
    const owners = safeFs.readdirSync(this.instances_path);
    if (!owners.ok) {
      console.warn(`Cannot read instances directory: ${owners.error.message}`);
      return;
    }
    for (const owner of owners.data) {
      try {
        const ownerPath = path.join(this.instances_path, owner);
        const ownerStat = safeFs.statSync(ownerPath);
        if (!ownerStat.ok || !ownerStat.data.isDirectory()) continue;
        const repoDirs = safeFs.readdirSync(ownerPath);
        if (!repoDirs.ok) continue;
        for (const repo_and_version of repoDirs.data) {
          const version_path = path.join(ownerPath, repo_and_version);
          const verStat = safeFs.statSync(version_path);
          if (!verStat.ok || !verStat.data.isDirectory()) continue;
          if (!repo_and_version.includes('@')) continue;
          const repo = repo_and_version.split('@')[0];
          const version = repo_and_version.split('@')[1];
          console.log(`Parsing instances for workflow: ${owner}/${repo}@${version}`);
          // Find the corresponding workflow version
          const wf = this.workflows.find((wf) => wf.id === `${owner}/${repo}`);
          if (wf === undefined) {
            console.log(`Workflow ${owner}/${repo} not found for instances, skipping.`);
            continue;
          }
          const wf_version = wf.versions.find((v) => v.version === version);
          if (wf_version === undefined) {
            console.log(
              `Workflow version ${owner}/${repo}@${version} not found for instances, skipping.`
            );
            continue;
          }
          // Parse instances
          const versionPath = path.join(ownerPath, repo_and_version);
          const instanceDirs = safeFs.readdirSync(versionPath);
          if (!instanceDirs.ok) continue;
          for (const instanceDir of instanceDirs.data) {
            const instStat = safeFs.statSync(path.join(versionPath, instanceDir));
            if (!instStat.ok || !instStat.data.isDirectory()) continue;
            const instance = new WorkflowInstance({
              id: instanceDir,
              name: instanceDir,
              workflow_version: wf_version,
              path: path.join(versionPath, instanceDir),
              params: {}
            });
            this.workflow_instances.push(instance);
          }
        }
      } catch (err) {
        console.warn(`Skipping malformed instance entry ${owner}: ${err}`);
        continue;
      }
    }
    // Now that the instance folder tree has been parsed, cross-reference with the
    // instance database that contains process IDs, etc.
    await this.parseInstanceDatabase();
  }

  private async parseInstanceDatabase() {
    const db_path = path.join(this.root_path, instance_database_file);
    if (!safeFs.existsSync(db_path)) {
      console.log('No instance database found.');
      return;
    }
    const raw = safeFs.readFileSync(db_path);
    if (!raw.ok) {
      console.warn(`Cannot read instance database: ${raw.error.message}`);
      return;
    }
    let db: any;
    try {
      db = JSON.parse(raw.data);
    } catch (err) {
      console.error(`Instance database is corrupt, backing up and resetting: ${err}`);
      const backupPath = db_path + '.corrupt.' + Date.now();
      safeFs.renameSync(db_path, backupPath);
      return;
    }
    if (!db?.runs || !Array.isArray(db.runs)) {
      console.warn('Instance database has no valid runs array, resetting.');
      const backupPath = db_path + '.corrupt.' + Date.now();
      safeFs.renameSync(db_path, backupPath);
      return;
    }
    let db_updated = false;
    for (const run of db.runs) {
      const instance = this.workflow_instances.find((inst) => inst.id === run.id);
      if (!instance) {
        const latest_run = run.runs?.length > 0 ? run.runs[run.runs.length - 1] : null;
        // Try new-style processes first, fall back to old-style pids
        const descriptors = this.getDescriptorsFromRun(latest_run);
        for (const desc of descriptors) {
          if (await this.verifyProcess(desc)) {
            // Kill orphan — instance folder gone but process still alive
            if (desc.containerId) {
              try {
                const { docker } = await import('../runners/docker/docker.js');
                const container = docker.getContainer(desc.containerId);
                await container.kill();
              } catch (err) {
                console.error(`Failed to kill orphan container ${desc.containerId}: ${err}`);
              }
            } else {
              this.killPID(desc.pid, 'kill');
            }
            console.log(
              `Instance ${run.id} found in database but not in filesystem, killed orphan process.`
            );
          }
        }
        console.log(`Instance ${run.id} found in database but not in filesystem, removing.`);
        db.runs = db.runs.filter((r: any) => r.id !== run.id);
        db_updated = true;
        continue;
      }
      // Restore hidden flag
      if (run.hidden) {
        instance.hidden = true;
      }
      // Get latest run
      if (run.runs && run.runs.length > 0) {
        const latest_run = run.runs[run.runs.length - 1];
        instance.status = latest_run.status;
        // If running and process descriptors exist, check if still running
        const descriptors = this.getDescriptorsFromRun(latest_run);
        if (latest_run.status === 'running' && descriptors.length > 0) {
          instance.processes = descriptors;
          const alive: ProcessDescriptor[] = [];
          for (const desc of descriptors) {
            const isAlive = await this.verifyProcess(desc);
            if (isAlive) {
              alive.push(desc);
              const tag = desc.containerId
                ? `container ${desc.containerId.slice(0, 12)}`
                : `PID ${desc.pid}`;
              console.log(`Instance ${instance.id} has running ${tag}`);
            } else {
              const tag = desc.containerId
                ? `container ${desc.containerId.slice(0, 12)}`
                : `PID ${desc.pid}`;
              console.log(`Instance ${instance.id} ${tag} is not running, updating status.`);
            }
          }
          instance.processes = alive;
          if (alive.length === 0 && descriptors.length > 0) {
            // All processes dead — update status
            const progress = await instance.getStatus();
            const status = progress || 'closed';
            run.runs.push({
              datetime: new Date().toISOString(),
              processes: [],
              pids: [],
              status: status
            });
            instance.status = status;
            db_updated = true;
          } else if (alive.length !== descriptors.length) {
            // Some processes died. Persist the pruned list: leaving the stale
            // descriptors in the database means dead PIDs (especially legacy
            // pid-only records, which carry no command line for PID-reuse
            // detection) are re-verified — and possibly re-killed — on every
            // subsequent startup.
            latest_run.processes = alive;
            latest_run.pids = alive
              .map((p: ProcessDescriptor) => p.pid)
              .filter((p: number) => p > 0);
            db_updated = true;
          }
        }
      }
    }
    // Collapse the duplicate records left behind by older builds, which recorded
    // a run entry on every status poll. Back up the original file once, before
    // the first compaction, so the pre-upgrade data is recoverable.
    if (this.compactRunEntries(db)) {
      const backupPath = `${db_path}.pre-compaction.bak`;
      if (!safeFs.existsSync(backupPath)) safeFs.writeFileSync(backupPath, raw.data);
      db_updated = true;
    }
    if (db_updated) {
      this.writeInstanceDatabase(db, db_path);
    }
  }

  /**
   * Collapse consecutive run entries that differ only in their timestamp and
   * process snapshot.
   *
   * A run is recorded as a contiguous block of same-status entries, so blocks
   * can be reduced to a single record without losing information: the earliest
   * timestamp is kept (launch detection and elapsed time depend on it) and the
   * most recent process snapshot is retained.
   */
  private compactRunEntries(db: any): boolean {
    // A database written by a newer build has a layout we do not understand.
    if (typeof db?.version === 'number' && db.version > INSTANCE_DATABASE_VERSION) return false;
    let changed = false;
    for (const run of db.runs) {
      if (!Array.isArray(run?.runs) || run.runs.length < 2) continue;
      const compacted: any[] = [];
      for (const entry of run.runs) {
        const prev = compacted[compacted.length - 1];
        if (this.isRedundantRunEntry(prev, entry)) {
          if (entry.processes?.length) prev.processes = entry.processes;
          if (entry.pids?.length) prev.pids = entry.pids;
        } else {
          compacted.push(entry);
        }
      }
      if (compacted.length !== run.runs.length) {
        run.runs = compacted;
        changed = true;
      }
    }
    if (!changed) return false;
    db.version = INSTANCE_DATABASE_VERSION;
    return true;
  }

  /**
   * True when two run entries carry the same information. Entries without a
   * status predate the status field and are never merged. Any field other than
   * the timestamp and process snapshot must match exactly, so an unrecognised
   * field causes the entries to be kept rather than discarded.
   */
  private isRedundantRunEntry(prev: any, entry: any): boolean {
    if (!prev || !entry) return false;
    if (typeof entry.status !== 'string' || prev.status !== entry.status) return false;
    // Undefined keys are omitted by JSON.stringify, leaving the stable fields.
    const stable = (e: any) =>
      JSON.stringify({ ...e, datetime: undefined, processes: undefined, pids: undefined });
    return stable(prev) === stable(entry);
  }

  /** Atomic write to instances DB: write to temp file, then rename */
  private writeInstanceDatabase(db: any, dbPath: string): boolean {
    // Clean up stale temp files from previous crashes
    const tmpPath = dbPath + '.tmp';
    safeFs.rmSync(tmpPath, { force: true });
    const result = safeFs.writeFileSync(tmpPath, JSON.stringify(db, null, 2));
    if (!result.ok) {
      // Try direct write as fallback
      const fallback = safeFs.writeFileSync(dbPath, JSON.stringify(db, null, 2));
      if (!fallback.ok) {
        console.error(`Failed to write instance database: ${fallback.error.message}`);
        return false;
      }
      return true;
    }
    const renameResult = safeFs.renameSync(tmpPath, dbPath);
    if (!renameResult.ok) {
      console.error(`Failed to atomically write instance database: ${renameResult.error.message}`);
      safeFs.rmSync(tmpPath, { force: true });
      return false;
    }
    return true;
  }

  /** Extract ProcessDescriptors from a DB run entry, handling both old and new schema */
  private getDescriptorsFromRun(run: any): ProcessDescriptor[] {
    if (!run) return [];
    // New format
    if (run.processes && Array.isArray(run.processes) && run.processes.length > 0) {
      return run.processes;
    }
    // Legacy format: `pids: number[]`
    if (run.pids && Array.isArray(run.pids) && run.pids.length > 0) {
      return run.pids.map((pid: number) => ({
        pid,
        startTime: run.datetime || undefined
      }));
    }
    return [];
  }

  private printCollection() {
    console.log('Workflows in collection:');
    for (const wf of this.workflows) {
      console.log(`- ${wf.id}`);
      for (const ver of wf.versions) {
        console.log(`  - Version: ${ver.version} at ${ver.path}`);
      }
    }
    console.log('Instances in collection:');
    for (const inst of this.workflow_instances) {
      console.log(`- ${inst.id} (${inst.workflow_version.id}) at ${inst.path}`);
      if (inst.processes.length > 0) {
        const descs = inst.processes
          .map(
            (p) =>
              `${p.pid}${p.containerId ? ' (container:' + p.containerId.slice(0, 12) + ')' : ''}`
          )
          .join(', ');
        console.log(`  - Processes: ${descs}`);
      }
    }
  }

  ensurePathExists(folder: string): boolean {
    if (!this.root_path || !folder) {
      console.error('Root path or workflow path is not set.');
      return false;
    }
    if (!safeFs.existsSync(folder)) {
      const result = safeFs.mkdirSync(folder, { recursive: true });
      if (!result.ok) {
        console.error(`Failed to create directory ${folder}: ${result.error.message}`);
        return false;
      }
    }
    return true;
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  determineWorkflowType(folder: string): IWorkflowType {
    // Placeholder logic, can be improved
    return IWorkflowType.NEXTFLOW;
  }

  getRootPath(): string | null {
    return this.root_path;
  }

  getCollectionsPath(): string | null {
    return this.getRootPath();
  }

  getConfigPath(): string | null {
    return this.root_path;
  }

  getDocumentsPath(): string | null {
    return this.documents_root_path;
  }

  async setConfigPath(path: string) {
    this.root_path = path;
    settings.set('configPath', path);
    await this.parseCollection();
  }

  async setDocumentsPath(path: string) {
    this.documents_root_path = path;
    settings.set('documentsPath', path);
    await this.parseCollection();
  }

  getOutputPath(): string {
    return getOutputPath();
  }

  getStoreDirPath(): string {
    return getStoreDirPath();
  }

  async setOutputPath(path: string) {
    settings.set('outputPath', path);
  }

  async setStoreDirPath(path: string) {
    settings.set('storeDirPath', path);
  }

  /** Resolve a workflow/version pair, throwing when either cannot be found. */
  private resolveWorkflowVersion(
    workflow_id: string,
    version: string
  ): { workflow: Workflow; workflow_version: WorkflowVersion } {
    const { owner, repo } = parseRepoUrl(workflow_id);
    const workflow = this.workflows.find((wf) => wf.id === `${owner}/${repo}`);
    if (!workflow) {
      throw new Error(`Workflow ${workflow_id} not found.`);
    }
    if (!workflow.versions || workflow.versions.length === 0) {
      throw new Error(`Workflow ${workflow_id} has no versions.`);
    }
    let workflow_version: WorkflowVersion | undefined;
    if (version === undefined || version === 'latest') {
      workflow_version =
        workflow.versions.find((v) => v.sourceVersion === 'latest') || workflow.versions[0];
    } else {
      workflow_version = workflow.versions.find((v) => v.version === version);
    }
    if (!workflow_version) {
      throw new Error(`Workflow ${workflow_id} has no version ${version}.`);
    }
    return { workflow, workflow_version };
  }

  /**
   * Locate the catalogue entry the user launched from. When no entry context
   * is available (older clients, user workflows) fall back to the first entry
   * that references the repository, preserving the pre-#355 behaviour.
   */
  private findCatalogueEntry(
    entry: CatalogueEntryRef | undefined,
    workflow_id: string
  ): { catalogue?: Catalogue; section?: CatalogueSection; workflow?: CatalogueWorkflow } {
    if (entry?.catalogue) {
      const catalogue = this.catalogues.find(
        (cat) => cat.source === entry.catalogue || cat.name === entry.catalogue
      );
      if (catalogue) {
        const section =
          (catalogue.sections || []).find((s) => s.name === entry.section) ??
          (catalogue.sections || []).find((s) =>
            (s.workflows || []).some(
              (w) => w.name === entry.workflow || (entry.repo ? w.repo === entry.repo : false)
            )
          );
        const workflow =
          (section?.workflows || []).find((w) => w.name === entry.workflow) ??
          (section?.workflows || []).find((w) => (entry.repo ? w.repo === entry.repo : false));
        if (workflow) return { catalogue, section, workflow };
      }
    }
    for (const catalogue of this.catalogues) {
      for (const section of catalogue.sections || []) {
        const workflow = (section.workflows || []).find((w) => w.repo === workflow_id);
        if (workflow) return { catalogue, section, workflow };
      }
    }
    return {};
  }

  /** Load the schema override file referenced by a catalogue entry, if any. */
  private loadEntryConfig(
    resolved: { catalogue?: Catalogue; workflow?: CatalogueWorkflow },
    entry?: CatalogueEntryRef
  ): { config?: CatalogueConfigFile; hash?: string; relPath?: string; warnings: string[] } {
    const relPath = entry?.config ?? resolved.workflow?.config;
    if (!relPath) return { warnings: [] };
    const baseDir = resolved.catalogue?.base_dir;
    if (!baseDir) {
      return {
        warnings: [`Cannot load catalogue config "${relPath}": catalogue directory is unknown.`]
      };
    }
    try {
      const loaded = loadCatalogueConfig(baseDir, relPath);
      return { config: loaded.config, hash: loaded.hash, relPath, warnings: [] };
    } catch (err: any) {
      return {
        relPath,
        warnings: [err?.message ?? `Failed to load catalogue config "${relPath}".`]
      };
    }
  }

  private async resolveSchemaFor(
    workflow_version: WorkflowVersion,
    config?: CatalogueConfigFile
  ): Promise<{ schema: Record<string, any> }> {
    const base = ((await getWorkflowSchema(workflow_version.path)) ?? {}) as Record<string, any>;
    if (!config) return { schema: base };
    const applied = applySchemaOverrides(base, config);
    // Content warnings are catalogue-authoring details: keep them in the
    // backend/app log for diagnostics rather than showing them to end users.
    for (const warning of applied.warnings) {
      console.warn(`Catalogue config: ${warning}`);
    }
    return { schema: applied.schema };
  }

  /**
   * Compute the app-managed store_dir/outdir values for an instance. These
   * always win over catalogue defaults and remembered parameters.
   */
  private async computeManagedParams(
    schema: Record<string, any>,
    workflow_id: string,
    workflow: Workflow,
    workflow_version: WorkflowVersion,
    instance_name: string,
    createDirs: boolean,
    outputDirOverride?: string
  ): Promise<Record<string, any>> {
    const managed: Record<string, any> = {};
    if (!this.settingsGet('autoStoreDir') && !this.settingsGet('autoOutdir') && !outputDirOverride) {
      return managed;
    }

    const { owner } = parseRepoUrl(workflow_id);
    const repo_and_version = `${workflow.repo}@${workflow_version.version}`;
    if (this.settingsGet('autoStoreDir')) {
      const storeDirKey = findStoreDirKey(schema);
      if (storeDirKey) {
        const storeDirPath = getStoreDirPath();
        managed[storeDirKey] = storeDirPath;
        if (createDirs) safeFs.mkdirSync(storeDirPath, { recursive: true });
      }
    }
    if (this.settingsGet('autoOutdir') || outputDirOverride) {
      const outdirKey = findOutdirKey(schema);
      if (outdirKey) {
        const outputDir =
          outputDirOverride ??
          path.join(getOutputPath(), owner, repo_and_version, instance_name);
        managed[outdirKey] = outputDir;
        if (createDirs) safeFs.mkdirSync(outputDir, { recursive: true });
      }
    }
    return managed;
  }

  private readInstanceDatabase(): any | null {
    const db_path = path.join(this.root_path, instance_database_file);
    if (!safeFs.existsSync(db_path)) return null;
    const raw = safeFs.readFileSync(db_path);
    if (!raw.ok) return null;
    try {
      return JSON.parse(raw.data);
    } catch {
      return null;
    }
  }

  private readJsonFile<T>(file: string): T | null {
    const raw = safeFs.readFileSync(file);
    if (!raw.ok) return null;
    try {
      return JSON.parse(raw.data) as T;
    } catch {
      return null;
    }
  }

  private readRunMode(instance: IWorkflowInstance): 'run' | 'test' | null {
    const data = this.readJsonFile<{ mode?: string }>(
      path.join(instance.path, 'glacier-run-mode.json')
    );
    if (data?.mode === 'test') return 'test';
    if (data?.mode === 'run') return 'run';
    return null;
  }

  /** Record whether the latest launch was a normal or a test run. */
  private writeRunMode(instance: IWorkflowInstance, mode: 'run' | 'test'): void {
    if (!instance?.path) return;
    const result = safeFs.writeFileSync(
      path.join(instance.path, 'glacier-run-mode.json'),
      JSON.stringify({ mode }, null, 2)
    );
    if (!result.ok) {
      console.warn(`Failed to record run mode for ${instance.id}: ${result.error.message}`);
    }
  }

  /**
   * Find the parameters the user actually changed on the most recent launched
   * instance of this workflow/entry. Values equal to that instance's recorded
   * defaults are not carried forward, so catalogue/schema default updates
   * still reach repeat users.
   */
  private findLastRunParams(
    workflow_version: WorkflowVersion,
    configHash: string | undefined,
    managedKeys: Set<string>,
    memoryScope?: string
  ): { params: Record<string, any>; from?: string } {
    if (this.settingsGet('rememberLastParams') === false) return { params: {} };

    const db = this.readInstanceDatabase();
    const candidates: Array<{
      instance: WorkflowInstance;
      provenance: InstanceProvenance | null;
      time: string;
      paramsFile: string;
    }> = [];

    for (const inst of this.workflow_instances) {
      if (inst.draft || !inst.id) continue;
      if (inst.workflow_version?.id !== workflow_version.id) continue;

      const provenance = this.readJsonFile<InstanceProvenance>(
        path.join(inst.path, 'glacier-instance.json')
      );
      // Test launches use profile-supplied data, not remembered values.
      if (this.readRunMode(inst) === 'test') continue;
      // Pipeline stages and manual runs keep separate parameter memories.
      if ((provenance?.memory_scope ?? undefined) !== memoryScope) continue;
      // Keep entries with different configs isolated: an outbreak entry must
      // not inherit the surveillance entry's remembered values.
      if (configHash) {
        if (provenance?.config_hash !== configHash) continue;
      } else if (provenance?.config_hash) {
        continue;
      }

      const run = db?.runs?.find((r: any) => r.id === inst.id);
      const entries: any[] = run?.runs ?? [];
      const hasLaunch =
        (inst.status !== undefined && inst.status !== WorkflowStatus.Created) ||
        entries.some((entry: any) => entry?.status !== 'created');
      if (!hasLaunch) continue;

      const paramsFile = path.join(inst.path, 'glacier-params.json');
      if (!safeFs.existsSync(paramsFile)) continue;
      const times = entries
        .map((entry: any) => entry?.datetime)
        .filter(Boolean)
        .sort() as string[];
      let time = times.length > 0 ? times[times.length - 1] : '';
      if (!time) {
        try {
          time = fs.statSync(paramsFile).mtime.toISOString();
        } catch {
          /* ignore */
        }
      }
      candidates.push({ instance: inst, provenance, time, paramsFile });
    }

    candidates.sort((a, b) => b.time.localeCompare(a.time));

    for (const candidate of candidates) {
      const params = this.readJsonFile<Record<string, any>>(candidate.paramsFile);
      // A test launch (and any other launch without parameters) must not erase
      // the values remembered from the last real run.
      if (!params || Object.keys(params).length === 0) continue;
      const provenance = candidate.provenance;
      const previousBase = { ...(provenance?.defaults ?? {}), ...(provenance?.managed ?? {}) };
      const previouslyManaged = new Set(Object.keys(provenance?.managed ?? {}));
      const diff: Record<string, any> = {};
      for (const [key, value] of Object.entries(params)) {
        if (managedKeys.has(key) || previouslyManaged.has(key)) continue;
        if (
          provenance &&
          JSON.stringify(value) === JSON.stringify(previousBase[key] ?? undefined)
        ) {
          continue;
        }
        diff[key] = value;
      }
      return { params: diff, from: candidate.instance.name };
    }
    return { params: {} };
  }

  /**
   * Resolve everything a new instance needs: effective schema, catalogue
   * defaults, remembered parameters, managed paths and provenance.
   */
  private async resolveInstanceDefaults(
    workflow_id: string,
    workflow: Workflow,
    workflow_version: WorkflowVersion,
    instance_name: string,
    createDirs: boolean,
    entry?: CatalogueEntryRef,
    pipeline?: {
      outputDir?: string;
      memoryScope?: string;
      params?: Record<string, unknown>;
    }
  ): Promise<{
    defaults: Record<string, any>;
    lastParams: Record<string, any>;
    managed: Record<string, any>;
    lastRunFrom?: string;
    schema: Record<string, any>;
    warnings: string[];
    provenance: InstanceProvenance;
  }> {
    const resolved = this.findCatalogueEntry(entry, workflow_id);
    const loaded = this.loadEntryConfig(resolved, entry);
    const warnings = [...loaded.warnings];
    const { schema } = await this.resolveSchemaFor(workflow_version, loaded.config);

    const catalogueDefaults = {
      ...(resolved.workflow?.parameters ?? {}),
      ...(loaded.config?.defaults ?? {})
    };
    const defaults = {
      ...extractSchemaDefaults(schema),
      ...catalogueDefaults,
      ...(pipeline?.params ?? {})
    };
    const managed = await this.computeManagedParams(
      schema,
      workflow_id,
      workflow,
      workflow_version,
      instance_name,
      createDirs,
      pipeline?.outputDir
    );
    const last = this.findLastRunParams(
      workflow_version,
      loaded.hash,
      new Set(Object.keys(managed)),
      pipeline?.memoryScope
    );

    const provenance: InstanceProvenance = {
      version: 1,
      workflow: workflow_id,
      workflow_version: workflow_version.version,
      catalogue: resolved.catalogue?.source,
      section: resolved.section?.name,
      entry: resolved.workflow?.name,
      config: loaded.relPath,
      config_hash: loaded.hash,
      defaults,
      managed,
      last_run_from: last.from ?? null,
      warnings,
      memory_scope: pipeline?.memoryScope,
      pipeline: pipeline?.outputDir
        ? {
            runId: '',
            stepId: '',
            groupDir: path.dirname(pipeline.outputDir),
            outputsDir: pipeline.outputDir
          }
        : undefined
    };

    return {
      defaults,
      lastParams: last.params,
      managed,
      lastRunFrom: last.from,
      schema,
      warnings,
      provenance
    };
  }

  /** Write a JSON metadata file next to an instance, atomically. */
  private async writeJsonFile(filename: string, value: unknown, label: string): Promise<void> {
    try {
      await safeFs.writeFileAtomic(filename, JSON.stringify(value, null, 2));
    } catch (err: any) {
      throw new Error(`Failed to write ${label}: ${err?.message ?? 'Unknown error'}`);
    }
  }

  /** Write parameters atomically so concurrent readers never see partial JSON. */
  private async writeParamsFile(filename: string, params: IWorkflowParams): Promise<void> {
    try {
      await safeFs.writeFileAtomic(filename, JSON.stringify(params, null, 2));
    } catch (err: any) {
      throw new Error(`Failed to write instance parameters: ${err?.message ?? 'Unknown error'}`);
    }
  }

  /**
   * Build an in-memory instance for a workflow without touching disk. The
   * instance is materialised (see createWorkflowInstance) once the user edits
   * a parameter or launches the workflow, so merely viewing a workflow no
   * longer leaves empty instances behind.
   */
  async prepareWorkflowInstance(
    workflow_id: string,
    version: string,
    entry?: CatalogueEntryRef
  ): Promise<{
    instance: IWorkflowInstance;
    params: IWorkflowParams;
    defaults: Record<string, any>;
    managed: Record<string, any>;
    lastRunFrom?: string;
    schema: Record<string, any>;
    warnings: string[];
    entry?: CatalogueEntryRef;
    workflow_id: string;
    version: string;
  }> {
    const { owner } = parseRepoUrl(workflow_id);
    const { workflow, workflow_version } = this.resolveWorkflowVersion(workflow_id, version);
    const repo_and_version = `${workflow.repo}@${workflow_version.version}`;
    const existing_ids = this.workflow_instances.map((inst) => inst.id);
    const instance_name = generateUniqueName(existing_ids);
    const resolved = await this.resolveInstanceDefaults(
      workflow_id,
      workflow,
      workflow_version,
      instance_name,
      false,
      entry
    );
    const params = { ...resolved.defaults, ...resolved.lastParams, ...resolved.managed };
    const instance = new WorkflowInstance({
      id: '',
      name: instance_name,
      workflow_version,
      path: path.join(this.instances_path, owner, repo_and_version, instance_name),
      status: WorkflowStatus.Created,
      params,
      draft: true
    });
    return {
      instance,
      params,
      defaults: resolved.defaults,
      managed: resolved.managed,
      lastRunFrom: resolved.lastRunFrom,
      schema: resolved.schema,
      warnings: resolved.warnings,
      entry,
      workflow_id: `${owner}/${workflow.repo}`,
      version
    };
  }

  async createWorkflowInstance(
    workflow_id: string,
    version: string,
    opts: {
      name?: string;
      params?: IWorkflowParams;
      entry?: CatalogueEntryRef;
      pipeline?: {
        runId: string;
        stepId: string;
        outputDir?: string;
        memoryScope?: string;
        params?: Record<string, unknown>;
      };
    } = {}
  ): Promise<IWorkflowInstance> {
    const { owner } = parseRepoUrl(workflow_id);
    const { workflow, workflow_version } = this.resolveWorkflowVersion(workflow_id, version);
    const repo_and_version = `${workflow.repo}@${workflow_version.version}`;
    const existing_ids = this.workflow_instances.map((inst) => inst.id);
    // A name reserved by a draft is reused when still available so the draft's
    // pre-computed outdir stays valid when it is materialised.
    const reservedNameUsed = Boolean(opts.name && !existing_ids.includes(opts.name));
    const instance_name = reservedNameUsed
      ? (opts.name as string)
      : generateUniqueName(existing_ids);
    const instance_id = instance_name;
    const instance_path = path.join(this.instances_path, owner, repo_and_version, instance_name);
    this.ensurePathExists(instance_path);

    // Catalogue defaults, overlaid with remembered parameters and the
    // app-managed store_dir/outdir values, then any parameters carried over
    // from a draft so explicit edits win. If the draft's reserved name was
    // taken the managed paths are recomputed for the new name and must win
    // over the stale draft values.
    const resolved = await this.resolveInstanceDefaults(
      workflow_id,
      workflow,
      workflow_version,
      instance_name,
      true,
      opts.entry,
      opts.pipeline
        ? {
            outputDir: opts.pipeline.outputDir,
            memoryScope: opts.pipeline.memoryScope,
            params: opts.pipeline.params
          }
        : undefined
    );
    const params: Record<string, any> = {
      ...resolved.defaults,
      ...resolved.lastParams,
      ...resolved.managed,
      ...(opts.params ?? {})
    };
    if (opts.params && !reservedNameUsed) {
      Object.assign(params, resolved.managed);
    }

    if (opts.pipeline && resolved.provenance.pipeline) {
      resolved.provenance.pipeline.runId = opts.pipeline.runId;
      resolved.provenance.pipeline.stepId = opts.pipeline.stepId;
    }

    // Snapshot provenance and the effective schema so later catalogue edits
    // cannot change an instance that already exists.
    await this.writeJsonFile(
      path.join(instance_path, 'glacier-instance.json'),
      resolved.provenance,
      'instance metadata'
    );
    await this.writeJsonFile(
      path.join(instance_path, 'glacier-schema.json'),
      resolved.schema,
      'instance schema'
    );

    if (Object.keys(params).length > 0) {
      await this.writeParamsFile(path.join(instance_path, 'glacier-params.json'), params);
    }

    const instance = new WorkflowInstance({
      id: instance_id,
      name: instance_name,
      workflow_version: workflow_version,
      path: instance_path
    });
    this.workflow_instances.push(instance);
    this.recordRunWorkflow(instance, 'created');
    return instance;
  }

  /** Persist user-edited parameters for an existing (materialised) instance. */
  async saveWorkflowInstanceParams(
    instance: IWorkflowInstance,
    params: IWorkflowParams
  ): Promise<IWorkflowParams> {
    if (instance?.draft) {
      throw new Error('Cannot save parameters for an unmaterialised instance.');
    }
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    const filename = path.join(local_instance.path, 'glacier-params.json');
    await this.writeParamsFile(filename, params);
    local_instance.params = params;
    return params;
  }

  async listWorkflowInstances(): Promise<IWorkflowInstance[]> {
    // First, check progress of 'Running' instances
    const updatePromises = [];
    for (const instance of this.workflow_instances) {
      if (
        instance.status === WorkflowStatus.Running ||
        instance.status === WorkflowStatus.Completed ||
        instance.status === WorkflowStatus.Failed ||
        // Keep polling while processes are attached even if the recorded status
        // is terminal, so a status that was applied from a stale log can be
        // corrected on the next poll instead of sticking for ever.
        instance.processes.length > 0
      ) {
        const updatePromise = this.updateWorkflowInstanceStatus(instance).then((status) => {
          // Recording on every poll grew instances.json without bound: the list
          // view refreshes every few seconds and appended a record (plus a full
          // database rewrite) for every running, completed or failed instance.
          // Only status transitions are meaningful; launch and cancel paths
          // write their own records.
          if (status !== instance.status) this.recordRunWorkflow(instance, status);
        });
        updatePromises.push(updatePromise);
      }
    }
    await Promise.all(updatePromises);
    // Enrich instances with computed metadata
    const db_path = path.join(this.root_path, instance_database_file);
    let instanceDb: any = null;
    if (safeFs.existsSync(db_path)) {
      const raw = safeFs.readFileSync(db_path);
      if (raw.ok) {
        try {
          instanceDb = JSON.parse(raw.data);
        } catch {
          /* corrupt DB, ignore */
        }
      }
    }
    const visible: IWorkflowInstance[] = [];
    for (const instance of this.workflow_instances) {
      if (instance.hidden) continue;
      instance.progress = instance.getProgressPercent();
      instance.launch_time = instance.getLaunchTime(instanceDb);
      instance.last_update = instance.getLastUpdateTime();
      visible.push(instance);
    }
    visible.sort((a, b) => {
      const wfA = (a.workflow_version?.name ?? '').toLowerCase();
      const wfB = (b.workflow_version?.name ?? '').toLowerCase();
      if (wfA !== wfB) return wfA.localeCompare(wfB);
      return (a.name ?? '').toLowerCase().localeCompare((b.name ?? '').toLowerCase());
    });
    return visible;
  }

  async getInstanceProgress(instance: IWorkflowInstance): Promise<Record<string, unknown>> {
    // Find instance
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    // Right after a launch the newest log can still belong to the previous run.
    // Reporting its events would briefly show that run's terminal status (a
    // resumed workflow appeared 'cancelled' for a poll interval), so report no
    // events until the current run has written its own log.
    const progress = local_instance.hasStaleLog() ? {} : await local_instance.getProgress();
    // The stored status is authoritative for explicit cancellations, which a
    // force-killed run never records in nextflow.log.
    return { ...progress, instance_status: local_instance.status };
  }

  async getWorkflowInstanceParams(instance: IWorkflowInstance): Promise<IWorkflowParams> {
    // Find instance
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      // Drafts carry their defaults in memory until they are materialised.
      if (instance?.draft) return instance.params ?? {};
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    const filename = path.join(local_instance.path, 'glacier-params.json');
    const readResult = safeFs.readFileSync(filename);
    if (!readResult.ok) {
      console.log(`Params file ${filename} does not exist.`);
      return {};
    }
    try {
      return JSON.parse(readResult.data);
    } catch {
      console.warn(`Params file ${filename} is corrupt, returning empty.`);
      return {};
    }
  }

  async getWorkflowInstanceProfile(instance: IWorkflowInstance): Promise<string | null> {
    // Find instance
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      if (instance?.draft) return null;
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    const filename = path.join(local_instance.path, 'glacier-profile.json');
    const readResult = safeFs.readFileSync(filename);
    if (!readResult.ok) {
      console.log(`Profile file ${filename} does not exist.`);
      return null;
    }
    try {
      const parsed = JSON.parse(readResult.data);
      const profile = parsed?.profile;
      // Launches may store a single profile or a list of profiles.
      if (typeof profile === 'string' && profile) return profile;
      if (Array.isArray(profile) && profile.length > 0) return profile.join(',');
    } catch {
      /* fall through to null below */
    }
    console.warn(`Profile file ${filename} is corrupt or empty, returning null.`);
    return null;
  }

  /**
   * Effective schema, defaults and provenance for an instance. Uses the
   * snapshot written at materialisation so catalogue edits do not retroactively
   * change an existing instance. Legacy instances fall back to the workflow
   * schema and keep their current managed paths so a defaults reset cannot
   * discard them.
   */
  async getWorkflowInstanceConfig(instance: IWorkflowInstance): Promise<InstanceConfig> {
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      if (instance?.draft) {
        return {
          schema: {},
          defaults: {},
          managed: {},
          warnings: []
        };
      }
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }

    const provenance = this.readJsonFile<InstanceProvenance>(
      path.join(local_instance.path, 'glacier-instance.json')
    );
    const schemaSnapshot = this.readJsonFile<Record<string, any>>(
      path.join(local_instance.path, 'glacier-schema.json')
    );

    let schema: Record<string, any>;
    if (schemaSnapshot && Object.keys(schemaSnapshot).length > 0) {
      schema = schemaSnapshot;
    } else {
      schema = ((await getWorkflowSchema(local_instance.workflow_version.path)) ?? {}) as Record<
        string,
        any
      >;
      console.info(
        `No schema snapshot recorded for instance ${local_instance.id}; using the current workflow schema.`
      );
    }

    if (provenance) {
      return {
        schema,
        defaults: provenance.defaults ?? {},
        managed: provenance.managed ?? {},
        lastRunFrom: provenance.last_run_from ?? null,
        provenance,
        warnings: provenance.warnings ?? []
      };
    }

    // Legacy instance predating the snapshot files: keep any values that look
    // like managed paths so resetting does not clear outdir/store_dir.
    const managed: Record<string, any> = {};
    const params = this.readJsonFile<Record<string, any>>(
      path.join(local_instance.path, 'glacier-params.json')
    );
    if (params) {
      const isUnder = (base: string, value: unknown): boolean => {
        if (typeof value !== 'string' || !value) return false;
        const relative = path.relative(path.resolve(base), path.resolve(value));
        return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
      };
      const outputRoot = getOutputPath();
      const storeRoot = getStoreDirPath();
      for (const key of ['outdir', 'outputDir', 'output_dir']) {
        if (key in params && isUnder(outputRoot, params[key])) managed[key] = params[key];
      }
      for (const key of ['store_dir', 'storedir', 'store-dir']) {
        if (key in params && (params[key] === storeRoot || isUnder(storeRoot, params[key]))) {
          managed[key] = params[key];
        }
      }
    }
    console.info(
      `No instance metadata recorded for ${local_instance.id}; reconstructing defaults from the workflow schema.`
    );
    return {
      schema,
      defaults: { ...extractSchemaDefaults(schema) },
      managed,
      lastRunFrom: null,
      provenance: null,
      warnings: []
    };
  }

  /** Discover the processes and containers linked to an instance without stopping them. */
  async inspectWorkflowTargets(instance: IWorkflowInstance): Promise<StopStatus> {
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    return this.stopManager.inspect(
      local_instance.id,
      local_instance.path,
      local_instance.processes
    );
  }

  /** Start a stop operation and return immediately; poll queryWorkflowStopStatus for progress. */
  async startWorkflowStop(
    instance: IWorkflowInstance,
    mode: StopMode = 'graceful'
  ): Promise<StopStatus> {
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    return this.stopManager.start(
      local_instance.id,
      local_instance.path,
      local_instance.processes,
      mode,
      (stopped) => {
        if (stopped) {
          local_instance.processes = [];
          this.recordRunWorkflow(local_instance, WorkflowStatus.Cancelled);
        }
      }
    );
  }

  async queryWorkflowStopStatus(stopId: string): Promise<StopStatus | null> {
    return this.stopManager.query(stopId);
  }

  /** Wait for a stop operation to finish (used by wipe/delete and legacy API calls). */
  private async waitForWorkflowStop(stopId: string, timeoutMs: number): Promise<StopStatus | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const status = await this.queryWorkflowStopStatus(stopId);
      if (status && (status.phase === 'completed' || status.phase === 'failed')) {
        return status;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return this.queryWorkflowStopStatus(stopId);
  }

  private async stopInstanceAndWait(
    instance: IWorkflowInstance,
    mode: StopMode,
    timeoutMs = 30_000
  ): Promise<boolean> {
    const status = await this.startWorkflowStop(instance, mode);
    const finished = await this.waitForWorkflowStop(status.id, timeoutMs);
    return finished?.phase === 'completed';
  }

  async updateWorkflowInstanceStatus(instance: IWorkflowInstance): Promise<string> {
    // Run nextflow log and get last status
    // Find Instance
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    // A launch or resume is followed immediately by a status poll. Until the new
    // run has written to its log, the newest log still belongs to the previous
    // run, so parsing it reports a stale status: a resumed workflow used to be
    // recorded as 'cancelled' ~15ms after it started, and because terminal
    // instances are not polled again the UI stayed wrong while nextflow ran on.
    if (local_instance.hasStaleLog()) {
      return local_instance.status;
    }
    const progress = await local_instance.getProgress();
    local_instance.setCachedProgress(progress);
    const workflow_progress = progress.workflow;
    // get status of last item
    if (!workflow_progress || workflow_progress.length === 0) {
      return WorkflowStatus.Running;
    } else {
      let status: string = WorkflowStatus.Created;
      // recurse from the end to find last known status
      for (let i = workflow_progress.length - 1; i >= 0; i--) {
        if (
          status === WorkflowStatus.Completed &&
          workflow_progress[i].status !== WorkflowStatus.Completed
        ) {
          // Try to retrieve a more informative status (success / fail)
          status = workflow_progress[i].status;
          break;
        } else {
          status = workflow_progress[i].status;
        }
      }
      return status;
    }
    return WorkflowStatus.Unknown;
  }

  killPID = (pid: number, mode = 'graceful') => {
    // mode: 'graceful' | 'term' | 'kill'
    const isWin = process.platform === 'win32';

    if (isWin) {
      const taskkill = (targetPid: number, force: boolean) => {
        const args = ['/PID', String(targetPid), '/T'];
        if (force) args.push('/F');
        return spawnSync('taskkill', args, { stdio: 'inherit' }).status === 0;
      };

      // Direct kill (works for direct wsl.exe spawns)
      if (taskkill(pid, mode === 'kill')) return true;

      // The stored PID may be cmd.exe from a start /MIN wrapper.
      // Walk the process tree recursively via PowerShell to find wsl.exe.
      const findWslChild = (parentPid: number): number | null => {
        try {
          const out = execSync(
            `powershell.exe -NoProfile -Command "Get-WmiObject Win32_Process -Filter 'ParentProcessId=${parentPid}' | ForEach-Object { $_.ProcessId; $_.Name }"`,
            { encoding: 'utf8', timeout: 3000 }
          );
          const lines = out.trim().split(/\r?\n/);
          for (let i = 0; i < lines.length - 1; i += 2) {
            const childPid = parseInt(lines[i].trim(), 10);
            const name = lines[i + 1]?.trim();
            if (!isNaN(childPid) && name) {
              if (name.toLowerCase() === 'wsl.exe') return childPid;
              const deeper = findWslChild(childPid);
              if (deeper) return deeper;
            }
          }
        } catch {
          /* process may have exited */
        }
        return null;
      };

      const wslPid = findWslChild(pid);
      if (wslPid) return taskkill(wslPid, true);

      return false;
    } else {
      const sig = mode === 'kill' ? 'SIGKILL' : mode === 'term' ? 'SIGTERM' : 'SIGINT';
      try {
        process.kill(-pid, sig); // signal the process group
        return true;
      } catch {
        // Fallback: try the single process
        try {
          process.kill(pid, sig);
          return true;
        } catch {
          return false;
        }
      }
    }
  };

  /**
   * Read the command line of a running process for PID-reuse detection.
   * Returns null when the platform doesn't support it or the PID is gone.
   */
  private async getProcessCmd(pid: number): Promise<string | null> {
    const isWin = process.platform === 'win32';
    try {
      if (isWin) {
        const out = execSync(
          `powershell.exe -NoProfile -Command "Get-WmiObject Win32_Process -Filter 'ProcessId=${pid}' | Select-Object -ExpandProperty CommandLine"`,
          { encoding: 'utf-8', timeout: 3000 }
        );
        const cmd = out.trim();
        return cmd || null;
      } else {
        // macOS / Linux — read /proc/<pid>/cmdline (works on both)
        const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf-8');
        return cmdline.replace(/\0/g, ' ').trim();
      }
    } catch {
      return null;
    }
  }

  /**
   * Verify that a process descriptor still refers to the expected OS process.
   * For Docker containers, inspect via Docker API.
   */
  private async verifyProcess(desc: ProcessDescriptor): Promise<boolean> {
    // Docker containers
    if (desc.containerId) {
      try {
        const { docker } = await import('../runners/docker/docker.js');
        const container = docker.getContainer(desc.containerId);
        const info = await container.inspect();
        return info.State.Running;
      } catch {
        return false;
      }
    }

    // Standard PID — check liveness first, then verify command line
    try {
      process.kill(desc.pid, 0);
    } catch {
      return false;
    }

    // If we have a stored cmd, verify it matches the running process
    if (desc.cmd) {
      const actualCmd = await this.getProcessCmd(desc.pid);
      if (actualCmd !== null && !actualCmd.includes(desc.cmd)) {
        // The PID is alive but belongs to a different program — PID reuse
        const excerpt = actualCmd.length > 120 ? actualCmd.slice(0, 120) + '...' : actualCmd;
        console.warn(
          `PID ${desc.pid} cmd mismatch: expected "${desc.cmd.slice(0, 80)}", got "${excerpt}"`
        );
        return false;
      }
    }

    return true;
  }

  /**
   * Ask the run to stop gracefully. Reports whether every linked process and
   * container was verified gone: when it was not, the process descriptors are
   * kept so the caller can force cancel it.
   */
  async cancelWorkflowInstance(
    instance: IWorkflowInstance,
    timeoutMs = CANCEL_TIMEOUT_MS
  ): Promise<{ stopped: boolean }> {
    console.log(`Cancelling instance ${instance.id}`);
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    if (local_instance.processes.length === 0) {
      throw new Error(`Instance ${instance.id} has no running process.`);
    }
    // The stop manager allows 15s for verification; give it enough time to
    // report a definitive result rather than returning a stale "stopping".
    return {
      stopped: await this.stopInstanceAndWait(
        local_instance,
        'graceful',
        Math.max(timeoutMs, 20_000)
      )
    };
  }

  async resetWorkflowInstanceStatus(instance: IWorkflowInstance): Promise<void> {
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    if (safeFs.existsSync(local_instance.path)) {
      const entries = safeFs.readdirSync(local_instance.path);
      if (entries.ok) {
        for (const entry of entries.data) {
          // Parameters are preserved, and `work/` is left in place: it is a task
          // cache that the container runtime bind-mounts into task containers,
          // and deleting it invalidates the runtime's mount paths for the
          // recreated directories (Docker/OrbStack then fail to start the next
          // task with "error while creating mount source path"). The work tree
          // is keyed by task hash, so the re-run overwrites it, and removing
          // `.nextflow/` below is what forces every task to execute again.
          if (entry === 'glacier-params.json' || entry === 'work') continue;
          safeFs.rmSync(path.join(local_instance.path, entry), { recursive: true, force: true });
        }
      }
    }
    local_instance.status = WorkflowStatus.Created;
    local_instance.processes = [];
    local_instance.setCachedProgress(null);
    // Persist the reset. Without a record the previous terminal status is
    // restored on the next startup, and a missing nextflow.log is then reported
    // as 'running', leaving the instance stuck with a bogus elapsed timer.
    this.recordRunWorkflow(local_instance, WorkflowStatus.Created);
  }

  /**
   * Force the run to stop without letting Nextflow clean up. Reports whether
   * every linked process and container was verified gone; descriptors are kept
   * when it was not, so it can be retried.
   */
  async killWorkflowInstance(
    instance: IWorkflowInstance,
    timeoutMs = CANCEL_TIMEOUT_MS
  ): Promise<{ stopped: boolean }> {
    console.log(`Killing instance ${instance.id}`);
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    if (local_instance.processes.length === 0) {
      throw new Error(`Instance ${instance.id} has no running process.`);
    }
    return {
      stopped: await this.stopInstanceAndWait(local_instance, 'force', Math.max(timeoutMs, 20_000))
    };
  }

  async deleteWorkflowInstance(
    instance: IWorkflowInstance,
    opts: { allowPipelineManaged?: boolean } = {}
  ): Promise<void> {
    if (!opts.allowPipelineManaged && this.findPipelineStepByInstanceId(instance.id)) {
      throw new Error('This instance belongs to a pipeline; delete the pipeline run instead.');
    }
    // Find instance
    const local_instance_index = this.workflow_instances.findIndex(
      (inst) => inst.id === instance.id
    );
    if (local_instance_index === -1) {
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    const local_instance = this.workflow_instances[local_instance_index];
    // Verify that no process or container is still running before deleting.
    // A failure here must not silently orphan work.
    const stopped = await this.stopInstanceAndWait(local_instance, 'force');
    if (!stopped) {
      throw new Error(
        `Cannot delete instance ${instance.id}: some processes or containers are still running.`
      );
    }
    // Delete folder
    if (safeFs.existsSync(local_instance.path)) {
      safeFs.rmSync(local_instance.path, { recursive: true, force: true });
    }
    // Remove from collection
    this.workflow_instances.splice(local_instance_index, 1);
    // Update database
    const db_path = path.join(this.root_path, instance_database_file);
    if (safeFs.existsSync(db_path)) {
      const readResult = safeFs.readFileSync(db_path);
      if (readResult.ok) {
        try {
          const db = JSON.parse(readResult.data);
          db.runs = db.runs.filter((r: any) => r.id !== instance.id);
          this.writeInstanceDatabase(db, db_path);
        } catch (err) {
          console.error(`Failed to update instance database: ${err}`);
        }
      }
    }
  }

  async deleteInstanceOutput(instance: IWorkflowInstance): Promise<void> {
    const outputPath = this.getOutputPathForInstance(instance);
    if (outputPath && safeFs.existsSync(outputPath)) {
      safeFs.rmSync(outputPath, { recursive: true, force: true });
    }
  }

  async openResultsFolder(instance: IWorkflowInstance) {
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    // Prefer the workflow output folder, falling back to the instance folder for
    // runs without a separate output directory (e.g. autoOutdir disabled).
    const folderPath = this.getOutputPathForInstance(instance) || local_instance.path;
    if (safeFs.existsSync(folderPath)) {
      const s = await getShell();
      return s.openPath(folderPath);
    } else {
      throw new Error(`Results folder ${folderPath} does not exist.`);
    }
  }

  async openInstanceFolder(instance: IWorkflowInstance) {
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    const folderPath = local_instance.path;
    if (safeFs.existsSync(folderPath)) {
      const s = await getShell();
      return s.openPath(folderPath);
    } else {
      throw new Error(`Instance folder ${folderPath} does not exist.`);
    }
  }

  async getInstanceDiskUsage(instance: IWorkflowInstance): Promise<number> {
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    const folderPath = local_instance.path;
    if (!safeFs.existsSync(folderPath)) {
      return 0;
    }
    let totalSize = 0;
    const walkDir = (dir: string) => {
      const entries = safeFs.readdirWithFileTypesSync(dir);
      if (!entries.ok) return;
      for (const entry of entries.data) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walkDir(fullPath);
        } else if (entry.isFile()) {
          const statResult = safeFs.statSync(fullPath);
          if (statResult.ok) {
            totalSize += statResult.data.size;
          }
        }
      }
    };
    walkDir(folderPath);
    return totalSize;
  }

  async deleteOrphanedInstances(): Promise<number> {
    const orphans = this.workflow_instances.filter(
      (inst) => inst.status === WorkflowStatus.Created
    );
    const count = orphans.length;
    for (const inst of orphans) {
      // Remove from filesystem if folder exists
      if (safeFs.existsSync(inst.path)) {
        safeFs.rmSync(inst.path, { recursive: true, force: true });
      }
      // Remove from collection
      const idx = this.workflow_instances.indexOf(inst);
      if (idx !== -1) {
        this.workflow_instances.splice(idx, 1);
      }
    }
    // Clean up database
    const db_path = path.join(this.root_path, instance_database_file);
    if (safeFs.existsSync(db_path)) {
      const readResult = safeFs.readFileSync(db_path);
      if (readResult.ok) {
        try {
          const db = JSON.parse(readResult.data);
          const orphanIds = new Set(orphans.map((o) => o.id));
          db.runs = db.runs.filter((r: any) => !orphanIds.has(r.id));
          this.writeInstanceDatabase(db, db_path);
        } catch (err) {
          console.error(`Failed to update instance database: ${err}`);
        }
      }
    }
    return count;
  }

  async hideWorkflowInstance(instance: IWorkflowInstance): Promise<void> {
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    local_instance.hidden = true;
    local_instance.processes = [];
    // Persist hidden flag in DB
    const db_path = path.join(this.root_path, instance_database_file);
    if (safeFs.existsSync(db_path)) {
      const readResult = safeFs.readFileSync(db_path);
      if (readResult.ok) {
        try {
          const db = JSON.parse(readResult.data);
          const run = db.runs.find((r: any) => r.id === local_instance.id);
          if (run) {
            run.hidden = true;
            this.writeInstanceDatabase(db, db_path);
          }
        } catch (err) {
          console.error(`Failed to update instance database: ${err}`);
        }
      }
    }
  }

  async unhideWorkflowInstance(instance: IWorkflowInstance): Promise<void> {
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    local_instance.hidden = false;
    const db_path = path.join(this.root_path, instance_database_file);
    if (safeFs.existsSync(db_path)) {
      const readResult = safeFs.readFileSync(db_path);
      if (readResult.ok) {
        try {
          const db = JSON.parse(readResult.data);
          const run = db.runs.find((r: any) => r.id === local_instance.id);
          if (run) {
            delete run.hidden;
            this.writeInstanceDatabase(db, db_path);
          }
        } catch (err) {
          console.error(`Failed to update instance database: ${err}`);
        }
      }
    }
  }

  listHiddenInstances(): IWorkflowInstance[] {
    return this.workflow_instances.filter((inst) => inst.hidden);
  }

  async openWorkFolder(instance: IWorkflowInstance, word_id: string) {
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    // nextflow work id: <2digits>/<first 6digits of hash>
    const match = word_id.match(/^([a-f0-9]{2})\/([a-f0-9]{6})$/);
    if (!match) {
      throw new Error(`Invalid work ID format: ${word_id}`);
    }
    const prefix = match[1];
    const short_hash = match[2];
    const workFolder = path.join(local_instance.path, 'work', prefix);
    if (!safeFs.existsSync(workFolder)) {
      throw new Error(`Work folder ${workFolder} does not exist.`);
    }
    // Find matching folders
    const readResult = safeFs.readdirSync(workFolder);
    if (!readResult.ok) {
      throw new Error(`Cannot read work folder ${workFolder}: ${readResult.error.message}`);
    }
    const candidates = readResult.data.filter((f) => f.startsWith(short_hash));
    if (candidates.length === 0) {
      throw new Error(`No work folders found matching ID: ${word_id}`);
    } else if (candidates.length > 1) {
      console.warn(`Multiple work folders found matching ID: ${word_id}, opening first match.`);
    }
    const folderPath = path.join(workFolder, candidates[0]);
    const s = await getShell();
    return s.openPath(folderPath);
  }

  getWorkLog(instance: IWorkflowInstance, workID: string, log_type: string): string {
    const log_filenames = {
      stdout: '.command.out',
      stderr: '.command.err',
      log: '.command.log',
      run: '.command.run',
      shell: '.command.sh',
      trace: '.command.trace',
      begin: '.command.begin'
    };
    let log_filename;
    if (log_type in log_filenames) {
      log_filename = log_filenames[log_type as keyof typeof log_filenames];
    } else {
      throw new Error(`Unknown log type: ${log_type}`);
    }

    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    // nextflow work id: <2digits>/<first 6digits of hash>
    const match = workID.match(/^([a-f0-9]{2})\/([a-f0-9]{6})$/);
    if (!match) {
      throw new Error(`Invalid work ID format: ${workID}`);
    }
    const prefix = match[1];
    const short_hash = match[2];
    const workFolder = path.join(local_instance.path, 'work', prefix);
    if (!safeFs.existsSync(workFolder)) {
      throw new Error(`Work folder ${workFolder} does not exist.`);
    }
    // Find matching folders
    const readResult = safeFs.readdirSync(workFolder);
    if (!readResult.ok) {
      throw new Error(`Cannot read work folder ${workFolder}: ${readResult.error.message}`);
    }
    const candidates = readResult.data.filter((f) => f.startsWith(short_hash));
    if (candidates.length === 0) {
      throw new Error(`No work folders found matching ID: ${workID}`);
    } else if (candidates.length > 1) {
      console.warn(`Multiple work folders found matching ID: ${workID}, using first match.`);
    }
    const folderPath = path.join(workFolder, candidates[0]);
    const logFile = path.join(folderPath, `${log_filename}`);
    const logResult = safeFs.readFileSync(logFile);
    if (logResult.ok) {
      return logResult.data;
    } else {
      console.log(`Log file ${logFile} does not exist.`);
      return '';
    }
  }

  async getAvailableProfiles(instance: IWorkflowInstance): Promise<string[]> {
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      // Profiles only depend on the workflow's nextflow.config, so drafts work.
      if (instance?.draft) return await getAvailableProfiles(instance);
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    return await getAvailableProfiles(local_instance);
  }

  async cloneRepo(url: string, ver: string, sourceVer?: string): Promise<IWorkflowVersion> {
    console.log(`Cloning repository ${url} version ${ver}`);
    const isLatest = sourceVer === 'latest';
    const repo: ICloneRepo = await cloneRepo(
      url,
      this.workflow_path,
      ver,
      isLatest ? 'latest' : undefined
    );
    const wf_id = `${repo.owner}/${repo.repo}`;
    // Create workflow if it doesn't already exist
    let wf = this.workflows.find((wf) => wf.id === wf_id);
    if (wf === undefined) {
      wf = new Workflow({
        id: wf_id,
        name: repo.repo,
        owner: repo.owner,
        repo: repo.repo,
        url: repo.url,
        versions: []
      } as IWorkflow);
      this.workflows.push(wf);
    }
    // Check if version already exists at this path
    let version = wf.versions.find((v) => v.path === repo.path);
    if (version !== undefined) {
      if (sourceVer && version.sourceVersion !== sourceVer) {
        version.sourceVersion = sourceVer;
      }
      if (version.version !== repo.version) {
        version.version = repo.version;
      }
      if (isLatest) {
        safeFs.writeFileSync(path.join(repo.path, '.glacier-version'), repo.version);
      }
      return version;
    }
    version = new WorkflowVersion({
      id: `${wf_id}@${repo.version}`,
      name: `${wf_id}@${repo.version}`,
      type: this.determineWorkflowType(repo.path),
      version: repo.version,
      path: repo.path,
      parent_id: wf.id,
      sourceVersion: sourceVer || ver
    });
    // Persist the actual version for @latest directories so it survives refresh
    if (isLatest) {
      safeFs.writeFileSync(path.join(repo.path, '.glacier-version'), repo.version);
    }
    wf.versions.push(version);
    return version;
  }

  // Update a shard-imported workflow in place: clone the recorded remote into
  // workflows/local/<name>@latest so the workflow keeps its local identity, and
  // switch the catalogue entry to track the installed 'latest' version.
  async updateShardWorkflow(
    repo_id: string,
    url: string,
    ver: string,
    sourceVer?: string
  ): Promise<IWorkflowVersion> {
    // Find the catalogue entry for this shard-imported workflow
    let targetCat: Catalogue | undefined;
    let targetEntry: CatalogueWorkflow | undefined;
    for (const cat of this.catalogues) {
      for (const section of cat.sections || []) {
        const entry = section.workflows.find((w) => w.repo === repo_id);
        if (entry) {
          targetCat = cat;
          targetEntry = entry;
          break;
        }
      }
      if (targetEntry) break;
    }
    if (!targetCat || !targetEntry) {
      throw new Error(`Shard workflow ${repo_id} not found in any catalogue.`);
    }
    const localName = targetEntry.name;
    const isLatest = sourceVer === 'latest';
    const targetDir = path.join(this.workflow_path, 'local', `${localName}@latest`);
    const repo: ICloneRepo = await cloneRepo(
      url,
      this.workflow_path,
      ver,
      isLatest ? 'latest' : undefined,
      targetDir
    );
    const wf_id = `local/${localName}`;
    // Register the new version on the existing local workflow
    let wf = this.workflows.find((w) => w.id === wf_id);
    if (wf === undefined) {
      wf = new Workflow({
        id: wf_id,
        name: localName,
        owner: 'local',
        repo: localName,
        url: url,
        versions: []
      } as IWorkflow);
      this.workflows.push(wf);
    }
    let version = wf.versions.find((v) => v.path === repo.path);
    if (version === undefined) {
      version = new WorkflowVersion({
        id: `${wf_id}@${repo.version}`,
        name: `${wf_id}@${repo.version}`,
        type: this.determineWorkflowType(repo.path),
        version: repo.version,
        path: repo.path,
        parent_id: wf.id,
        sourceVersion: sourceVer || ver
      });
      wf.versions.push(version);
    } else {
      if (sourceVer && version.sourceVersion !== sourceVer) version.sourceVersion = sourceVer;
      if (version.version !== repo.version) version.version = repo.version;
    }
    if (isLatest) {
      safeFs.writeFileSync(path.join(repo.path, '.glacier-version'), repo.version);
    }
    // Track the installed version via 'latest' semantics so the card stays aligned
    targetEntry.version = 'latest';
    if (targetCat.base_dir) {
      safeFs.writeFileSync(
        path.join(targetCat.base_dir, 'catalogue.json'),
        JSON.stringify(targetCat, null, 2)
      );
    }
    this.parseCatalogues();
    return version;
  }

  async setCollectionsPath(path: string) {
    this.root_path = path;
    settings.set('configPath', path);
    await this.parseCollection();
  }

  getCollectionRepos(): IRepo[] {
    const repos: IRepo[] = [];
    this.workflows.forEach((wf) => {
      wf.versions.forEach((ver) => {
        repos.push({
          id: wf.id,
          name: wf.name,
          path: ver.path,
          version: ver.version,
          url: wf.url
        } as IRepo);
      });
    });
    return repos;
  }

  async runWorkflow(
    instance: IWorkflowInstance,
    params: IWorkflowParams = {},
    opts = {}
  ): Promise<ProcessDescriptor | null> {
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    const desc = await runWorkflow({
      instance: instance,
      params: params,
      opts: opts
    });
    if (!desc) {
      throw new Error(`Failed to start workflow instance ${instance.id}.`);
    }
    const runOpts = opts as { resume?: boolean; restart?: boolean; testRun?: boolean };
    if (runOpts.testRun) {
      this.writeRunMode(local_instance, 'test');
    } else if (!runOpts.resume && !runOpts.restart) {
      this.writeRunMode(local_instance, 'run');
    }
    local_instance.attachProcess(desc);
    local_instance.markLaunched();
    this.recordRunWorkflow(instance);
    return desc;
  }

  recordRunWorkflow(instance: IWorkflowInstance, status = 'running') {
    // Save metadata to DB
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    local_instance.status = status;
    // Read database from glacier root
    const db_path = path.join(this.root_path, instance_database_file);
    let db: any = { runs: [] };
    if (safeFs.existsSync(db_path)) {
      const raw = safeFs.readFileSync(db_path);
      if (raw.ok) {
        try {
          db = JSON.parse(raw.data);
        } catch {
          /* corrupt DB, start fresh */
        }
        if (!db?.runs || !Array.isArray(db.runs)) db = { runs: [] };
      }
    }
    // Build the run entry with both new structured processes and legacy pids
    const entry = {
      datetime: new Date().toISOString(),
      processes: local_instance.processes,
      pids: local_instance.processes.map((p) => p.pid).filter((p) => p > 0),
      status: status
    };
    // Find existing run
    const existing_run = db.runs.find((r: any) => r.id === local_instance.id);
    if (existing_run) {
      // Append new run
      existing_run.runs.push(entry);
    } else {
      // Create instance
      db.runs.push({
        id: local_instance.id,
        name: local_instance.name,
        workflow: local_instance.workflow_version.id,
        runs: [entry]
      });
    }
    // Write DB
    this.writeInstanceDatabase(db, db_path);
  }

  syncRepo(path: string) {
    return syncRepo(path);
  }

  getWorkflowParams(repoPath: string) {
    return getWorkflowParams(repoPath);
  }

  getWorkflowSchema(repoPath: string): Promise<Record<string, unknown>> {
    return getWorkflowSchema(repoPath);
  }

  async isValidWorkflowRepo(repoPath: string): Promise<boolean> {
    return checkIsValidWorkflowRepo(repoPath);
  }

  getWorkflowInstanceLogs(instance: IWorkflowInstance, log_type: string): string {
    const logFile = path.join(instance.path, `${log_type}.log`);
    const logResult = safeFs.readFileSync(logFile);
    if (logResult.ok) {
      return logResult.data;
    } else {
      console.log(`Log file ${logFile} does not exist.`);
      return '';
    }
  }

  async openLogFile(instance: IWorkflowInstance, log_type: string) {
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    const logFile = path.join(local_instance.path, `${log_type}.log`);
    if (safeFs.existsSync(logFile)) {
      const s = await getShell();
      return s.openInEditor(logFile);
    }
    throw new Error(`Log file ${logFile} does not exist.`);
  }

  async openWorkLogFile(instance: IWorkflowInstance, workID: string, log_type: string) {
    const local_instance = this.workflow_instances.find((inst) => inst.id === instance.id);
    if (!local_instance) {
      throw new Error(`Instance ${instance.id} not found in collection.`);
    }
    const log_filenames: Record<string, string> = {
      stdout: '.command.out',
      stderr: '.command.err',
      log: '.command.log',
      run: '.command.run',
      shell: '.command.sh',
      trace: '.command.trace',
      begin: '.command.begin'
    };
    const log_filename = log_filenames[log_type];
    if (!log_filename) {
      throw new Error(`Unknown log type: ${log_type}`);
    }
    const match = workID.match(/^([a-f0-9]{2})\/([a-f0-9]{6})$/);
    if (!match) {
      throw new Error(`Invalid work ID format: ${workID}`);
    }
    const prefix = match[1];
    const short_hash = match[2];
    const workFolder = path.join(local_instance.path, 'work', prefix);
    if (!safeFs.existsSync(workFolder)) {
      throw new Error(`Work folder ${workFolder} does not exist.`);
    }
    const readResult = safeFs.readdirSync(workFolder);
    if (!readResult.ok) {
      throw new Error(`Cannot read work folder ${workFolder}: ${readResult.error.message}`);
    }
    const candidates = readResult.data.filter((f) => f.startsWith(short_hash));
    if (candidates.length === 0) {
      throw new Error(`No work folders found matching ID: ${workID}`);
    } else if (candidates.length > 1) {
      console.warn(`Multiple work folders found matching ID: ${workID}, using first match.`);
    }
    const folderPath = path.join(workFolder, candidates[0]);
    const logFile = path.join(folderPath, log_filename);
    if (safeFs.existsSync(logFile)) {
      const s = await getShell();
      return s.openInEditor(logFile);
    }
  }

  getInstanceReportsList(instance: IWorkflowInstance): Record<string, string>[] {
    return locateReports(instance.path);
  }

  getPathReportsList(reportsPath: string): Record<string, string>[] {
    return locateReports(reportsPath);
  }

  getOutputPathForInstance(instance: IWorkflowInstance): string | null {
    const pipelineStep = this.findPipelineStepByInstanceId(instance.id);
    if (pipelineStep) {
      const stepDir = pipelineStep.step.outputsDir;
      return safeFs.existsSync(stepDir) ? stepDir : null;
    }
    // Look up the workflow to get owner/repo
    const workflow = this.workflows.find((w) => w.id === instance.workflow_version.parent_id);
    if (!workflow) return null;
    const version = instance.workflow_version.version || 'latest';
    const repoAndVersion = `${workflow.repo}@${version}`;
    const outputDir = path.join(getOutputPath(), workflow.owner, repoAndVersion, instance.name);
    if (!safeFs.existsSync(outputDir)) return null;
    return outputDir;
  }

  // --- Pipelines ---------------------------------------------------------------------

  private get pipelineDbPath(): string {
    return path.join(this.root_path, pipeline_database_file);
  }

  private async loadPipelineRuns(): Promise<void> {
    this.pipeline_runs = [];
    const dbPath = this.pipelineDbPath;
    if (!safeFs.existsSync(dbPath)) return;
    const raw = safeFs.readFileSync(dbPath);
    if (!raw.ok) {
      console.warn(`Cannot read pipeline database: ${raw.error.message}`);
      return;
    }
    let db: any;
    try {
      db = JSON.parse(raw.data);
    } catch (err) {
      const backup = `${dbPath}.corrupt.${Date.now()}`;
      safeFs.renameSync(dbPath, backup);
      console.warn(`Pipeline database is corrupt, moved to ${backup}: ${err}`);
      return;
    }
    if (!Array.isArray(db?.runs)) {
      const backup = `${dbPath}.corrupt.${Date.now()}`;
      safeFs.renameSync(dbPath, backup);
      console.warn(`Pipeline database has no valid runs array, moved to ${backup}.`);
      return;
    }
    this.pipeline_runs = db.runs;
  }

  private async savePipelineRuns(): Promise<void> {
    this.ensurePathExists(this.root_path);
    const data = JSON.stringify(
      { version: PIPELINE_DATABASE_VERSION, runs: this.pipeline_runs },
      null,
      2
    );
    try {
      await safeFs.writeFileAtomic(this.pipelineDbPath, data);
    } catch (err: any) {
      console.error(`Failed to write pipeline database: ${err?.message ?? err}`);
    }
  }

  private startPipelineEngine(): void {
    if (this.pipelineTimer) return;
    this.pipelineTimer = setInterval(() => {
      void this.advancePipelineRuns().catch((err) => {
        console.error(`Pipeline engine failed: ${err?.message ?? err}`);
      });
    }, PIPELINE_TICK_MS);
    this.pipelineTimer.unref?.();
    void this.advancePipelineRuns().catch((err) => {
      console.error(`Pipeline engine failed: ${err?.message ?? err}`);
    });
  }

  /** Exposed for tests and for kicking the engine after a user action. */
  async advancePipelineRuns(): Promise<void> {
    if (this.pipelineAdvancing || this.starting_up) return;
    this.pipelineAdvancing = true;
    try {
      for (const run of [...this.pipeline_runs]) {
        if (run.status === 'running') {
          await this.advancePipelineRun(run);
        }
      }
    } finally {
      this.pipelineAdvancing = false;
    }
  }

  private findPipelineRun(runId: string): PipelineRun | undefined {
    return this.pipeline_runs.find((run) => run.id === runId);
  }

  private findPipelineStepByInstanceId(
    instanceId: string
  ): { run: PipelineRun; step: PipelineStepRun } | undefined {
    for (const run of this.pipeline_runs) {
      const step = run.steps.find((candidate) => candidate.instanceId === instanceId);
      if (step) return { run, step };
    }
    return undefined;
  }

  private pipelineStageIdSet(): Set<string> {
    const ids = new Set<string>();
    for (const run of this.pipeline_runs) {
      for (const step of run.steps) ids.add(step.instanceId);
    }
    return ids;
  }

  private pipelineMemoryScope(catalogue: string, pipeline: string, stepId: string): string {
    return `pipeline:${catalogue}:${pipeline}:${stepId}`;
  }

  private async writePipelineSnapshot(run: PipelineRun): Promise<void> {
    try {
      this.ensurePathExists(run.groupDir);
      await safeFs.writeFileAtomic(
        path.join(run.groupDir, 'pipeline-run.json'),
        JSON.stringify(run, null, 2)
      );
    } catch (err: any) {
      console.warn(`Failed to write pipeline snapshot: ${err?.message ?? err}`);
    }
  }

  private stepGated(run: PipelineRun, stepId: string): boolean {
    if (run.unattended) return false;
    if (run.approvedStepIds?.includes(stepId)) return false;
    const definition = run.definition.steps.find((step) => step.id === stepId);
    const value = definition?.checkpoint ?? 'inherit';
    if (value === 'auto') return false;
    if (value === 'ask') return true;
    return run.checkpointMode === 'ask';
  }

  private pipelineStepDependencies(run: PipelineRun, stepId: string): string[] {
    const definition = run.definition.steps.find((step) => step.id === stepId);
    return definition ? pipelineDependencies(definition) : [];
  }

  private pipelineDescendants(run: PipelineRun, stepId: string): Set<string> {
    const affected = new Set<string>([stepId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const definition of run.definition.steps) {
        if (affected.has(definition.id)) continue;
        const deps = pipelineDependencies(definition);
        if (deps.some((dep) => affected.has(dep))) {
          affected.add(definition.id);
          changed = true;
        }
      }
    }
    return affected;
  }

  private markPipelineFailed(run: PipelineRun, step: PipelineStepRun, message: string): void {
    step.status = 'failed';
    step.error = message;
    step.completedAt = new Date().toISOString();
    run.status = 'failed';
    run.completedAt = new Date().toISOString();
    for (const other of run.steps) {
      if (other.status === 'pending' || other.status === 'ready') other.status = 'skipped';
    }
  }

  private verifyPipelineStepOutputs(run: PipelineRun, sourceStepId: string): string | null {
    for (const definition of run.definition.steps) {
      for (const ref of Object.values(definition.inputs ?? {})) {
        const parsed = parseOutputRef(ref);
        if (!parsed || parsed.stepId !== sourceStepId) continue;
        try {
          const resolved = resolvePipelineInputRef(run, ref);
          if (!outputExists(resolved)) {
            return `Required output for step "${definition.id}" is missing: ${resolved}`;
          }
        } catch (err: any) {
          return err?.message ?? String(err);
        }
      }
    }
    return null;
  }

  private validateStepParams(
    schema: Record<string, any>,
    params: Record<string, unknown>,
    ignoreMissingKeys: string[] = []
  ): string[] {
    if (!schema || Object.keys(schema).length === 0) return [];
    const toValidate: Record<string, unknown> = { ...params };
    for (const key of ignoreMissingKeys) delete toValidate[key];
    try {
      const validator = pipelineValidator.compile(schema);
      if (validator(toValidate)) return [];
      return (validator.errors ?? []).map(
        (err) => `${err.instancePath || '/'} ${err.message ?? 'is invalid'}`
      );
    } catch (err: any) {
      return [`Schema validation failed: ${err?.message ?? err}`];
    }
  }

  private readInstanceParams(instance: IWorkflowInstance): Record<string, unknown> {
    const params = this.readJsonFile<Record<string, unknown>>(
      path.join(instance.path, 'glacier-params.json')
    );
    return params ?? (instance.params as Record<string, unknown>) ?? {};
  }

  private writeInstanceParams(instance: IWorkflowInstance, params: Record<string, unknown>): void {
    const result = safeFs.writeFileSync(
      path.join(instance.path, 'glacier-params.json'),
      JSON.stringify(params, null, 2)
    );
    if (!result.ok) {
      throw new Error(`Failed to write stage parameters: ${result.error.message}`);
    }
    const local = this.workflow_instances.find((candidate) => candidate.id === instance.id);
    if (local) local.params = params as IWorkflowParams;
  }

  private async advancePipelineRun(run: PipelineRun): Promise<void> {
    let changed = false;

    for (const step of run.steps) {
      if (step.status !== 'running') continue;
      const instance = this.workflow_instances.find(
        (candidate) => candidate.id === step.instanceId
      );
      if (!instance) {
        this.markPipelineFailed(run, step, `Stage instance ${step.instanceId} no longer exists.`);
        changed = true;
        continue;
      }
      const status = await this.updateWorkflowInstanceStatus(instance);
      if (status !== instance.status) this.recordRunWorkflow(instance, status);
      if (status === WorkflowStatus.Completed) {
        const missing = this.verifyPipelineStepOutputs(run, step.id);
        if (missing) {
          this.markPipelineFailed(run, step, missing);
        } else {
          step.status = 'completed';
          step.completedAt = new Date().toISOString();
          step.error = undefined;
        }
        changed = true;
      } else if (status === WorkflowStatus.Failed) {
        this.markPipelineFailed(run, step, 'Stage workflow failed.');
        changed = true;
      } else if (status === WorkflowStatus.Cancelled) {
        step.status = 'cancelled';
        step.completedAt = new Date().toISOString();
        run.status = 'cancelled';
        run.completedAt = new Date().toISOString();
        for (const other of run.steps) {
          if (other.status === 'pending' || other.status === 'ready') other.status = 'skipped';
        }
        changed = true;
      }
    }

    if (run.status === 'failed' || run.status === 'cancelled' || run.status === 'completed') {
      if (changed) {
        await this.savePipelineRuns();
        await this.writePipelineSnapshot(run);
      }
      return;
    }

    const running = run.steps.some((step) => step.status === 'running');
    const ready: PipelineStepRun[] = run.steps.filter((step) => step.status === 'ready');
    for (const step of run.steps) {
      if (step.status !== 'pending') continue;
      const deps = this.pipelineStepDependencies(run, step.id);
      const allDone = deps.every(
        (dep) => run.steps.find((candidate) => candidate.id === dep)?.status === 'completed'
      );
      if (allDone) {
        step.status = 'ready';
        ready.push(step);
        changed = true;
      }
    }

    if (running) {
      if (changed) {
        await this.savePipelineRuns();
        await this.writePipelineSnapshot(run);
      }
      return;
    }

    if (ready.length > 0) {
      const gated = ready.filter((step) => this.stepGated(run, step.id));
      if (gated.length > 0) {
        run.status = 'waiting';
        run.blockedStepIds = ready.map((step) => step.id);
        await this.savePipelineRuns();
        await this.writePipelineSnapshot(run);
        return;
      }
      // Serial execution keeps mutations and status recording predictable.
      const next = ready[0];
      run.status = 'running';
      await this.launchPipelineStep(run, next);
      await this.savePipelineRuns();
      await this.writePipelineSnapshot(run);
      return;
    }

    const pending = run.steps.filter((step) => step.status === 'pending');
    if (pending.length === 0) {
      run.status = 'completed';
      run.completedAt = new Date().toISOString();
    } else {
      run.status = 'failed';
      run.completedAt = new Date().toISOString();
      run.steps
        .filter((step) => step.status === 'pending' || step.status === 'ready')
        .forEach((step) => {
          step.status = 'skipped';
        });
    }
    await this.savePipelineRuns();
    await this.writePipelineSnapshot(run);
  }

  private async launchPipelineStep(run: PipelineRun, step: PipelineStepRun): Promise<void> {
    const instance = this.workflow_instances.find(
      (candidate) => candidate.id === step.instanceId
    );
    if (!instance) {
      this.markPipelineFailed(run, step, `Stage instance ${step.instanceId} no longer exists.`);
      return;
    }
    let bindings: Record<string, string>;
    try {
      bindings = resolvePipelineInputs(run, step.id);
    } catch (err: any) {
      this.markPipelineFailed(run, step, err?.message ?? String(err));
      return;
    }
    for (const [target, value] of Object.entries(bindings)) {
      if (!outputExists(value)) {
        this.markPipelineFailed(
          run,
          step,
          `Input "${target}" is missing upstream output: ${value}`
        );
        return;
      }
    }

    const params = { ...this.readInstanceParams(instance), ...bindings };
    const schema = this.readJsonFile<Record<string, any>>(
      path.join(instance.path, 'glacier-schema.json')
    );
    const schemaKeys = new Set<string>();
    const collectKeys = (properties: Record<string, any> = {}) => {
      for (const key of Object.keys(properties)) schemaKeys.add(key);
    };
    collectKeys(schema?.properties ?? {});
    for (const def of Object.values(schema?.$defs ?? schema?.definitions ?? {})) {
      collectKeys((def as any)?.properties ?? {});
    }
    const ignored = Object.keys(bindings).filter((key) => !schemaKeys.has(key));
    const errors = this.validateStepParams(schema ?? {}, params, ignored);
    if (errors.length > 0) {
      this.markPipelineFailed(run, step, `Stage parameters are invalid: ${errors.join('; ')}`);
      return;
    }

    const profileValue = params.profile;
    delete params.profile;
    const profile =
      step.profile ??
      (typeof profileValue === 'string'
        ? profileValue
        : Array.isArray(profileValue) && profileValue.length > 0
          ? profileValue.join(',')
          : undefined);

    this.writeInstanceParams(instance, params);
    step.inputBindings = bindings;
    step.status = 'running';
    step.startedAt = new Date().toISOString();
    run.status = 'running';
    try {
      await this.runWorkflow(instance, params as IWorkflowParams, profile ? { profile } : {});
    } catch (err: any) {
      this.markPipelineFailed(run, step, err?.message ?? String(err));
    }
  }

  private findCataloguePipeline(
    catalogueName: string,
    pipelineName: string
  ): { catalogue: Catalogue; pipeline: CataloguePipeline } | null {
    const catalogue = this.catalogues.find(
      (candidate) => candidate.source === catalogueName || candidate.name === catalogueName
    );
    if (!catalogue) return null;
    const pipeline = (catalogue.pipelines ?? []).find(
      (candidate) => candidate.name === pipelineName
    );
    if (!pipeline) return null;
    return { catalogue, pipeline };
  }

  /** Validate every stage using its snapshot schema and current parameters. */
  async validatePipelineRun(runId: string): Promise<PipelineValidationResult> {
    const run = this.findPipelineRun(runId);
    if (!run) throw new Error(`Pipeline run ${runId} not found.`);
    const issues: PipelineValidationIssue[] = [];
    for (const step of run.steps) {
      const instance = this.workflow_instances.find(
        (candidate) => candidate.id === step.instanceId
      );
      if (!instance) {
        issues.push({ stepId: step.id, path: '', message: 'Stage instance is missing.' });
        continue;
      }
      let bindings: Record<string, string> = {};
      try {
        bindings = resolvePipelineInputs(run, step.id);
      } catch (err: any) {
        issues.push({ stepId: step.id, path: '', message: err?.message ?? String(err) });
        continue;
      }
      const params = { ...this.readInstanceParams(instance), ...bindings };
      const schema = this.readJsonFile<Record<string, any>>(
        path.join(instance.path, 'glacier-schema.json')
      );
      const errors = this.validateStepParams(schema ?? {}, params);
      for (const message of errors) issues.push({ stepId: step.id, path: '', message });
    }
    return { ok: issues.length === 0, issues };
  }

  async createPipelineRun(
    catalogueName: string,
    pipelineName: string,
    opts: PipelineCreateOptions = {}
  ): Promise<PipelineRun> {
    const found = this.findCataloguePipeline(catalogueName, pipelineName);
    if (!found) throw new Error(`Pipeline "${pipelineName}" not found.`);
    const { catalogue, pipeline } = found;
    if (pipeline.error) throw new Error(pipeline.error);
    if (!pipeline.resolved || pipeline.resolved.length === 0) {
      throw new Error(`Pipeline "${pipelineName}" has not been resolved.`);
    }

    const existingNames = [
      ...this.workflow_instances.map((instance) => instance.id),
      ...this.pipeline_runs.map((run) => run.runName)
    ];
    const runName = generateUniqueName(existingNames);
    const checkpointMode: PipelineCheckpointMode =
      opts.checkpoint ??
      pipeline.checkpoint ??
      (this.settingsGet('pipelineCheckpointDefault') === 'ask' ? 'ask' : 'auto');

    // Check all stage workflows before creating anything.
    const missing: string[] = [];
    for (const step of pipeline.resolved) {
      try {
        this.resolveWorkflowVersion(step.workflowId, step.entry.version ?? 'latest');
      } catch (err: any) {
        missing.push(`${step.workflowName}: ${err?.message ?? err}`);
      }
    }
    if (missing.length > 0) {
      throw new Error(`Install the pipeline workflows first: ${missing.join('; ')}`);
    }

    const groupDir = path.join(getOutputPath(), 'pipelines', runName);
    this.ensurePathExists(groupDir);
    const createdAt = new Date().toISOString();
    const run: PipelineRun = {
      id: runName,
      name: pipeline.name,
      runName,
      catalogue: catalogue.source ?? catalogue.name,
      definition: {
        name: pipeline.name,
        description: pipeline.description,
        checkpoint: pipeline.checkpoint,
        steps: pipeline.steps
      },
      checkpointMode,
      status: 'ready',
      steps: [],
      groupDir,
      unattended: false,
      blockedStepIds: [],
      approvedStepIds: [],
      memoryScope: '',
      createdAt
    };

    const createdInstances: IWorkflowInstance[] = [];
    try {
      for (const resolvedStep of pipeline.resolved) {
        const outputDir = path.join(groupDir, resolvedStep.definition.id);
        this.ensurePathExists(outputDir);
        const memoryScope = this.pipelineMemoryScope(
          catalogue.source ?? catalogue.name,
          pipeline.name,
          resolvedStep.definition.id
        );
        const instance = await this.createWorkflowInstance(
          resolvedStep.workflowId,
          resolvedStep.entry.version ?? 'latest',
          {
            name: `${runName}-${resolvedStep.definition.id}`,
            entry: resolvedStep.entry,
            pipeline: {
              runId: run.id,
              stepId: resolvedStep.definition.id,
              outputDir,
              memoryScope,
              params: resolvedStep.definition.params
            }
          }
        );
        createdInstances.push(instance);
        run.steps.push({
          id: resolvedStep.definition.id,
          instanceId: instance.id,
          instancePath: instance.path,
          workflowId: resolvedStep.workflowId,
          workflowName: resolvedStep.workflowName,
          entry: resolvedStep.entry,
          status: 'pending',
          outputsDir: outputDir,
          outputs: resolvedStep.outputs,
          profile: resolvedStep.definition.profile
        });
      }

      for (const step of run.steps) {
        const bindings = resolvePipelineInputs(run, step.id);
        step.inputBindings = bindings;
        const instance = this.workflow_instances.find(
          (candidate) => candidate.id === step.instanceId
        );
        if (instance) {
          const params = { ...this.readInstanceParams(instance), ...bindings };
          this.writeInstanceParams(instance, params);
          const provenance = this.readJsonFile<InstanceProvenance>(
            path.join(instance.path, 'glacier-instance.json')
          );
          if (provenance?.pipeline) {
            provenance.pipeline.inputBindings = bindings;
            await this.writeJsonFile(
              path.join(instance.path, 'glacier-instance.json'),
              provenance,
              'instance metadata'
            );
          }
        }
      }
    } catch (err) {
      for (const instance of createdInstances) {
        try {
          await this.deleteWorkflowInstance(instance, { allowPipelineManaged: true });
        } catch {
          /* best effort cleanup */
        }
      }
      throw err;
    }

    run.memoryScope = this.pipelineMemoryScope(
      catalogue.source ?? catalogue.name,
      pipeline.name,
      '*'
    );
    this.pipeline_runs.push(run);
    await this.savePipelineRuns();
    await this.writePipelineSnapshot(run);
    if (opts.start) await this.startPipelineRun(run.id);
    return run;
  }

  async listPipelineRuns(): Promise<PipelineRun[]> {
    return this.pipeline_runs.map((run) => structuredClone(run));
  }

  getPipelineRun(runId: string): PipelineRun {
    const run = this.findPipelineRun(runId);
    if (!run) throw new Error(`Pipeline run ${runId} not found.`);
    return structuredClone(run);
  }

  async listRuns(opts: { includePipelineStages?: boolean } = {}): Promise<RunSummary[]> {
    const instances = await this.listWorkflowInstances();
    const stageIds = this.pipelineStageIdSet();
    const runs: RunSummary[] = [];
    for (const instance of instances) {
      if (!opts.includePipelineStages && stageIds.has(instance.id)) continue;
      runs.push({
        kind: 'workflow',
        id: instance.id,
        name: instance.name,
        status: instance.status ?? WorkflowStatus.Unknown,
        progress: instance.progress,
        launchTime: instance.launch_time,
        workflowName: instance.workflow_version?.name,
        instance
      });
    }
    for (const run of this.pipeline_runs) {
      const completed = run.steps.filter((step) => step.status === 'completed').length;
      const current =
        run.steps.find((step) => step.status === 'running') ??
        run.steps.find((step) => step.status === 'ready') ??
        run.steps.find((step) => step.status === 'pending');
      runs.push({
        kind: 'pipeline',
        id: run.id,
        name: run.name,
        status: run.status,
        progress:
          run.steps.length > 0 ? Math.round((completed / run.steps.length) * 100) : 0,
        launchTime: run.startedAt ?? run.createdAt,
        pipelineName: run.name,
        stageCount: run.steps.length,
        completedStages: completed,
        currentStage: current?.id,
        waiting: run.status === 'waiting',
        pipeline: run
      });
    }
    return runs;
  }

  async startPipelineRun(runId: string): Promise<PipelineRun> {
    const run = this.findPipelineRun(runId);
    if (!run) throw new Error(`Pipeline run ${runId} not found.`);
    if (run.status !== 'ready') throw new Error('Pipeline has already been started.');
    const validation = await this.validatePipelineRun(runId);
    if (!validation.ok) {
      throw new Error(
        `Pipeline parameters are invalid: ${validation.issues
          .map((issue) => `${issue.stepId}: ${issue.message}`)
          .join('; ')}`
      );
    }
    run.status = 'running';
    run.startedAt = new Date().toISOString();
    run.blockedStepIds = [];
    await this.savePipelineRuns();
    await this.writePipelineSnapshot(run);
    await this.advancePipelineRuns();
    return structuredClone(run);
  }

  async continuePipelineRun(
    runId: string,
    opts: { unattended?: boolean } = {}
  ): Promise<PipelineRun> {
    const run = this.findPipelineRun(runId);
    if (!run) throw new Error(`Pipeline run ${runId} not found.`);
    if (run.status !== 'waiting') throw new Error('Pipeline is not waiting.');
    if (opts.unattended) run.unattended = true;
    run.approvedStepIds = [...(run.approvedStepIds ?? []), ...run.blockedStepIds];
    run.blockedStepIds = [];
    run.status = 'running';
    await this.savePipelineRuns();
    await this.writePipelineSnapshot(run);
    await this.advancePipelineRuns();
    return structuredClone(run);
  }

  async cancelPipelineRun(runId: string): Promise<PipelineRun> {
    const run = this.findPipelineRun(runId);
    if (!run) throw new Error(`Pipeline run ${runId} not found.`);
    for (const step of run.steps) {
      if (step.status === 'running') {
        const instance = this.workflow_instances.find(
          (candidate) => candidate.id === step.instanceId
        );
        if (instance?.processes.length) {
          try {
            await this.cancelWorkflowInstance(instance);
          } catch {
            /* best effort */
          }
        }
        step.status = 'cancelled';
        step.completedAt = new Date().toISOString();
      } else if (step.status === 'pending' || step.status === 'ready') {
        step.status = 'skipped';
      }
    }
    run.status = 'cancelled';
    run.completedAt = new Date().toISOString();
    run.blockedStepIds = [];
    await this.savePipelineRuns();
    await this.writePipelineSnapshot(run);
    return structuredClone(run);
  }

  async retryPipelineRunFromStage(runId: string, stepId: string): Promise<PipelineRun> {
    const run = this.findPipelineRun(runId);
    if (!run) throw new Error(`Pipeline run ${runId} not found.`);
    const target = run.steps.find((step) => step.id === stepId);
    if (!target) throw new Error(`Pipeline stage ${stepId} not found.`);
    const affected = this.pipelineDescendants(run, stepId);
    for (const step of run.steps) {
      if (!affected.has(step.id)) continue;
      const instance = this.workflow_instances.find(
        (candidate) => candidate.id === step.instanceId
      );
      if (instance) {
        if (step.status === 'running' && instance.processes.length > 0) {
          try {
            await this.cancelWorkflowInstance(instance);
          } catch {
            /* best effort */
          }
        }
        await this.resetWorkflowInstanceStatus(instance);
      }
      step.status = 'pending';
      step.startedAt = undefined;
      step.completedAt = undefined;
      step.error = undefined;
    }
    run.approvedStepIds = (run.approvedStepIds ?? []).filter((id) => !affected.has(id));
    run.blockedStepIds = [];
    run.status = 'running';
    run.completedAt = undefined;
    await this.savePipelineRuns();
    await this.writePipelineSnapshot(run);
    await this.advancePipelineRuns();
    return structuredClone(run);
  }

  async deletePipelineRun(
    runId: string,
    opts: { deleteOutputs?: boolean } = {}
  ): Promise<void> {
    const run = this.findPipelineRun(runId);
    if (!run) throw new Error(`Pipeline run ${runId} not found.`);
    if (run.status === 'running') throw new Error('Cancel the pipeline before deleting it.');
    for (const step of run.steps) {
      const instance = this.workflow_instances.find(
        (candidate) => candidate.id === step.instanceId
      );
      if (instance) {
        await this.deleteWorkflowInstance(instance, { allowPipelineManaged: true });
      }
    }
    if (opts.deleteOutputs && safeFs.existsSync(run.groupDir)) {
      safeFs.rmSync(run.groupDir, { recursive: true, force: true });
    }
    this.pipeline_runs = this.pipeline_runs.filter((candidate) => candidate.id !== runId);
    await this.savePipelineRuns();
  }

  async savePipelineStageProfile(
    runId: string,
    stepId: string,
    profile: string
  ): Promise<PipelineRun> {
    const run = this.findPipelineRun(runId);
    if (!run) throw new Error(`Pipeline run ${runId} not found.`);
    const step = run.steps.find((candidate) => candidate.id === stepId);
    if (!step) throw new Error(`Pipeline stage ${stepId} not found.`);
    step.profile = profile;
    await this.savePipelineRuns();
    return structuredClone(run);
  }

  async openPipelineOutput(runId: string): Promise<void> {
    const run = this.findPipelineRun(runId);
    if (!run) throw new Error(`Pipeline run ${runId} not found.`);
    if (!safeFs.existsSync(run.groupDir)) {
      throw new Error(`Pipeline output folder does not exist: ${run.groupDir}`);
    }
    const s = await getShell();
    return s.openPath(run.groupDir);
  }

  async getPipelineRunDiskUsage(runId: string): Promise<number> {
    const run = this.findPipelineRun(runId);
    if (!run) throw new Error(`Pipeline run ${runId} not found.`);
    let total = 0;
    for (const step of run.steps) {
      const instance = this.workflow_instances.find(
        (candidate) => candidate.id === step.instanceId
      );
      if (instance) total += await this.getInstanceDiskUsage(instance);
    }
    return total;
  }

  getPipelineDefinitions(): Array<Record<string, unknown>> {
    return this.catalogues.flatMap((catalogue) =>
      (catalogue.pipelines ?? []).map((pipeline) => ({
        catalogue: catalogue.source ?? catalogue.name,
        catalogueName: catalogue.name,
        name: pipeline.name,
        description: pipeline.description,
        checkpoint: pipeline.checkpoint,
        steps: pipeline.steps,
        error: pipeline.error,
        warnings: pipeline.warnings
      }))
    );
  }

  getInstallableReposList(): IRepoVersions[] {
    return this.installable_repos;
  }

  async addInstallableRepo(url: string) {
    const { repo: name } = parseRepoUrl(url);
    let versions = await getRepoTags(url);
    if (versions.length === 0) {
      versions = await getRepoBranches(url);
    }
    if (versions.length === 0) {
      throw new Error(`No tags or branches found for repository: ${url}`);
    }
    let version;
    if (versions.includes('main')) {
      version = 'main';
    } else {
      version = versions[0];
    }
    this.installable_repos.push({
      id: `${url}`,
      name: name,
      url: url,
      path: '',
      version: version,
      versions: versions
    });
    return '';
  }

  getWorkflowInformation(instance: IWorkflowVersion): Record<string, string> {
    if (!instance || !instance.path) {
      return { error: 'Invalid workflow instance.' };
    }

    let title = '';
    let description = '';

    // Read schema file
    const schemaFile = path.join(instance.path, 'nextflow_schema.json');
    const schemaResult = safeFs.readFileSync(schemaFile);
    if (schemaResult.ok) {
      try {
        const schema = JSON.parse(schemaResult.data);
        title = schema.title || instance.name;
        description = schema.description || '';
      } catch {
        title = instance.name;
        description = '';
      }
    } else {
      title = instance.name;
      description = '';
    }

    const info: Record<string, string> = {};
    info['title'] = title;
    info['description'] = description;
    return info;
  }

  getWorkflowReadme(instance: IWorkflowInstance): string {
    if (!instance || !instance.workflow_version) {
      return 'Invalid workflow instance.';
    }
    const readmeFile = path.join(instance.workflow_version.path, 'README.md');
    const readResult = safeFs.readFileSync(readmeFile);
    if (readResult.ok) {
      return readResult.data;
    } else {
      throw new Error('No README.md file found for this workflow.');
    }
  }

  getWorkflowLicense(instance: IWorkflowInstance): string {
    if (!instance || !instance.workflow_version) {
      return 'Invalid workflow instance.';
    }
    const licenseFile = path.join(instance.workflow_version.path, 'LICENSE');
    const readResult = safeFs.readFileSync(licenseFile);
    if (readResult.ok) {
      return readResult.data;
    } else {
      throw new Error('No LICENSE file found for this workflow.');
    }
  }

  settingsGet<K extends keyof StoreSchema>(key: K): StoreSchema[K] | undefined {
    return settings.get(key);
  }

  settingsSet<K extends keyof StoreSchema>(key: K, value: StoreSchema[K]): void {
    settings.set(key, value);
  }

  async openWebPage(url: string) {
    const s = await getShell();
    return s.openExternal(url);
  }

  async getEnvironmentStatus(key: string) {
    return getEnvironmentStatus(key);
  }

  async performEnvironmentAction(key: string, action: string, onProgress?: (msg: string) => void) {
    return performEnvironmentAction(key, action, onProgress);
  }

  async parseCatalogues() {
    this.catalogues = [];
    this.catalogueParseErrors = [];

    if (!safeFs.existsSync(this.catalogues_path)) {
      console.log(`Catalogues path ${this.catalogues_path} does not exist.`);
      return;
    }
    const owners = safeFs.readdirSync(this.catalogues_path);
    if (!owners.ok) {
      console.warn(`Cannot read catalogues directory: ${owners.error.message}`);
      return;
    }
    for (const owner of owners.data) {
      try {
        const ownerPath = path.join(this.catalogues_path, owner);
        const ownerStat = safeFs.statSync(ownerPath);
        if (!ownerStat.ok || !ownerStat.data.isDirectory()) continue;
        const repoDirs = safeFs.readdirSync(ownerPath);
        if (!repoDirs.ok) continue;
        for (const repo of repoDirs.data) {
          try {
            const repoPath = path.join(ownerPath, repo);
            const repoStat = safeFs.statSync(repoPath);
            if (!repoStat.ok || !repoStat.data.isDirectory()) continue;

            const cat_file = path.join(repoPath, 'catalogue.json');
            const catRead = safeFs.readFileSync(cat_file);
            if (!catRead.ok) {
              this.catalogueParseErrors.push({
                source: `${owner}/${repo}`,
                error:
                  catRead.error.code === 'ENOENT'
                    ? `Not a GLACIER catalogue: catalogue.json was not found (${cat_file}).`
                    : `Failed to read catalogue.json: ${catRead.error.message}`
              });
              continue;
            }
            let cat_contents = catRead.data;
            let js: any;
            try {
              js = JSON.parse(cat_contents);
            } catch (err) {
              this.catalogueParseErrors.push({
                source: `${owner}/${repo}`,
                error: `Failed to parse catalogue.json: ${err}`
              });
              continue;
            }
            js['source'] = `${owner}/${repo}`;
            js['base_dir'] = repoPath;
            this.annotateCatalogueConfigErrors(js);
            this.annotateCataloguePipelines(js as Catalogue);
            if (js['scheme_url']) {
              try {
                const response = await fetch(js['scheme_url']);
                if (response.ok) {
                  const remoteScheme = await response.json();
                  js['scheme'] = { ...remoteScheme, ...js['scheme'] };
                }
              } catch (err) {
                console.error(`Failed to fetch scheme from ${js['scheme_url']}: ${err}`);
              }
            }
            this.catalogues.push(js);
          } catch (err) {
            console.warn(`Skipping malformed catalogue repo ${owner}/${repo}: ${err}`);
            continue;
          }
        }
      } catch (err) {
        console.warn(`Skipping malformed catalogue owner ${owner}: ${err}`);
        continue;
      }
    }
  }

  async refreshCatalogues() {
    this.parseWorkflows();
    await this.parseCatalogues();
    await this.revertOrphanedWorkflows();
  }

  private findExistingCatalogue(
    owner: string,
    repo: string
  ): { catalogue?: Catalogue; existingPath?: string } {
    const parsed = this.catalogues.find((cat) => {
      const parts = (cat.source || '').split('/');
      if (parts.length !== 2) return false;
      return (
        parts[0].toLowerCase() === owner.toLowerCase() &&
        parts[1].split('@')[0].toLowerCase() === repo.toLowerCase()
      );
    });
    if (parsed) return { catalogue: parsed };

    const ownerDir = path.join(this.catalogues_path, owner);
    const entries = safeFs.readdirWithFileTypesSync(ownerDir);
    if (!entries.ok) return {};

    const match = entries.data.find(
      (entry) =>
        entry.isDirectory() && entry.name.split('@')[0].toLowerCase() === repo.toLowerCase()
    );
    if (!match) return {};

    const existingPath = path.join(ownerDir, match.name);
    return {
      catalogue: this.catalogues.find((cat) => cat.base_dir === existingPath),
      existingPath
    };
  }

  private validateCatalogueContents(js: any, baseDir?: string) {
    if (
      !js ||
      typeof js !== 'object' ||
      typeof js.name !== 'string' ||
      !js.name.trim() ||
      !Array.isArray(js.sections)
    ) {
      throw new Error('Invalid catalogue.json: expected a non-empty name and a sections array.');
    }
    for (const section of js.sections) {
      if (!section || typeof section !== 'object' || typeof section.name !== 'string') {
        throw new Error('Invalid catalogue.json: every section must have a name.');
      }
      if (!Array.isArray(section.workflows)) {
        throw new Error(
          `Invalid catalogue.json: section "${section.name}" must contain a workflows array.`
        );
      }
      for (const workflow of section.workflows) {
        if (!workflow || typeof workflow !== 'object') {
          throw new Error(
            `Invalid catalogue.json: section "${section.name}" contains an invalid workflow entry.`
          );
        }
        if (typeof workflow.name !== 'string' || typeof workflow.repo !== 'string') {
          throw new Error(
            `Invalid catalogue.json: every workflow in section "${section.name}" needs a name and repo.`
          );
        }
        if (
          workflow.parameters !== undefined &&
          (typeof workflow.parameters !== 'object' ||
            workflow.parameters === null ||
            Array.isArray(workflow.parameters))
        ) {
          throw new Error(
            `Invalid catalogue.json: workflow "${workflow.name}" parameters must be an object.`
          );
        }
        if (workflow.config !== undefined) {
          if (typeof workflow.config !== 'string' || !workflow.config.trim()) {
            throw new Error(
              `Invalid catalogue.json: workflow "${workflow.name}" config must be a non-empty string.`
            );
          }
          if (baseDir) {
            try {
              loadCatalogueConfig(baseDir, workflow.config);
            } catch (err: any) {
              throw new Error(
                `Invalid catalogue.json: workflow "${workflow.name}" config: ${
                  err?.message ?? 'failed to load'
                }`
              );
            }
          }
        }
      }
    }
  }

  /** Resolve and annotate catalogue pipelines without dropping the catalogue. */
  private annotateCataloguePipelines(catalogue: Catalogue) {
    if (!catalogue || !('pipelines' in catalogue) || catalogue.pipelines === undefined) return;
    if (!Array.isArray(catalogue.pipelines)) {
      console.warn(`Invalid pipelines in catalogue ${catalogue.source}: expected an array.`);
      catalogue.pipelines = [];
      return;
    }
    const annotated: CataloguePipeline[] = [];
    for (const pipeline of catalogue.pipelines as CataloguePipeline[]) {
      if (!pipeline || typeof pipeline !== 'object') continue;
      try {
        const result = validatePipelineDefinition(pipeline, catalogue as any);
        annotated.push({
          ...pipeline,
          error: result.error,
          warnings: result.warnings,
          resolved: result.error ? undefined : result.resolved
        });
      } catch (err: any) {
        annotated.push({
          ...pipeline,
          error: err?.message ?? 'Pipeline validation failed.'
        });
      }
    }
    catalogue.pipelines = annotated;
  }

  /** Record override-file load failures without dropping the whole catalogue. */
  private annotateCatalogueConfigErrors(catalogue: Catalogue) {
    if (!catalogue?.base_dir) return;
    for (const section of catalogue.sections || []) {
      for (const workflow of section.workflows || []) {
        if (!workflow?.config) continue;
        try {
          loadCatalogueConfig(catalogue.base_dir, workflow.config);
          delete workflow.config_error;
        } catch (err: any) {
          workflow.config_error = err?.message ?? 'Invalid catalogue config file.';
          console.warn(`Catalogue ${catalogue.source}: ${workflow.config_error}`);
        }
      }
    }
  }

  private resolveCatalogueDir(source: string): string {
    const parts = source.split('/');
    if (parts.length !== 2) {
      throw new Error(`Invalid catalogue source: ${source}`);
    }
    const [owner, repo] = parts;
    if (
      !owner ||
      !repo ||
      owner === '.' ||
      owner === '..' ||
      repo === '.' ||
      repo === '..' ||
      owner.includes('\\') ||
      repo.includes('\\')
    ) {
      throw new Error(`Invalid catalogue source: ${source}`);
    }

    const root = path.resolve(this.catalogues_path);
    const catPath = path.resolve(root, owner, repo);
    const relative = path.relative(root, catPath);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error(`Invalid catalogue source: ${source}`);
    }
    return catPath;
  }

  async addCatalogue(url: string, version: string) {
    console.log(`Adding catalogue repository ${url} version ${version || 'default'}`);
    if (!url.includes('/')) {
      url = `${url}/glacier-catalogue`;
    }
    const { owner, repo } = parseRepoUrl(url);

    const existing = this.findExistingCatalogue(owner, repo);
    if (existing.catalogue) {
      throw new Error(
        `${owner}/${repo} is already added as the catalogue "${existing.catalogue.name}". ` +
          'Use Check for Updates instead of adding it again.'
      );
    }
    if (existing.existingPath) {
      throw new Error(
        `A folder already exists for ${owner}/${repo} at ${existing.existingPath}. ` +
          'Remove it from the Catalogue loading results before adding it again.'
      );
    }

    const ref = await resolveRepoVersion(url, version);
    if (!(await remoteFileExists(url, ref, 'catalogue.json'))) {
      throw new Error(
        `${owner}/${repo} is not a GLACIER catalogue: catalogue.json was not found on "${ref}". ` +
          'Use Add Workflow for workflow repositories.'
      );
    }

    const cloned = await cloneRepo(url, this.catalogues_path, version);
    try {
      const cat_file = path.join(cloned.path, 'catalogue.json');
      const catRead = safeFs.readFileSync(cat_file);
      if (!catRead.ok) {
        throw new Error(
          `Failed to read catalogue.json from ${cloned.path}: ${catRead.error.message}`
        );
      }
      const js = JSON.parse(catRead.data);
      this.validateCatalogueContents(js, cloned.path);
      js['source'] = url;
      js['base_dir'] = cloned.path;
    } catch (err) {
      safeFs.rmSync(cloned.path, { recursive: true, force: true });
      throw err;
    }
    this.parseCatalogues(); // update catalogue
  }

  async removeCatalogue(catalogue_name: string) {
    // Remove catalogue from catalogues path
    const cat = this.catalogues.find((c) => c.name === catalogue_name);
    if (!cat) {
      throw new Error(`Catalogue ${catalogue_name} not found.`);
    }
    const cat_path = this.resolveCatalogueDir(cat.source);
    const result = safeFs.rmSync(cat_path, { recursive: true, force: true });
    if (!result.ok) {
      throw new Error(`Failed to remove catalogue ${catalogue_name}: ${result.error.message}`);
    }
    // Refresh catalogues
    this.parseCatalogues();
  }

  async removeInvalidCatalogue(source: string) {
    if (!this.catalogueParseErrors.some((err) => err.source === source)) {
      throw new Error(`${source} is not a failed catalogue entry.`);
    }
    const cat_path = this.resolveCatalogueDir(source);
    const result = safeFs.rmSync(cat_path, { recursive: true, force: true });
    if (!result.ok) {
      throw new Error(`Failed to remove ${source}: ${result.error.message}`);
    }
    await this.parseCatalogues();
  }

  async removeCatalogueSection(catalogue_name: string, section_name: string) {
    // Remove section from catalogue
    const cat = this.catalogues.find((c) => c.name === catalogue_name);
    if (!cat) {
      throw new Error(`Catalogue ${catalogue_name} not found.`);
    }
    const section_index = cat.sections.findIndex((s) => s.name === section_name);
    if (section_index === -1) {
      throw new Error(`Section ${section_name} not found in catalogue ${catalogue_name}.`);
    }
    cat.sections.splice(section_index, 1);
    // Save to catalogues path
    const owner = cat.source.split('/')[0];
    const repo = cat.source.split('/')[1];
    const cat_path = path.join(this.catalogues_path, owner, repo, 'catalogue.json');
    fs.writeFileSync(cat_path, JSON.stringify(cat, null, 2));
    // Refresh catalogues
    this.parseCatalogues();
  }

  async removeCatalogueWorkflow(
    catalogue_name: string,
    section_name: string,
    workflow_name: string
  ) {
    // Remove workflow from catalogue section
    const cat = this.catalogues.find((c) => c.name === catalogue_name);
    if (!cat) {
      throw new Error(`Catalogue ${catalogue_name} not found.`);
    }
    const section = cat.sections.find((s) => s.name === section_name);
    if (!section) {
      throw new Error(`Section ${section_name} not found in catalogue ${catalogue_name}.`);
    }
    const workflow_index = section.workflows.findIndex((w) => w.name === workflow_name);
    if (workflow_index === -1) {
      throw new Error(
        `Workflow ${workflow_name} not found in section ${section_name} of catalogue ${catalogue_name}.`
      );
    }
    section.workflows.splice(workflow_index, 1);
    // Save to catalogues path
    const owner = cat.source.split('/')[0];
    const repo = cat.source.split('/')[1];
    const cat_path = path.join(this.catalogues_path, owner, repo, 'catalogue.json');
    fs.writeFileSync(cat_path, JSON.stringify(cat, null, 2));
    // Refresh catalogues
    this.parseCatalogues();
  }

  async moveCatalogueWorkflowsToUser(
    catalogue_name: string,
    workflows: Array<{ section: string; name: string }>
  ): Promise<number> {
    const cat = this.catalogues.find((c) => c.name === catalogue_name);
    if (!cat) throw new Error(`Catalogue ${catalogue_name} not found.`);

    const user_cat_path = path.join(
      this.catalogues_path,
      'user_collection',
      'store',
      'catalogue.json'
    );
    let user_catalogue: Catalogue;
    if (safeFs.existsSync(user_cat_path)) {
      const readResult = safeFs.readFileSync(user_cat_path);
      if (readResult.ok) {
        try {
          user_catalogue = JSON.parse(readResult.data);
        } catch {
          user_catalogue = { name: 'User collection', source: 'local', sections: [] };
        }
      } else {
        user_catalogue = { name: 'User collection', source: 'local', sections: [] };
      }
    } else {
      user_catalogue = { name: 'User collection', source: 'local', sections: [] };
    }

    let moved = 0;
    for (const ref of workflows) {
      const srcSection = cat.sections.find((s) => s.name === ref.section);
      if (!srcSection) continue;
      const wf = srcSection.workflows.find((w) => w.name === ref.name);
      if (!wf) continue;

      let targetSection = user_catalogue.sections.find((s) => s.name === ref.section);
      if (!targetSection) {
        targetSection = { name: ref.section, workflows: [] };
        user_catalogue.sections.push(targetSection);
      }

      const alreadyExists = targetSection.workflows.some((w) => w.repo === wf.repo);
      if (!alreadyExists) {
        // Copy the whole entry so optional metadata (description, url, parameters)
        // is not lost when moving it between catalogues.
        const { hidden: _hidden, ...entry } = wf;
        targetSection.workflows.push(entry);
        moved++;
      }
    }

    if (moved > 0) {
      this.ensurePathExists(path.dirname(user_cat_path));
      safeFs.writeFileSync(user_cat_path, JSON.stringify(user_catalogue, null, 2));
      this.parseCatalogues();
    }

    return moved;
  }

  async uninstallCatalogueWorkflow(
    catalogue_name: string,
    section_name: string,
    workflow_name: string,
    workflow_version?: string
  ) {
    // Keep the catalogue entry — only remove the installed files from disk
    const cat = this.catalogues.find((c) => c.name === catalogue_name);
    if (!cat) {
      throw new Error(`Catalogue ${catalogue_name} not found.`);
    }
    const section = cat.sections.find((s) => s.name === section_name);
    if (!section) {
      throw new Error(`Section ${section_name} not found in catalogue ${catalogue_name}.`);
    }
    const workflow_entry = section.workflows.find(
      (w) => w.name === workflow_name && (workflow_version ? w.version === workflow_version : true)
    );
    if (!workflow_entry) {
      throw new Error(
        `Workflow ${workflow_name} not found in section ${section_name} of catalogue ${catalogue_name}.`
      );
    }
    // Delete workflow repo files from disk — only the matching version(s)
    const { owner: wf_owner, repo: wf_repo } = parseRepoUrl(workflow_entry.repo);
    const wf_id = `${wf_owner}/${wf_repo}`;
    const wf = this.workflows.find((w) => w.id === wf_id);
    if (!wf) return;

    let versionsToRemove: IWorkflowVersion[];
    if (!workflow_entry.version || workflow_entry.version === 'latest') {
      versionsToRemove = wf.versions.filter((v) => v.sourceVersion === 'latest');
    } else {
      versionsToRemove = wf.versions.filter(
        (v) => v.version === workflow_entry.version && v.sourceVersion !== 'latest'
      );
    }

    // Kill any running processes for these workflow versions before removing files
    for (const version of versionsToRemove) {
      for (const inst of this.workflow_instances) {
        if (inst.workflow_version?.id === version.id && inst.processes.length > 0) {
          await this.killWorkflowInstance(inst);
        }
      }
    }

    for (const version of versionsToRemove) {
      if (safeFs.existsSync(version.path)) {
        safeFs.rmSync(version.path, { recursive: true, force: true });
      }
      const idx = wf.versions.indexOf(version);
      if (idx !== -1) wf.versions.splice(idx, 1);
    }

    // Remove workflow entirely if no versions remain
    if (wf.versions.length === 0) {
      const wf_idx = this.workflows.indexOf(wf);
      if (wf_idx !== -1) this.workflows.splice(wf_idx, 1);
    }
  }

  async hideCatalogueSection(catalogue_name: string, section_name: string) {
    // Hide catalogue section by adding "hidden" property
    console.log('Hiding section', section_name, 'in catalogue', catalogue_name);
    const cat = this.catalogues.find((c) => c.name === catalogue_name);
    if (!cat) {
      throw new Error(`Catalogue ${catalogue_name} not found.`);
    }
    const section = cat.sections.find((s) => s.name === section_name);
    if (!section) {
      throw new Error(`Section ${section_name} not found in catalogue ${catalogue_name}.`);
    }
    section.hidden = true;
    // Save to catalogues path
    const owner = cat.source.split('/')[0];
    const repo = cat.source.split('/')[1];
    const cat_path = path.join(this.catalogues_path, owner, repo, 'catalogue.json');
    fs.writeFileSync(cat_path, JSON.stringify(cat, null, 2));
    // Refresh catalogues
    this.parseCatalogues();
  }

  async hideCatalogueWorkflow(catalogue_name: string, section_name: string, workflow_name: string) {
    // Hide workflow in catalogue section by adding "hidden" property
    const cat = this.catalogues.find((c) => c.name === catalogue_name);
    if (!cat) {
      throw new Error(`Catalogue ${catalogue_name} not found.`);
    }
    const section = cat.sections.find((s) => s.name === section_name);
    if (!section) {
      throw new Error(`Section ${section_name} not found in catalogue ${catalogue_name}.`);
    }
    const workflow = section.workflows.find((w) => w.name === workflow_name);
    if (!workflow) {
      throw new Error(
        `Workflow ${workflow_name} not found in section ${section_name} of catalogue ${catalogue_name}.`
      );
    }
    workflow.hidden = true;
    // Save to catalogues path
    const owner = cat.source.split('/')[0];
    const repo = cat.source.split('/')[1];
    const cat_path = path.join(this.catalogues_path, owner, repo, 'catalogue.json');
    fs.writeFileSync(cat_path, JSON.stringify(cat, null, 2));
    // Refresh catalogues
    this.parseCatalogues();
  }

  async updateCatalogueWorkflow(
    catalogue_name: string,
    section_name: string,
    workflow_name: string
  ) {
    // Update workflow in catalogue section by re-fetching tags/branches
    const cat = this.catalogues.find((c) => c.name === catalogue_name);
    if (!cat) {
      throw new Error(`Catalogue ${catalogue_name} not found.`);
    }
    const section = cat.sections.find((s) => s.name === section_name);
    if (!section) {
      throw new Error(`Section ${section_name} not found in catalogue ${catalogue_name}.`);
    }
    const workflow = section.workflows.find((w) => w.name === workflow_name);
    if (!workflow) {
      throw new Error(
        `Workflow ${workflow_name} not found in section ${section_name} of catalogue ${catalogue_name}.`
      );
    }
    // Re-fetch tags and branches
    const remote = workflow.url || workflow.repo;
    const tags = await getRepoTags(remote);
    const branches = await getRepoBranches(remote);
    const all_versions = tags.concat(branches);
    if (all_versions.length === 0) {
      throw new Error(`No tags or branches found for repository: ${remote}`);
    }
    let updated = false;
    let availableVersion: string | null = null;
    let branchUpdate = false;
    if (workflow.url) {
      // Shard-imported workflow: offer the newest remote tag so the user can
      // install an update in place, but keep the local identity untouched
      // until an update is actually installed. When the remote has no tags,
      // compare the installed commit against the tracked branch's remote HEAD.
      const sortedTags = sortTagsBySemver(tags);
      if (sortedTags.length > 0) {
        availableVersion = sortedTags[sortedTags.length - 1];
        updated = true;
      } else {
        const wf = this.workflows.find((w) => w.id === workflow.repo);
        const installed =
          (wf?.versions.find((v) => v.sourceVersion === 'latest') || wf?.versions[0]) ?? undefined;
        if (installed?.path) {
          const branch = (await getRepoBranch(installed.path)) || 'main';
          const remoteHeads = await getRemoteBranchHeads(remote);
          const remoteHead = remoteHeads[branch];
          const installedHead = await getRepoHeadCommit(installed.path);
          if (remoteHead && installedHead && remoteHead !== installedHead) {
            availableVersion = branch;
            updated = true;
            branchUpdate = true;
          }
        }
      }
    } else if (workflow.version === 'latest') {
      const wf = this.workflows.find((w) => w.id === workflow.repo);
      if (wf) {
        const sortedTags = sortTagsBySemver(tags);
        const newestTag = sortedTags.length > 0 ? sortedTags[sortedTags.length - 1] : null;
        const installedVersion = wf.versions.find((v) => v.sourceVersion === 'latest');
        if (newestTag && installedVersion && installedVersion.version !== newestTag) {
          updated = true;
          availableVersion = newestTag;
        } else if (newestTag && !installedVersion) {
          updated = false;
        }
      }
    } else if (!all_versions.includes(workflow.version || '')) {
      workflow.version = all_versions[0];
      updated = true;
    }
    // Save to catalogues path
    const cat_owner = cat.source.split('/')[0];
    const cat_repo = cat.source.split('/')[1];
    const cat_path = path.join(this.catalogues_path, cat_owner, cat_repo, 'catalogue.json');
    fs.writeFileSync(cat_path, JSON.stringify(cat, null, 2));
    // Refresh catalogues
    this.parseCatalogues();
    return { updated, availableVersion, ...(branchUpdate ? { branchUpdate } : {}) };
  }

  async checkCatalogueWorkflowUpdates(catalogue_name: string) {
    const cat = this.catalogues.find((c) => c.name === catalogue_name);
    if (!cat) {
      throw new Error(`Catalogue ${catalogue_name} not found.`);
    }
    // Sync the catalogue repo itself first
    if (cat.base_dir) {
      await syncRepo(cat.base_dir);
    }
    this.parseCatalogues();
    // Check each workflow
    const results: {
      name: string;
      repo: string;
      updated: boolean;
      error?: string;
      availableVersion?: string;
    }[] = [];
    const catRef = this.catalogues.find((c) => c.name === catalogue_name);
    if (!catRef) {
      throw new Error(`Catalogue ${catalogue_name} not found after refresh.`);
    }
    const seenRepos = new Set<string>();
    for (const section of catRef.sections || []) {
      for (const workflow of section.workflows || []) {
        if (seenRepos.has(workflow.repo)) continue;
        seenRepos.add(workflow.repo);
        if (workflow.version === 'latest') {
          const wf = this.workflows.find((w) => w.id === workflow.repo);
          if (wf) {
            const installedVersion = wf.versions.find((v) => v.sourceVersion === 'latest');
            if (installedVersion && installedVersion.path && fs.existsSync(installedVersion.path)) {
              try {
                const tags = await getRepoTags(workflow.repo);
                const sortedTags = sortTagsBySemver(tags || []);
                const newestTag = sortedTags.length > 0 ? sortedTags[sortedTags.length - 1] : null;
                if (newestTag && installedVersion.version !== newestTag) {
                  results.push({
                    name: workflow.name,
                    repo: workflow.repo,
                    updated: true,
                    availableVersion: newestTag
                  });
                } else {
                  const timeoutMs = 20000;
                  const timeout = new Promise<{ status: 'ok'; updated: false }>((resolve) =>
                    setTimeout(() => resolve({ status: 'ok', updated: false }), timeoutMs)
                  );
                  const syncResult: any = await Promise.race([
                    syncRepo(installedVersion.path),
                    timeout
                  ]);
                  if (syncResult.status === 'ok') {
                    results.push({
                      name: workflow.name,
                      repo: workflow.repo,
                      updated: syncResult.updated ?? false
                    });
                  } else {
                    results.push({
                      name: workflow.name,
                      repo: workflow.repo,
                      updated: false,
                      error: syncResult.message
                    });
                  }
                }
              } catch (err: unknown) {
                results.push({
                  name: workflow.name,
                  repo: workflow.repo,
                  updated: false,
                  error: String(err)
                });
              }
            } else {
              results.push({ name: workflow.name, repo: workflow.repo, updated: false });
            }
          } else {
            results.push({ name: workflow.name, repo: workflow.repo, updated: false });
          }
        } else {
          results.push({ name: workflow.name, repo: workflow.repo, updated: false });
        }
      }
    }
    return {
      total: results.length,
      updated: results.filter((r) => r.updated).length,
      upToDate: results.filter((r) => !r.updated && !r.error).length,
      errors: results.filter((r) => r.error).length,
      errorDetails: results.filter((r) => r.error).map((r) => `${r.name}: ${r.error}`),
      updates: results
        .filter((r) => r.updated)
        .map((r) => ({
          name: r.name,
          repo: r.repo,
          availableVersion: (r as any).availableVersion || ''
        }))
    };
  }

  async checkWorkflowUpdates(): Promise<
    Record<string, { name: string; currentVersion: string; availableVersion: string }>
  > {
    // Read-only check: fetch tags for all 'latest' workflows and compare
    // without syncing repos or writing to disk.
    const checkTargets: {
      repo: string;
      name: string;
      currentVersion: string;
    }[] = [];
    for (const cat of this.catalogues) {
      for (const section of cat.sections || []) {
        for (const wf of section.workflows || []) {
          if (wf.version === 'latest') {
            const installed = this.workflows.find((w) => w.id === wf.repo);
            if (installed) {
              const ver = installed.versions.find((v) => v.sourceVersion === 'latest');
              if (ver?.version) {
                checkTargets.push({
                  repo: wf.repo,
                  name: wf.name,
                  currentVersion: ver.version
                });
              }
            }
          }
        }
      }
    }
    const updates: Record<
      string,
      { name: string; currentVersion: string; availableVersion: string }
    > = {};
    for (const target of checkTargets) {
      try {
        const tags = await getRepoTags(target.repo);
        const sorted = sortTagsBySemver(tags || []);
        const newest = sorted.length > 0 ? sorted[sorted.length - 1] : null;
        if (newest && target.currentVersion !== newest) {
          updates[target.repo] = {
            name: target.name,
            currentVersion: target.currentVersion,
            availableVersion: newest
          };
        }
      } catch {
        // Skip errors (offline, invalid repo, etc.)
      }
    }
    return updates;
  }

  async showCatalogueSectionWorkflows(catalogue_name: string, section_name: string) {
    // Show hidden workflows in catalogue section by removing "hidden" property
    const cat = this.catalogues.find((c) => c.name === catalogue_name);
    if (!cat) {
      throw new Error(`Catalogue ${catalogue_name} not found.`);
    }
    const section = cat.sections.find((s) => s.name === section_name);
    if (!section) {
      throw new Error(`Section ${section_name} not found in catalogue ${catalogue_name}.`);
    }
    section.workflows.forEach((w) => {
      w.hidden = false;
    });
    // Save to catalogues path
    const owner = cat.source.split('/')[0];
    const repo = cat.source.split('/')[1];
    const cat_path = path.join(this.catalogues_path, owner, repo, 'catalogue.json');
    fs.writeFileSync(cat_path, JSON.stringify(cat, null, 2));
    // Refresh catalogues
    this.parseCatalogues();
  }

  async showCatalogueSections(catalogue_name: string) {
    // Show hidden sections in catalogue by removing "hidden" property
    const cat = this.catalogues.find((c) => c.name === catalogue_name);
    if (!cat) {
      throw new Error(`Catalogue ${catalogue_name} not found.`);
    }
    cat.sections.forEach((s) => {
      s.hidden = false;
    });
    // Show all workflows in section
    cat.sections.forEach((s) => {
      s.workflows.forEach((w) => {
        w.hidden = false;
      });
    });
    // Save to catalogues path
    const owner = cat.source.split('/')[0];
    const repo = cat.source.split('/')[1];
    const cat_path = path.join(this.catalogues_path, owner, repo, 'catalogue.json');
    fs.writeFileSync(cat_path, JSON.stringify(cat, null, 2));
    // Refresh catalogues
    this.parseCatalogues();
  }

  async showCatalogueWorkflows(catalogue_name: string) {
    // Show hidden workflows in catalogue by removing "hidden" property
    const cat = this.catalogues.find((c) => c.name === catalogue_name);
    if (!cat) {
      throw new Error(`Catalogue ${catalogue_name} not found.`);
    }
    cat.sections.forEach((s) => {
      s.workflows.forEach((w) => {
        w.hidden = false;
      });
    });
    // Save to catalogues path
    const owner = cat.source.split('/')[0];
    const repo = cat.source.split('/')[1];
    const cat_path = path.join(this.catalogues_path, owner, repo, 'catalogue.json');
    fs.writeFileSync(cat_path, JSON.stringify(cat, null, 2));
    // Refresh catalogues
    this.parseCatalogues();
  }

  async addUserWorkflow(
    name: string,
    url: string,
    version: string,
    section: string,
    description?: string
  ) {
    const { owner, repo } = parseRepoUrl(url);
    if (!name) {
      name = repo;
    }
    if (!section) {
      section = 'My Workflows';
    }
    if (!version) {
      version = 'latest';
    }
    description = description?.trim();
    // Verify that repository url exists
    const tags = await getRepoTags(url);
    const branches = await getRepoBranches(url);
    const all_versions = tags.concat(branches);
    if (all_versions.length === 0) {
      throw new Error(`No tags or branches found for repository: ${url}`);
    }
    if (version !== 'latest' && !all_versions.includes(version)) {
      throw new Error(
        `Version ${version} not found for repository: ${url}. Available versions: ${all_versions.join(
          ', '
        )}`
      );
    }
    // Add workflow to catalogue
    const user_cat_path = path.join(
      this.catalogues_path,
      'user_collection',
      'store',
      'catalogue.json'
    );
    let user_catalogue: Catalogue;
    if (safeFs.existsSync(user_cat_path)) {
      // Read existing catalogue
      const readResult = safeFs.readFileSync(user_cat_path);
      if (readResult.ok) {
        try {
          user_catalogue = JSON.parse(readResult.data);
        } catch {
          user_catalogue = { name: 'User collection', source: 'local', sections: [] };
        }
      } else {
        user_catalogue = { name: 'User collection', source: 'local', sections: [] };
      }
    } else {
      // Create new catalogue
      user_catalogue = {
        name: 'User collection',
        source: 'local',
        sections: []
      };
    }
    // Find (or create) section
    let user_section = user_catalogue.sections.find((sec) => sec.name === section);
    if (!user_section) {
      user_section = {
        name: section,
        workflows: []
      };
      user_catalogue.sections.push(user_section);
    }
    const entry: CatalogueWorkflow = {
      name: name,
      repo: `${owner}/${repo}`,
      version: version
    };
    if (description) {
      entry.description = description;
    }
    user_section.workflows.push(entry);
    // Save to catalogues path
    this.ensurePathExists(path.dirname(user_cat_path));
    safeFs.writeFileSync(user_cat_path, JSON.stringify(user_catalogue, null, 2));
    // Refresh catalogues
    this.parseCatalogues();
  }

  async getRepoTags(url: string): Promise<string[]> {
    const tags = await getRepoTags(url);
    return tags || [];
  }

  async getCatalogueParseResults() {
    const results: { source: string; success: boolean; error?: string }[] = [];
    for (const cat of this.catalogues) {
      results.push({ source: cat.source, success: true });
    }
    for (const err of this.catalogueParseErrors) {
      results.push({ source: err.source, success: false, error: err.error });
    }
    return results;
  }

  async revertOrphanedWorkflows() {
    const referencedRepos = new Set<string>();
    for (const cat of this.catalogues) {
      for (const section of cat.sections) {
        for (const wf of section.workflows) {
          referencedRepos.add(wf.repo);
        }
      }
    }

    const orphans = this.workflows.filter((wf) => !referencedRepos.has(wf.id));
    if (orphans.length === 0) return;

    let userCat = this.catalogues.find((c) => c.source === 'local');
    if (!userCat) {
      userCat = { name: 'User collection', source: 'local', sections: [] };
      this.catalogues.push(userCat);
    }

    let section = userCat.sections.find((s) => s.name === 'My Workflows');
    if (!section) {
      section = { name: 'My Workflows', workflows: [] };
      userCat.sections.push(section);
    }

    const existingRepos = new Set(section.workflows.map((w) => w.repo));
    for (const wf of orphans) {
      if (existingRepos.has(wf.id)) continue;
      section.workflows.push({ name: wf.name, repo: wf.id, version: 'latest' });
    }

    const user_cat_path = path.join(
      this.catalogues_path,
      'user_collection',
      'store',
      'catalogue.json'
    );
    this.ensurePathExists(path.dirname(user_cat_path));
    safeFs.writeFileSync(user_cat_path, JSON.stringify(userCat, null, 2));
  }

  async exportCatalogue(catalogueName: string, destPath: string): Promise<string> {
    const cat = this.catalogues.find((c) => c.name === catalogueName);
    if (!cat) throw new Error(`Catalogue ${catalogueName} not found.`);
    const { source: _source, base_dir: _base_dir, ...exportData } = cat;
    safeFs.writeFileSync(destPath, JSON.stringify(exportData, null, 2));
    return destPath;
  }

  async createCatalogueFromFile(filePath: string): Promise<string> {
    const raw = safeFs.readFileSync(filePath);
    if (!raw.ok) throw new Error(`Cannot read file: ${raw.error.message}`);
    const cat = JSON.parse(raw.data);
    if (!cat?.sections || !cat?.name)
      throw new Error('Invalid catalogue JSON: missing name or sections');
    this.validateCatalogueContents(cat);
    const dest = path.join(this.catalogues_path, 'local', cat.name);
    const destFile = path.join(dest, 'catalogue.json');
    this.ensurePathExists(dest);
    safeFs.writeFileSync(destFile, JSON.stringify(cat, null, 2));
    await this.parseCatalogues();
    return cat.name;
  }

  /** Catalogue pipeline plus installation readiness for the current library. */
  async getCatalogues() {
    // Max timeout of 10 seconds to wait for catalogues to be parsed
    const start = Date.now();
    while (this.starting_up) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (Date.now() - start > 10000) {
        return this.catalogues;
      }
    }
    for (const catalogue of this.catalogues) {
      for (const pipeline of catalogue.pipelines ?? []) {
        const missing: NonNullable<CataloguePipeline['install']>['missing'] = [];
        for (const step of pipeline.resolved ?? []) {
          try {
            this.resolveWorkflowVersion(
              step.workflowId,
              step.entry.version ?? 'latest'
            );
          } catch (err: any) {
            missing.push({
              stepId: step.definition.id,
              workflow: step.workflowName,
              repo: step.workflowId,
              version: step.entry.version ?? 'latest',
              reason: err?.message ?? 'Workflow is not installed.'
            });
          }
        }
        pipeline.install = {
          ready: !pipeline.error && missing.length === 0,
          missing
        };
      }
    }
    return this.catalogues;
  }

  async isRepoInstalled(url: string, version: string): Promise<string> {
    const { owner, repo } = parseRepoUrl(url);
    const wf = this.workflows.find((wf) => wf.id === `${owner}/${repo}`);
    if (!wf) {
      return '';
    }
    if (version === 'latest') {
      const ver = wf.versions.find((v) => v.sourceVersion === 'latest');
      if (ver) {
        return ver.version || '';
      }
      return '';
    }
    const ver = wf.versions.find((v) => v.version === version);
    if (ver) {
      return ver.version || '';
    } else {
      return '';
    }
  }

  async getSystemResources(): Promise<Record<string, unknown>> {
    // ram and cores
    const cpus = os.cpus();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    return {
      cpuCores: cpus.length,
      totalMem: totalMem,
      freeMem: freeMem
    };
  }

  /**
   * Most recently active materialised instance. Used by the app-wide log
   * report in Settings, mirroring the standalone collection script's default
   * of picking the latest instance folder.
   */
  private mostRecentInstance(): WorkflowInstance | undefined {
    const candidates = this.workflow_instances
      .filter((inst) => !inst.draft && safeFs.existsSync(inst.path))
      .map((inst) => {
        let score = inst.getProgressLogMtime() ?? 0;
        const stat = safeFs.statSync(inst.path);
        if (stat.ok && stat.data.mtimeMs > score) score = stat.data.mtimeMs;
        return { inst, score };
      })
      .sort((a, b) => b.score - a.score);
    return candidates[0]?.inst;
  }

  /** Build the serialisable context consumed by the diagnostics collector. */
  private debugReportInstance(instance: WorkflowInstance): DebugReportInstance {
    const outputPath =
      this.getOutputPathForInstance(instance) ??
      (safeFs.existsSync(path.join(instance.path, 'results'))
        ? path.join(instance.path, 'results')
        : null);
    return {
      id: instance.id,
      name: instance.name,
      path: instance.path,
      status: instance.status,
      launch_time: instance.launch_time,
      last_update: instance.last_update,
      workflow_name: instance.workflow_version?.name,
      workflow_id: instance.workflow_version?.parent_id,
      workflow_version: instance.workflow_version?.version,
      output_path: outputPath
    };
  }

  /**
   * Write a single human-readable log report to `destinationPath`.
   *
   * When no instance is supplied (Settings → Troubleshooting) the most recently
   * active instance is included, so an app-wide export still contains the run
   * that most likely needs diagnosing.
   */
  async collectDebugInfo(
    instance?: IWorkflowInstance,
    destinationPath?: string,
    appLogs?: DebugReportAppLog[]
  ): Promise<{ path: string; bytes: number }> {
    if (!destinationPath || !destinationPath.trim()) {
      throw new Error('A destination path is required for the log report.');
    }

    let target: WorkflowInstance | undefined;
    if (instance) {
      target = this.workflow_instances.find((inst) => inst.id === instance.id);
      if (!target) {
        throw new Error(`Instance ${instance.id} not found in collection.`);
      }
    } else {
      target = this.mostRecentInstance();
    }

    const report = await collectDebugReport({
      instance: target ? this.debugReportInstance(target) : undefined,
      configPath: this.root_path,
      documentsPath: this.documents_root_path,
      outputPath: getOutputPath(),
      resourceRoot: this._resourceRoot,
      instanceDatabasePath: path.join(this.root_path, instance_database_file),
      appLogs,
      backendLogs: getBackendLogs()
    });

    // Save dialogs on some platforms return a path without an extension even
    // when a filter is set. Always produce a recognisable .txt file.
    const outputPath = path.extname(destinationPath) ? destinationPath : `${destinationPath}.txt`;
    await safeFs.writeFileAtomic(outputPath, report);
    return { path: outputPath, bytes: Buffer.byteLength(report, 'utf8') };
  }

  async getInstalledWorkflowIds(): Promise<string[]> {
    return this.workflows.map((wf) => wf.id);
  }

  async importManifest(manifestPath: string) {
    const raw = safeFs.readFileSync(manifestPath);
    if (!raw.ok) {
      console.error(`Failed to read manifest: ${raw.error.message}`);
      return;
    }
    let manifest: any;
    try {
      manifest = JSON.parse(raw.data);
    } catch (err) {
      console.error(`Failed to parse manifest: ${err}`);
      return;
    }
    if (manifest.catalogues === undefined) {
      return;
    }
    if (!Array.isArray(manifest.catalogues)) {
      console.error('Invalid manifest format: "catalogues" must be an array.');
      return;
    }
    for (const cat of manifest.catalogues) {
      const url = cat.url;
      const version = cat?.version || '';
      try {
        await this.addCatalogue(url, version);
        console.log(`Successfully imported catalogue from ${url}`);
      } catch (err) {
        console.error(`Failed to import catalogue from ${url}: ${err}`);
      }
    }
  }

  async importShard(filePath: string) {
    return importShard(filePath, this.root_path, this.documents_root_path);
  }

  async queryShardStatus(shardId: string) {
    return queryShardStatus(shardId);
  }
}
