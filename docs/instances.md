(instances)=

# Instances

An **instance** is a single execution of a workflow. Each instance gets a unique auto-generated name based on adjective-animal pairs, such as `brave-lion`, `swift-otter`, or `calm-raven`.

## Instances page

Open the **Instances** page from the left sidebar (the storage icon). It lists all workflow instances in a table with these columns:

| Column | Description |
|--------|-------------|
| **Status** | Colour-coded icon: running (blue), completed (green), failed (red), created (grey), closed (grey). |
| **Instance** | The auto-generated name of the instance. |
| **Workflow** | The workflow name and version (e.g. `amplicon-nf@latest`). |
| **Actions** | **Delete** button to remove the instance. |

The list auto-refreshes every 5 seconds.

Pipeline runs also appear in the same list with a **Pipeline** badge. Opening a
pipeline row shows its stage instances rather than a single Monitor page; see
[pipelines](pipelines.md). Pipeline stages are not listed separately in the
root instance list, but are reachable from the pipeline view.

## Viewing instance details

Click the status icon of any instance to open its detail page. Depending on the instance status you will see either:

- **The Parameters page** — for instances with status `created` (allows reconfiguration before launch).
- **The Monitor page** — for instances with status `running`, `completed`, or `failed`.

## Deleting an instance

Use the **Wipe from disk** action in the instance row. If the instance is still running, GLACIER stops its linked processes and containers and verifies that they are gone before deleting anything. If a process or container cannot be stopped, the wipe is refused so it cannot silently orphan work. This removes the instance directory and all its contents (work directory, logs, reports, parameters).

> Deleting a *completed* instance is safe — your pipeline outputs should be moved elsewhere first if you want to keep them.

## Instance directory layout

Each instance is stored at:

```
<dataFolder>/instances/<owner>/<repo>@<version>/<instance_name>/
```

```
glacier-params.json    -- Parameters passed to Nextflow on the most recent launch
glacier-profile.json   -- Execution profile used for the most recent launch
glacier-run-mode.json  -- Whether the most recent launch was a normal run or a test run
glacier-instance.json  -- Catalogue provenance, applied defaults and managed paths
glacier-schema.json    -- Effective schema snapshot (workflow schema plus catalogue overrides)
stdout.log             -- Nextflow standard output
stderr.log             -- Nextflow standard error
nextflow.log           -- Nextflow internal log
work/                  -- Nextflow work directory (per-task outputs)
<reports>              -- HTML report files (e.g. articMinIONReport.html)
```
