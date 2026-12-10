// Shared catalogue/config types used by both the backend and the renderer.

/**
 * Identifies a workflow entry within a catalogue. Passed from the Library card
 * through instance preparation/creation so defaults and schema overrides are
 * resolved from the entry the user actually clicked, not the first entry that
 * happens to reference the same repository.
 */
export interface CatalogueEntryRef {
  /** catalogue.source, e.g. "INRB-UMIE/glacier-catalogue" */
  catalogue: string;
  /** Section display name within the catalogue */
  section: string;
  /** Workflow display name within the section */
  workflow: string;
  /** Optional path to a schema override file inside the catalogue repo */
  config?: string;
  /** Repository identifier, used to recover the entry if the name changed */
  repo?: string;
  /** Requested catalogue version ('latest' or a tag) */
  version?: string;
}

export interface CatalogueCategoryConfig {
  title?: string;
  description?: string;
  /** Property names in display order; unspecified properties follow in schema order */
  order?: string[];
  /** Property names to hide */
  hidden?: string[];
}

/**
 * Contents of a catalogue schema override file. Files that contain a full
 * Nextflow schema (and none of the directive keys) are represented with
 * `mode: 'full'`.
 */
export interface CatalogueConfigFile {
  mode: 'patch' | 'full';
  title?: string;
  defaults?: Record<string, unknown>;
  hidden?: string[];
  properties?: Record<string, Record<string, unknown>>;
  categories?: Record<string, CatalogueCategoryConfig>;
  /** Named outputs reserved for pipeline (meta-workflow) support */
  outputs?: Record<string, string>;
  /** Full schema when mode is 'full' */
  schema?: Record<string, any>;
}

/** Provenance and resolver inputs persisted with a materialised instance. */
export interface InstanceProvenance {
  version: number;
  workflow: string;
  workflow_version?: string;
  catalogue?: string;
  section?: string;
  entry?: string;
  config?: string;
  config_hash?: string;
  /** Catalogue defaults applied when the instance was created */
  defaults: Record<string, unknown>;
  /** App-managed values (outdir/store_dir) for this instance */
  managed: Record<string, unknown>;
  last_run_from?: string | null;
  /** Scope isolating remembered parameters (manual runs vs pipeline stages) */
  memory_scope?: string;
  /** Pipeline context for stage instances */
  pipeline?: {
    runId: string;
    stepId: string;
    groupDir: string;
    outputsDir?: string;
    inputBindings?: Record<string, string>;
  };
  /** Actionable problems (for example an unreadable catalogue config file) */
  warnings?: string[];
}

/** Effective schema + defaults for an instance (draft or materialised). */
export interface InstanceConfig {
  schema: Record<string, any>;
  defaults: Record<string, unknown>;
  managed: Record<string, unknown>;
  lastRunFrom?: string | null;
  provenance?: InstanceProvenance | null;
  warnings: string[];
}
