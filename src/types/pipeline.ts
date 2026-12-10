// Shared pipeline (meta-workflow) types used by the backend and the renderer.

import type { CatalogueEntryRef } from './catalogue.js';

export type PipelineCheckpointMode = 'auto' | 'ask';
export type PipelineStepCheckpoint = 'inherit' | 'auto' | 'ask';

/** A single stage in a catalogue pipeline definition. */
export interface PipelineStepDefinition {
  /** Unique stage id within the pipeline; also used in the instance/group path. */
  id: string;
  /** Display name of the catalogue workflow entry. */
  workflow: string;
  /** Optional section used to disambiguate duplicate entry names. */
  section?: string;
  description?: string;
  /** Pipeline-context parameter defaults. */
  params?: Record<string, unknown>;
  /** Preferred execution profile for this stage. */
  profile?: string;
  /** Ordering-only dependencies. */
  needs?: string[];
  /** Data links: target parameter -> "stage:output", "stage:$outdir", ... */
  inputs?: Record<string, string>;
  checkpoint?: PipelineStepCheckpoint;
}

export interface PipelineDefinition {
  name: string;
  description?: string;
  checkpoint?: PipelineCheckpointMode;
  steps: PipelineStepDefinition[];
}

/** Catalogue pipeline with parse-time resolution and diagnostics. */
export interface CataloguePipeline extends PipelineDefinition {
  /** Populated when the definition cannot be used. */
  error?: string;
  warnings?: string[];
  /** Resolved catalogue entries/configs and output maps (runtime only). */
  resolved?: ResolvedPipelineStep[];
  /** Installation readiness for the current workflow library. */
  install?: {
    ready: boolean;
    missing: Array<{
      stepId: string;
      workflow: string;
      repo: string;
      version: string;
      reason: string;
    }>;
  };
}

export interface ResolvedPipelineStep {
  definition: PipelineStepDefinition;
  entry: CatalogueEntryRef;
  workflowId: string;
  workflowName: string;
  outputs: Record<string, string>;
  warnings: string[];
}

export type PipelineRunStatus =
  | 'ready'
  | 'running'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type PipelineStepStatus =
  | 'pending'
  | 'ready'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'skipped';

export interface PipelineStepRun {
  id: string;
  instanceId: string;
  instancePath: string;
  workflowId: string;
  workflowName: string;
  entry: CatalogueEntryRef;
  status: PipelineStepStatus;
  /** Directory declared outputs are resolved against. */
  outputsDir: string;
  outputs: Record<string, string>;
  /** target parameter -> resolved absolute path */
  inputBindings?: Record<string, string>;
  profile?: string;
  startedAt?: string;
  completedAt?: string;
  error?: string;
}

export interface PipelineRun {
  id: string;
  /** Display label (definition name). */
  name: string;
  /** Generated unique name used for instance names and the group folder. */
  runName: string;
  catalogue: string;
  definition: PipelineDefinition;
  checkpointMode: PipelineCheckpointMode;
  status: PipelineRunStatus;
  steps: PipelineStepRun[];
  groupDir: string;
  unattended: boolean;
  blockedStepIds: string[];
  /** Steps the user explicitly cleared at a checkpoint. */
  approvedStepIds?: string[];
  memoryScope: string;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
}

/** Summary used by the unified runs list. */
export interface RunSummary {
  kind: 'workflow' | 'pipeline';
  id: string;
  name: string;
  status: string;
  progress?: number;
  launchTime?: string;
  workflowName?: string;
  pipelineName?: string;
  stageCount?: number;
  completedStages?: number;
  currentStage?: string;
  waiting?: boolean;
  /** Full instance for workflow rows. */
  instance?: unknown;
  /** Full pipeline run for pipeline rows. */
  pipeline?: PipelineRun;
}

export interface PipelineValidationIssue {
  stepId: string;
  path: string;
  message: string;
}

export interface PipelineValidationResult {
  ok: boolean;
  issues: PipelineValidationIssue[];
}

export interface PipelineCreateOptions {
  start?: boolean;
  checkpoint?: PipelineCheckpointMode;
}

export interface PipelineOutputRef {
  stepId: string;
  output: string;
}
