import fs from 'fs';
import path from 'path';
import {
  PipelineDefinition,
  PipelineOutputRef,
  PipelineStepDefinition,
  PipelineRun,
  ResolvedPipelineStep
} from '../types/pipeline.js';
import type { CatalogueEntryRef } from '../types/catalogue.js';
import { loadCatalogueConfig } from './catalogue-config.js';

const STEP_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** Structural catalogue shape needed for pipeline validation. */
interface CatalogueLike {
  source?: string;
  base_dir?: string;
  sections?: Array<{
    name: string;
    workflows?: Array<{
      name: string;
      repo: string;
      version?: string;
      config?: string;
    }>;
  }>;
}

export interface PipelineValidation {
  resolved: ResolvedPipelineStep[];
  error?: string;
  warnings: string[];
}

export function isSafeRelativeOutputPath(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false;
  if (value.includes('\0')) return false;
  const normalised = value.replace(/\\/g, '/');
  if (normalised.startsWith('/') || /^[A-Za-z]:/.test(normalised)) return false;
  const parts = normalised.split('/').filter(Boolean);
  return parts.length > 0 && parts.every((part) => part !== '..' && part !== '.');
}

export function parseOutputRef(ref: string): PipelineOutputRef | null {
  if (ref === '$group') return { stepId: '', output: '$group' };
  if (typeof ref !== 'string') return null;
  const idx = ref.indexOf(':');
  if (idx <= 0 || idx === ref.length - 1) return null;
  const stepId = ref.slice(0, idx);
  const output = ref.slice(idx + 1);
  if (!STEP_ID.test(stepId)) return null;
  return { stepId, output };
}

/** Dependencies implied by `needs` plus every `step:` input reference. */
export function pipelineDependencies(step: PipelineStepDefinition): string[] {
  const deps = new Set<string>(step.needs ?? []);
  for (const ref of Object.values(step.inputs ?? {})) {
    const parsed = parseOutputRef(ref);
    if (parsed?.stepId) deps.add(parsed.stepId);
  }
  return Array.from(deps);
}

function findCycle(def: PipelineDefinition): string | null {
  const byId = new Map(def.steps.map((step) => [step.id, step]));
  const state = new Map<string, 'visiting' | 'done'>();

  const visit = (id: string): string | null => {
    const current = state.get(id);
    if (current === 'done') return null;
    if (current === 'visiting') return id;
    state.set(id, 'visiting');
    for (const dep of pipelineDependencies(byId.get(id)!)) {
      if (!byId.has(dep)) continue;
      const cycle = visit(dep);
      if (cycle) return cycle;
    }
    state.set(id, 'done');
    return null;
  };

  for (const step of def.steps) {
    const cycle = visit(step.id);
    if (cycle) return cycle;
  }
  return null;
}

function loadEntryOutputs(
  entry: any,
  baseDir: string | undefined
): { outputs: Record<string, string>; warnings: string[] } {
  const entryConfig = entry?.config;
  if (!entryConfig) return { outputs: {}, warnings: [] };
  if (!baseDir) return { outputs: {}, warnings: [] };
  const loaded = loadCatalogueConfig(baseDir, entryConfig);
  const outputs: Record<string, string> = {};
  for (const [name, relative] of Object.entries(loaded.config.outputs ?? {})) {
    if (isSafeRelativeOutputPath(relative)) outputs[name] = relative;
  }
  return { outputs, warnings: [] };
}

/**
 * Resolve and validate one catalogue pipeline. Structural and cross-reference
 * problems are reported on the pipeline rather than dropping the catalogue.
 */
