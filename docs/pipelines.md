(pipelines)=

# Pipelines

A **pipeline** (sometimes called a meta-workflow) chains several installed
workflow entries together. Each stage is a normal GLACIER workflow instance;
the pipeline engine decides when to launch it and which upstream outputs to
pass to it.

Pipelines are defined in `catalogue.json`. They reuse the per-entry configs
introduced for catalogue schema overrides, including the `outputs` map. On the
Library page, each catalogue card shows its pipelines in a dedicated
**Pipelines** section above the workflow sections. If a pipeline's workflows
are not installed, the card shows how many are missing and offers an install
action instead of launching.

## Defining a pipeline

```json
{
  "pipelines": [
    {
      "name": "BDBV phylodynamics",
      "description": "QC through to BEAST",
      "checkpoint": "auto",
      "steps": [
        { "id": "qc", "workflow": "QC + IQ-TREE" },
        {
          "id": "prepare",
          "workflow": "Prepare for BEAST",
          "inputs": { "tree": "qc:tree", "metadata": "qc:metadata" }
        },
        {
          "id": "beast",
          "workflow": "BEAST",
          "inputs": { "input_dir": "prepare:$outdir" },
          "checkpoint": "ask"
        },
        {
          "id": "phylo",
          "workflow": "Phylodynamics",
          "inputs": { "input_dir": "beast:$outdir" }
        },
        {
          "id": "other",
          "workflow": "Other tree analysis",
          "inputs": { "tree": "beast:tree" }
        }
      ]
    }
  ]
}
```

Each step needs a unique `id` and the display name of a workflow entry in the
same catalogue. Use `section` if the same entry name occurs more than once.

### Ordering links

`needs` creates an ordering dependency without passing data:

```json
{ "id": "report", "workflow": "Report", "needs": ["beast"] }
```

### Data links

`inputs` maps a target workflow parameter to an upstream output. A data link
also implies an ordering dependency.

| Reference | Meaning |
|---|---|
| `qc:tree` | Named output `tree` from stage `qc` |
| `qc:$outdir` | The whole results folder from stage `qc` |
| `qc:$instance` | The stage's instance folder (logs, params, work) |
| `$group` | The pipeline's group output folder |

Named outputs are declared by the stage entry's catalogue config:

```yaml
outputs:
  tree: results/iqtree/consensus.treefile
  metadata: results/metadata.tsv
```

Paths are relative to the stage results folder. A named output may be a file or
a directory. Globs and arrays of files are not supported yet.

Only outputs actually consumed by a downstream stage are required. A declared
output that is not referenced is available for inspection but does not block
the pipeline.

## Execution

Pipelines are executed by the GLACIER backend:

1. Opening a pipeline creates a **ready** run with all stage instances and
   their output folders, without launching anything.
2. Review every stage's parameters and click **Start pipeline**.
3. Ready stages launch in dependency order. Independent branches are currently
   executed serially, one stage at a time.
4. A reference to a missing upstream output fails that stage and blocks its
   dependants.
5. Failed or cancelled stages are never released to their dependants.

### Output layout

Each run owns one results group:

```
<outputPath>/pipelines/<run-name>/
  pipeline-run.json
  qc/
  prepare/
  beast/
  phylo/
  other/
```

Stage `outdir` values are managed by GLACIER and are read-only in the pipeline
parameter page. The shared store directory is unchanged.

### Checkpoints

A pipeline can pause before a stage:

- `checkpoint` at pipeline level is the default: `auto` or `ask`.
- `checkpoint` on a stage can be `inherit`, `auto`, or `ask`.
- `ask` pauses once all of that stage's dependencies have completed.
- The Settings page can change the global default.
- The prompt offers Continue, Review parameters, Continue without asking for
  this run, and Stop.

Waiting state is persisted, so closing and reopening GLACIER restores the
prompt. Closing GLACIER between stages still pauses the pipeline; on
Windows/Linux the tray/background setting can keep the process alive. A
separate orchestration daemon is not part of this implementation.

## Parameters

Stage parameters are resolved from, in descending priority:

1. managed `outdir` / `store_dir`;
2. upstream input bindings;
3. edits on that stage;
4. remembered values for the same pipeline and stage;
5. the pipeline step's `params`;
6. catalogue entry parameters/config defaults;
7. the workflow schema defaults.

Remembered values are scoped to the pipeline and stage, so manual runs of the
same workflow do not leak parameters into a pipeline.

## Retry and cancellation

- **Cancel** stops the running stage and marks downstream stages skipped.
- **Retry from stage** resets the failed stage and all of its descendants,
  preserving their parameters, then resumes execution.
- **Delete** removes the run and its stage instances. Tick the output option
  where deleting is offered to remove the group folder too.

## Limitations

- Pipelines are static DAGs: no conditionals, loops, optional stages or nested
  pipelines.
- A stage workflow should expose an `outdir`-like parameter for grouped output.
  Otherwise GLACIER warns and falls back to the stage instance folder.
- Outputs are passed by reference; files are not copied.
- Pipeline stage instances are managed by the run and cannot be deleted
  individually from the Instances list.