export function validatePipelineDefinition(
  definition: PipelineDefinition,
  catalogue: CatalogueLike
): PipelineValidation {
  const warnings: string[] = [];
  const resolved: ResolvedPipelineStep[] = [];
  const fail = (message: string): PipelineValidation => ({
    resolved,
    error: message,
    warnings
  });

  if (!definition?.name || typeof definition.name !== 'string') {
    return fail('Pipeline name must be a non-empty string.');
  }
  if (!Array.isArray(definition.steps) || definition.steps.length === 0) {
    return fail(`Pipeline "${definition.name}" must contain at least one step.`);
  }
  if (
    definition.checkpoint !== undefined &&
    definition.checkpoint !== 'auto' &&
    definition.checkpoint !== 'ask'
  ) {
    return fail(`Pipeline "${definition.name}" has an invalid checkpoint mode.`);
  }

  const ids = new Set<string>();
  for (const step of definition.steps) {
    if (!step || typeof step !== 'object') {
      return fail(`Pipeline "${definition.name}" contains an invalid step.`);
    }
    if (!STEP_ID.test(step.id ?? '')) {
      return fail(
        `Pipeline "${definition.name}" step id "${step.id}" must match ${STEP_ID.source}.`
      );
    }
    if (ids.has(step.id)) {
      return fail(`Pipeline "${definition.name}" has duplicate step id "${step.id}".`);
    }
    ids.add(step.id);
    if (typeof step.workflow !== 'string' || !step.workflow.trim()) {
      return fail(`Pipeline "${definition.name}" step "${step.id}" needs a workflow name.`);
    }
    if (
      step.checkpoint !== undefined &&
      !['inherit', 'auto', 'ask'].includes(step.checkpoint)
    ) {
      return fail(`Pipeline "${definition.name}" step "${step.id}" has an invalid checkpoint.`);
    }
    if (step.params !== undefined && (step.params === null || typeof step.params !== 'object')) {
      return fail(`Pipeline "${definition.name}" step "${step.id}" params must be an object.`);
    }
    if (step.needs !== undefined && !Array.isArray(step.needs)) {
      return fail(`Pipeline "${definition.name}" step "${step.id}" needs must be an array.`);
    }
    if (step.inputs !== undefined) {
      if (step.inputs === null || typeof step.inputs !== 'object') {
        return fail(`Pipeline "${definition.name}" step "${step.id}" inputs must be an object.`);
      }
      for (const [target, ref] of Object.entries(step.inputs)) {
        if (!target.trim() || typeof ref !== 'string' || !parseOutputRef(ref)) {
          return fail(
            `Pipeline "${definition.name}" step "${step.id}" has an invalid input binding "${target}".`
          );
        }
      }
    }
  }

  const entries: Array<{ section: string; workflow: any }> = [];
  for (const section of catalogue.sections ?? []) {
    for (const workflow of section.workflows ?? []) {
      entries.push({ section: section.name, workflow });
    }
  }

  for (const step of definition.steps) {
    const matches = entries.filter(
      (candidate) =>
        candidate.workflow.name === step.workflow &&
        (step.section === undefined || candidate.section === step.section)
    );
    if (matches.length === 0) {
      return fail(
        `Pipeline "${definition.name}" step "${step.id}" references unknown workflow "${step.workflow}"${
          step.section ? ` in section "${step.section}"` : ''
        }.`
      );
    }
    if (matches.length > 1) {
      return fail(
        `Pipeline "${definition.name}" step "${step.id}" is ambiguous; specify a section for "${step.workflow}".`
      );
    }
    const { section, workflow } = matches[0];
    let outputs: Record<string, string> = {};
    try {
      const loaded = loadEntryOutputs(workflow, catalogue.base_dir);
      outputs = loaded.outputs;
    } catch (err: any) {
      return fail(
        `Pipeline "${definition.name}" step "${step.id}" config could not be loaded: ${
          err?.message ?? 'unknown error'
        }`
      );
    }
    const entry: CatalogueEntryRef = {
      catalogue: catalogue.source ?? '',
      section,
      workflow: workflow.name,
      config: workflow.config,
      repo: workflow.repo,
      version: workflow.version ?? 'latest'
    };
    resolved.push({
      definition: step,
      entry,
      workflowId: workflow.repo,
      workflowName: workflow.name,
      outputs,
      warnings: []
    });
  }

  const byId = new Map(resolved.map((step) => [step.definition.id, step]));
  for (const step of resolved) {
    for (const dep of pipelineDependencies(step.definition)) {
      if (dep === step.definition.id) {
        return fail(`Pipeline "${definition.name}" step "${step.definition.id}" depends on itself.`);
      }
      if (!byId.has(dep)) {
        return fail(
          `Pipeline "${definition.name}" step "${step.definition.id}" references unknown step "${dep}".`
        );
      }
    }
    for (const [target, ref] of Object.entries(step.definition.inputs ?? {})) {
      const parsed = parseOutputRef(ref);
      if (!parsed) continue;
      if (parsed.output === '$group') continue;
      const source = byId.get(parsed.stepId);
      if (!source) {
        return fail(
          `Pipeline "${definition.name}" step "${step.definition.id}" input "${target}" references unknown step "${parsed.stepId}".`
        );
      }
      if (
        parsed.output !== '$outdir' &&
        parsed.output !== '$instance' &&
        !(parsed.output in source.outputs)
      ) {
        return fail(
          `Pipeline "${definition.name}" step "${step.definition.id}" input "${target}" references unknown output "${parsed.output}" on step "${parsed.stepId}".`
        );
      }
    }
  }

  const cycle = findCycle(definition);
  if (cycle) {
    return fail(`Pipeline "${definition.name}" contains a dependency cycle through step "${cycle}".`);
  }

  return { resolved, warnings };
}

/**
 * Resolve an input reference to an absolute path within a pipeline run.
 * Throws when the reference or the source stage is invalid.
 */
export function resolvePipelineInputRef(run: PipelineRun, ref: string): string {
  const parsed = parseOutputRef(ref);
  if (!parsed) throw new Error(`Invalid pipeline input reference "${ref}".`);
  if (parsed.output === '$group') return run.groupDir;

  const source = run.steps.find((step) => step.id === parsed.stepId);
  if (!source) throw new Error(`Unknown pipeline step "${parsed.stepId}" in reference "${ref}".`);

  if (parsed.output === '$instance') {
    return source.instancePath;
  }

  const base = source.outputsDir;
  if (parsed.output === '$outdir') return base;

  const relative = source.outputs[parsed.output];
  if (!relative) {
    throw new Error(`Step "${parsed.stepId}" does not declare output "${parsed.output}".`);
  }
  const resolved = path.resolve(base, relative);
  const relativeToBase = path.relative(base, resolved);
  if (
    relativeToBase.startsWith('..') ||
    path.isAbsolute(relativeToBase) ||
    relativeToBase === ''
  ) {
    throw new Error(
      `Output "${parsed.output}" on step "${parsed.stepId}" escapes the step results folder.`
    );
  }
  return resolved;
}

/** Resolve all declared input bindings for a stage. */
export function resolvePipelineInputs(
  run: PipelineRun,
  stepId: string
): Record<string, string> {
  const step = run.steps.find((candidate) => candidate.id === stepId);
  if (!step) throw new Error(`Unknown pipeline step "${stepId}".`);
  const definition = run.definition.steps.find((candidate) => candidate.id === stepId);
  if (!definition) throw new Error(`Unknown pipeline step definition "${stepId}".`);
  const resolved: Record<string, string> = {};
  for (const [target, ref] of Object.entries(definition.inputs ?? {})) {
    resolved[target] = resolvePipelineInputRef(run, ref);
  }
  return resolved;
}

/** Check that a referenced output exists on disk. */
export function outputExists(file: string): boolean {
  try {
    fs.accessSync(file);
    return true;
  } catch {
    return false;
  }
}
